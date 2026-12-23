import { ACTIVITY_MAX_BODY } from "@/lib/activity"
import { activityBody } from "@/lib/api/contracts/activity"
import { clearActivity, recordBatch, SIGNED_OUT, SIGNED_OUT_DAY, type Who } from "@/server/activity"
import { readBatch, type CleanEvent } from "@/server/activity/core"
import { turns } from "@/server/activity/turns"
import { getAdmin, getBrandActor, getShopper } from "@/server/auth/dal"
import { deviceFrom } from "@/server/funnel"
import { ipBlock, ipHash } from "@/server/http/request"
import { json, noContent, route } from "@/server/http/route"
import { log } from "@/server/log"
import { dailyHit, dailyUsed, hit } from "@/server/security/rate-limit"
import { anonActorId, currentAnon, issueAnonCookie } from "@/server/signals"
import { isBot } from "@/server/signals/bots"

/**
 * POST /api/activity { events: [...] }: what a person looked at, searched for, shared or turned
 * down (src/lib/activity.ts), to choose what they see first. Sent in batches by the website
 * (navigator.sendBeacon, text/plain JSON) and the apps (application/json, their usual headers).
 *  - The person is the signed-in shopper, else the yard_anon cookie's id (issued here when there is
 *    none, within the same kind of budget as /api/funnel); the apps keep that cookie like a browser.
 *  - Not stored: bots, admins, demo accounts, a member's own brand, and anyone who switched
 *    Personal picks off.
 *  - Two batches are stored at a time and 100 wait (20 of one address), so bags, checkouts and
 *    pages always find the database free. More than that is dropped before it reaches the database.
 *  - A minute: 30 batches a person, 300 a known address (phones share them), 3,000 in all.
 *  - A day: a person may send 1,500 events. The rows they add up to: 10,000 a known address, signed
 *    in and signed out apart, and SIGNED_OUT_DAY for everyone signed out together. Rows, not
 *    events: sending the same thing again adds none, so it uses up nobody's room.
 *  - What people say about pieces has a day of its own, so "Not for me" works however much they, or
 *    others on their address, browsed: 300 a person, and signed out 10,000 an address and 40,000 in all.
 *  - An address is an IPv4 address or an IPv6 /64, which is one line however many it can make up.
 *  - Always the person first, then the address, then everyone: one browser can't use up what its
 *    address has, nor one address what everyone has. Over a limit nothing is stored, and the log
 *    says so for the limits people share, since real people's activity is lost then.
 * Always 204: events that can't be used are skipped one by one, and the sender never waits on it.
 */
const PER_PERSON = 30
const PER_IP = 300
const GLOBAL = 3000
const PERSON_DAY = 1500
const OPINIONS_DAY = 300
const IP_DAY = 10_000
const SIGNED_OUT_OPINIONS_DAY = 40_000
const MINT_GLOBAL = 60
const MINT_PER_IP = 10
const WAITING = 100

const inTurn = turns("activity:batches", { atOnce: 2, waiting: WAITING, each: 20 })

const isOpinion = (e: CleanEvent) => e.kind === "more_like_this" || e.kind === "not_for_me" || e.kind === "undo_not_for_me"

/** Says, once a minute at most, that a limit people share was reached. */
function sayOver(limit: string) {
  if (hit(`activity:over:${limit}`, 1, 60).ok) log.warn(`[yard] activity: over ${limit}; what came after that isn't stored`)
}

/** One of the day's limits people share. */
type Shared = { key: string; limit: number; says: string }

