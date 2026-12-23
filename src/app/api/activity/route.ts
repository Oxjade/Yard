import { ACTIVITY_MAX_BODY } from "@/lib/activity"
import { activityBody } from "@/lib/api/contracts/activity"
import { clearActivity, recordBatch, type Who } from "@/server/activity"
import { readBatch, type CleanEvent } from "@/server/activity/core"
import { getAdmin, getBrandActor, getShopper } from "@/server/auth/dal"
import { deviceFrom } from "@/server/funnel"
import { json, noContent, route } from "@/server/http/route"
import { log } from "@/server/log"
import { dailyHit, hit } from "@/server/security/rate-limit"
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
 *  - A minute: 30 batches a person, 300 a known IP (phones share addresses), 6,000 in all.
 *  - A day, counted in events, so in rows at most: 1,500 a person, with 300 more for what they say
 *    about pieces ("Not for me" must work however much they browsed); 10,000 a known IP, signed in
 *    (without what accounts say about pieces) and signed out apart; 400,000 (some 130 MB) for
 *    everyone signed out together, whose ids cost nothing to make.
 *  - Always the person first, then the address, then everyone: one browser can't use up what its
 *    address has, nor one address what everyone has. Over a limit nothing is stored, and the log
 *    says so for the limits people share, since real people's activity is lost then.
 * Always 204: events that can't be used are skipped one by one, and the sender never waits on it.
 */
const PER_PERSON = 30
const PER_IP = 300
const GLOBAL = 6000
const PERSON_DAY = 1500
const OPINIONS_DAY = 300
const IP_DAY = 10_000
const SIGNED_OUT_DAY = 400_000
const MINT_GLOBAL = 60
const MINT_PER_IP = 10

const isOpinion = (e: CleanEvent) => e.kind === "more_like_this" || e.kind === "not_for_me" || e.kind === "undo_not_for_me"

/** Says, once a minute at most, that a limit people share was reached. */
function sayOver(limit: string) {
  if (hit(`activity:over:${limit}`, 1, 60).ok) log.warn(`[yard] activity: over ${limit}; what came after that isn't stored`)
}

/** The events of a batch that fit in what is left of the day for this person, this address and everyone signed out. */
async function withinTheDay(events: CleanEvent[], id: string, signedIn: boolean, ipHash: string | null): Promise<CleanEvent[]> {
  let did = events.filter((e) => !isOpinion(e))
  let said = events.filter(isOpinion)
  if (did.length && !(await dailyHit(`activity:${id}`, PERSON_DAY, did.length)).ok) did = []
  if (said.length && !(await dailyHit(`activity:say:${id}`, OPINIONS_DAY, said.length)).ok) said = []
  // What an account says about pieces isn't counted against an address it may share with many.
  const shared = signedIn ? did.length : did.length + said.length
  if (ipHash && shared && !(await dailyHit(`activity:ip:${signedIn ? "in" : "out"}:${ipHash}`, IP_DAY, shared)).ok) {
    sayOver(`${IP_DAY} events a day for one address`)
    did = []
    if (!signedIn) said = []
  }
  const kept = [...did, ...said]
  if (!signedIn && kept.length && !(await dailyHit("activity:signed-out", SIGNED_OUT_DAY, kept.length)).ok) {
    sayOver(`${SIGNED_OUT_DAY} events a day for everyone signed out`)
    return []
  }
  return kept
}

export const POST = route({ auth: "public", csrf: "beacon", body: activityBody, maxBody: ACTIVITY_MAX_BODY }, async ({ body, ipHash, req }) => {
  if (isBot(req.headers.get("user-agent"))) return noContent()
  const now = new Date()
  const events = readBatch(body.events, now)
  if (!events.length || (await getAdmin())) return noContent()

  const shopper = await getShopper()
  let who: Who | null = shopper ? { userId: shopper.userId } : null
  if (!who) {
    let anonId = (await currentAnon())?.actorId ?? null
    if (!anonId && (!ipHash || hit(`activity:mint:ip:${ipHash}`, MINT_PER_IP, 60).ok) && hit("activity:mint", MINT_GLOBAL, 60).ok) anonId = anonActorId(await issueAnonCookie())?.actorId ?? null
    if (anonId) who = { anonId, brandId: (await getBrandActor())?.brandId }
  }
  if (!who) return noContent()
  const id = "userId" in who ? who.userId : who.anonId
  if (!hit(`activity:p:${id}`, PER_PERSON, 60).ok || (ipHash && !hit(`activity:ip:${ipHash}`, PER_IP, 60).ok)) return noContent()
  if (!hit("activity:global", GLOBAL, 60).ok) {
    sayOver(`${GLOBAL} batches a minute for everyone`)
    return noContent()
  }
  try {
    const kept = await withinTheDay(events, id, "userId" in who, ipHash)
    if (kept.length) await recordBatch(kept, who, deviceFrom(req.headers), now)
  } catch (e) {
    log.error("[yard] activity: a batch wasn't stored", e)
  }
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
