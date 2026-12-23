import { funnelBody } from "@/lib/api/contracts/funnel"
import { getShopper } from "@/server/auth/dal"
import { deviceFrom, recordFunnelEvent } from "@/server/funnel"
import { noContent, route } from "@/server/http/route"
import { hmacHex } from "@/server/security/crypto"
import { keys } from "@/server/security/keys"
import { hit } from "@/server/security/rate-limit"
import { anonActorId, currentAnon, issueAnonCookie } from "@/server/signals"

/**
 * POST /api/funnel: a checkout or seller-setup step reached, or an error there (src/lib/funnel.ts).
 * Sent with navigator.sendBeacon (text/plain JSON) or fetch(keepalive); the beacon CSRF mode still
 * needs a same-origin Origin (§2.5), as for /api/signals. The iPhone and Android apps send the same
 * body as application/json with their usual headers and keep the yard_anon cookie; their rows count
 * as `iphone_app` and `android_app`.
 *  - The visitor is the yard_anon cookie's actor id (an HMAC, already set by the signals beacon),
 *    so steps before and after signing in stay one visitor. Without one, one is issued (10 a minute
 *    per known IP, 60 a minute in all); past that budget a signed-in browser is `v_` + an HMAC of
 *    the account id, and anyone else stores nothing.
 *  - Limits: 60 a minute per visitor and per known IP, 3,000 a minute across everyone. Over a
 *    limit nothing is stored. The answer is always 204, so the page never waits on it.
 */
const PER_VISITOR = 60
const GLOBAL = 3000
const MINT_GLOBAL = 60
const MINT_PER_IP = 10

export const POST = route({ auth: "public", csrf: "beacon", body: funnelBody, maxBody: 1024 }, async ({ body, ipHash, req }) => {
  let visitorId = (await currentAnon())?.actorId ?? null
  // No cookie yet (a seller who came straight to sign-up): issue one, within the same kind of
  // minting budget as the signals beacon, so a script can't mint visitors at will.
  if (!visitorId && (!ipHash || hit(`funnel:mint:ip:${ipHash}`, MINT_PER_IP, 60).ok) && hit("funnel:mint", MINT_GLOBAL, 60).ok) visitorId = anonActorId(await issueAnonCookie())?.actorId ?? null
  if (!visitorId) {
    const shopper = await getShopper()
    if (shopper) visitorId = `v_${hmacHex(keys().anon, `user:${shopper.userId}`).slice(0, 20)}`
  }
  if (!visitorId) return noContent()
  if (!hit(`funnel:v:${visitorId}`, PER_VISITOR, 60).ok) return noContent()
  if (ipHash && !hit(`funnel:ip:${ipHash}`, PER_VISITOR, 60).ok) return noContent()
  if (!hit("funnel:global", GLOBAL, 60).ok) return noContent()
  await recordFunnelEvent(body, { visitorId, device: deviceFrom(req.headers) })
  return noContent()
})
