import { qualityBody } from "@/lib/api/contracts/quality"
import { QUALITY_MAX_BODY } from "@/lib/quality"
import { turns } from "@/server/activity/turns"
import { getAdmin, getBrandActor, getShopper } from "@/server/auth/dal"
import { deviceFrom } from "@/server/funnel"
import { ipBlock, ipHash } from "@/server/http/request"
import { noContent, route } from "@/server/http/route"
import { log } from "@/server/log"
import { addDeadVisit, addProblem, addVisit, personOf } from "@/server/quality/collect"
import { readReport, type CleanReport } from "@/server/quality/core"
import { hit } from "@/server/security/rate-limit"
import { currentAnon, issueAnonCookie } from "@/server/signals"
import { isBot } from "@/server/signals/bots"

/**
 * POST /api/quality { app?, visits: [...], problems: [...] }: how each screen visit went and what
 * went wrong in it (src/lib/quality.ts). Sent in batches by the website (navigator.sendBeacon,
 * text/plain JSON) and the apps (application/json, their usual headers).
 *  - Only counted in memory here, and written as sums every 15 seconds (src/server/quality). The
 *    database is asked one thing: whether the visits are an admin's or a demo account's, which don't
 *    count. Problems are counted before that, so they arrive while the database is what is broken.
 *  - A person is an HMAC of the yard_anon cookie's id made only for this. The cookie is issued here
 *    when there is none, within the same kind of budget as /api/activity; past that budget nothing
 *    counts. What came without the cookie counts, but as nobody's: the browser may be getting another
 *    id from another answer at the same moment, and would be two people. An empty report brings the
 *    cookie too.
 *  - Bots are left out. Nothing says who it was, or which piece, shop or order it was about.
 *  - A minute: 30 reports a person, 300 a known address (phones share them), 3,000 in all. An hour:
 *    100 problems and 300 visits a person, 2,000 and 6,000 an address. Then the limits on new
 *    problems a day (src/server/quality/store.ts).
 * Always 204: what can't be used is skipped one by one, and the sender never waits on it.
 */
const PER_PERSON = 30
const PER_IP = 300
const GLOBAL = 3000
const HOUR = 3600
const PROBLEMS = { person: 100, address: 2000 }
const VISITS = { person: 300, address: 6000 }
const MINT_GLOBAL = 60
const MINT_PER_IP = 10

/** Two look-ups at a time, so bags, checkouts and pages always find the database free. */
const inTurn = turns("quality:visits", { atOnce: 2, waiting: 100, each: 20 })

/** Admins and demo accounts look at Yard differently from the people it is for. Unknown counts as one of them. */
async function isOurs() {
  try {
    return !!(await getAdmin()) || !!(await getShopper())?.demo || !!(await getBrandActor())?.demo
  } catch {
    return true
  }
}

export const POST = route({ auth: "public", csrf: "beacon", body: qualityBody, maxBody: QUALITY_MAX_BODY }, async ({ body, ip, req }) => {
  if (isBot(req.headers.get("user-agent"))) return noContent()
  const device = deviceFrom(req.headers)
  const { app, visits, problems }: CleanReport = readReport(body, device)

  const address = ip && ipHash(ipBlock(ip))
  const visitor = await currentAnon()
  if (!visitor) {
    if ((address && !hit(`quality:mint:ip:${address}`, MINT_PER_IP, 60).ok) || !hit("quality:mint", MINT_GLOBAL, 60).ok) return noContent()
    await issueAnonCookie()
  }
  if (!visits.length && !problems.length) return noContent()
  const person = visitor && personOf(visitor.actorId)
  if ((person && !hit(`quality:p:${person}`, PER_PERSON, 60).ok) || (address && !hit(`quality:ip:${address}`, PER_IP, 60).ok)) return noContent()
  if (!hit("quality:global", GLOBAL, 60).ok) {
    if (hit("quality:over:minute", 1, 60).ok) log.warn(`[yard] quality: over ${GLOBAL} reports a minute; what came after that isn't counted`)
    return noContent()
  }

  // The person first, then the address: one browser can't use up what its address has.
  const mayCount = (what: string, limit: { person: number; address: number }) => (!person || hit(`quality:${what}:p:${person}`, limit.person, HOUR).ok) && (!address || hit(`quality:${what}:ip:${address}`, limit.address, HOUR).ok)
  const counted = problems.filter((p) => mayCount("problems", PROBLEMS) && addProblem(p, { device, version: app, person, address }))
  const died = counted.filter((p) => p.died)
  const seen = visits.filter(() => mayCount("visits", VISITS))
  if (seen.length || died.length)
    await inTurn(async () => {
      if (await isOurs()) return
      for (const v of seen) addVisit(v, device)
      for (const p of died) addDeadVisit(p, device)
    }, address)
  return noContent()
})
