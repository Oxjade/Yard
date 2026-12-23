import { ACTIVITY_MAX_BODY } from "@/lib/activity"
import { activityBody } from "@/lib/api/contracts/activity"
import { clearActivity, recordBatch, type Who } from "@/server/activity"
import { readBatch } from "@/server/activity/core"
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
 *  - Limits: 30 batches a minute and 600 a day per person, 300 a minute per known IP (phones share
 *    addresses), 1,500 a minute in all. Over a limit nothing is stored.
 * Always 204: events that can't be used are skipped one by one, and the sender never waits on it.
 */
const PER_PERSON = 30
const PER_PERSON_DAY = 600
const PER_IP = 300
const GLOBAL = 1500
const MINT_GLOBAL = 60
const MINT_PER_IP = 10

export const POST = route({ auth: "public", csrf: "beacon", body: activityBody, maxBody: ACTIVITY_MAX_BODY }, async ({ body, ipHash, req }) => {
  if (isBot(req.headers.get("user-agent"))) return noContent()
  const now = new Date()
  const events = readBatch(body.events, now)
  if (!events.length || !hit("activity:global", GLOBAL, 60).ok || (ipHash && !hit(`activity:ip:${ipHash}`, PER_IP, 60).ok)) return noContent()
  if (await getAdmin()) return noContent()

  const shopper = await getShopper()
  let who: Who | null = shopper ? { userId: shopper.userId } : null
  if (!who) {
    let anonId = (await currentAnon())?.actorId ?? null
    if (!anonId && (!ipHash || hit(`activity:mint:ip:${ipHash}`, MINT_PER_IP, 60).ok) && hit("activity:mint", MINT_GLOBAL, 60).ok) anonId = anonActorId(await issueAnonCookie())?.actorId ?? null
    if (anonId) who = { anonId, brandId: (await getBrandActor())?.brandId }
  }
  if (!who) return noContent()
  const id = "userId" in who ? who.userId : who.anonId
  if (!hit(`activity:p:${id}`, PER_PERSON, 60).ok) return noContent()
  try {
    if ((await dailyHit(`activity:${id}`, PER_PERSON_DAY)).ok) await recordBatch(events, who, deviceFrom(req.headers), now)
  } catch (e) {
    log.error("[yard] activity: a batch wasn't stored", e)
  }
  return noContent()
})

/**
 * DELETE /api/activity → { ok: true }: "Clear my activity". Deletes everything kept about the
 * signed-in shopper and about this browser's (or app's) anonymous id: what they looked at, searched
 * for and turned down, and what was worked out from it. Saved pieces, follows, the bag and orders
 * are not touched.
 */
export const DELETE = route({ auth: "public", rate: { key: "activity.clear", limit: 10, windowSec: 60 } }, async () => {
  const [shopper, anon] = [await getShopper(), await currentAnon()]
  await clearActivity([shopper?.userId, anon?.actorId].filter((id): id is string => !!id))
  return json({ ok: true })
})