/** What one batch may still store today: its events that fit, and the counts its new rows go to. */
async function withinTheDay(events: CleanEvent[], id: string, signedIn: boolean, address: string | null): Promise<{ kept: CleanEvent[]; counts: Shared[] }> {
  let did = events.filter((e) => !isOpinion(e))
  let said = events.filter(isOpinion)
  if (did.length && !(await dailyHit(`activity:${id}`, PERSON_DAY, did.length)).ok) did = []
  if (said.length && !(await dailyHit(`activity:say:${id}`, OPINIONS_DAY, said.length)).ok) said = []

  const counts: Shared[] = []
  if (address) counts.push({ key: `activity:ip:${signedIn ? "in" : "out"}:${address}`, limit: IP_DAY, says: "rows a day for one address" })
  if (!signedIn) counts.push({ key: SIGNED_OUT, limit: SIGNED_OUT_DAY, says: "rows a day for everyone signed out" })
  if (did.length) {
    const used = await dailyUsed(counts.map((c) => c.key))
    const full = counts.find((c, i) => used[i] >= c.limit)
    if (full) {
      sayOver(`${full.limit} ${full.says}`)
      did = []
    }
  }

  // An account's opinions are counted against nobody else; a signed-out browser's id costs nothing to make.
  const opinions: Shared[] = signedIn ? [] : [{ key: `${SIGNED_OUT}:say`, limit: SIGNED_OUT_OPINIONS_DAY, says: "opinions a day for everyone signed out" }]
  if (!signedIn && address) opinions.unshift({ key: `activity:ip:say:${address}`, limit: IP_DAY, says: "opinions a day for one address" })
  for (const c of opinions) {
    if (!said.length || (await dailyHit(c.key, c.limit, said.length)).ok) continue
    sayOver(`${c.limit} ${c.says}`)
    said = []
  }
  return { kept: [...did, ...said], counts }
}

async function store(events: CleanEvent[], address: string | null, headers: Headers, now: Date) {
  if (await getAdmin()) return
  const shopper = await getShopper()
  let who: Who | null = shopper ? { userId: shopper.userId } : null
  if (!who) {
    let anonId = (await currentAnon())?.actorId ?? null
    if (!anonId && (!address || hit(`activity:mint:ip:${address}`, MINT_PER_IP, 60).ok) && hit("activity:mint", MINT_GLOBAL, 60).ok) anonId = anonActorId(await issueAnonCookie())?.actorId ?? null
    if (anonId) who = { anonId, brandId: (await getBrandActor())?.brandId }
  }
  if (!who) return
  const id = "userId" in who ? who.userId : who.anonId
  if (!hit(`activity:p:${id}`, PER_PERSON, 60).ok || (address && !hit(`activity:ip:${address}`, PER_IP, 60).ok)) return
  if (!hit("activity:global", GLOBAL, 60).ok) return sayOver(`${GLOBAL} batches a minute for everyone`)
  try {
    const { kept, counts } = await withinTheDay(events, id, "userId" in who, address)
    const rows = kept.length ? await recordBatch(kept, who, deviceFrom(headers), now) : 0
    if (rows) for (const c of counts) await dailyHit(c.key, c.limit, rows)
  } catch (e) {
    log.error("[yard] activity: a batch wasn't stored", e)
  }
}

export const POST = route({ auth: "public", csrf: "beacon", body: activityBody, maxBody: ACTIVITY_MAX_BODY }, async ({ body, ip, req }) => {
  if (isBot(req.headers.get("user-agent"))) return noContent()
  const now = new Date()
  const events = readBatch(body.events, now)
  const address = ip && ipHash(ipBlock(ip), now)
  if (events.length && !(await inTurn(() => store(events, address, req.headers, now), address))) sayOver(`${WAITING} batches waiting`)
  return noContent()
})

/**
 * DELETE /api/activity → { ok: true }: "Clear my activity". Deletes everything kept about the
 * signed-in shopper and about this browser's (or app's) anonymous id: what they looked at, searched
 * for and turned down, and what was worked out from it. Nothing Yard picks for them uses it after
 * that. Saved pieces, follows, the bag, orders and the charts' own counts are not touched.
 */
export const DELETE = route({ auth: "public", rate: { key: "activity.clear", limit: 10, windowSec: 60 } }, async () => {
  const [shopper, anon] = [await getShopper(), await currentAnon()]
  await clearActivity([shopper?.userId, anon?.actorId].filter((id): id is string => !!id))
  return json({ ok: true })
})
