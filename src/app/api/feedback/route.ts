import { feedbackBody, feedbackQuery } from "@/lib/api/contracts/feedback"
import { getBrandActor, getShopper } from "@/server/auth/dal"
import { sendFeedback, type Sender } from "@/server/feedback"
import { deviceFrom } from "@/server/funnel"
import { forbidden, rateLimited, unauthenticated } from "@/server/http/errors"
import { humanCheck, splitHuman } from "@/server/http/human-check"
import { json, route } from "@/server/http/route"
import { dailyHit } from "@/server/security/rate-limit"

/**
 * POST /api/feedback[?as=brand] { kind, message, email? } → 201 { ok: true }: "Send feedback" from
 * the website, the apps and Studio (as=brand). Works signed out, then with an optional email to
 * write back to and the same bot check as sign-up; signed in, the account is known and any email
 * sent is ignored.
 * Limits: 5 a minute per person or address and 60 a minute for everyone signed out together; a day,
 * 10 per account, 30 per address and 500 signed out in all.
 */
const DAILY = { account: 10, address: 30, signedOut: 500 }
const DONE = "Thanks, that's a lot of feedback for one day. Try again tomorrow."

export const POST = route({ auth: "public", query: feedbackQuery, body: feedbackBody, maxBody: 8 * 1024, rate: { key: "feedback.send", limit: 5, windowSec: 60, anonGlobal: 60 } }, async ({ req, query, body, ip, ipHash, bodySha256 }) => {
  const { human, rest } = splitHuman(body)
  let from: Sender
  if (query.as === "brand") {
    const brand = await getBrandActor()
    if (!brand) throw unauthenticated("Sign in to Brand Studio to continue.")
    if (brand.role === "yard_setup") throw forbidden("Yard setup can't send feedback for a brand.")
    from = { kind: "brand", userId: brand.userId, brandId: brand.brandId }
  } else {
    const shopper = await getShopper()
    if (!shopper && query.as === "shopper") throw unauthenticated()
    from = shopper ? { kind: "shopper", userId: shopper.userId } : { kind: "anon", email: rest.email || null }
  }
  // A bot gets the same answer as a person, and nothing is kept.
  if (from.kind === "anon" && (await humanCheck(req, human, "feedback", ip, bodySha256)) === "bot") return json({ ok: true }, 201)
  const budgets: [string, number][] =
    from.kind === "anon" ? [...(ipHash ? [[`feedback:ip:${ipHash}`, DAILY.address] as [string, number]] : []), ["feedback:signed-out", DAILY.signedOut]] : [[`feedback:${from.userId}`, DAILY.account]]
  for (const [key, limit] of budgets) {
    const r = await dailyHit(key, limit)
    if (!r.ok) throw rateLimited(r.retryAfter, DONE)
  }
  await sendFeedback(from, rest, deviceFrom(req.headers))
  return json({ ok: true }, 201)
})
