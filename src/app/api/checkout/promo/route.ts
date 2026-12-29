import { promoPreviewBody } from "@/lib/api/contracts/promotions"
import { mergeAnonCart } from "@/server/cart"
import { route } from "@/server/http/route"
import { previewPromoCodes } from "@/server/promo-codes/preview"

/**
 * POST /api/checkout/promo (shopper) { currency, codes } → { applied, refused, discountMinor }.
 * What promo codes take off the shopper's server cart, one code per shop. Prices only: nothing is
 * taken or stored, and the codes are checked again when the order is placed. Limits: 20 a minute
 * and 100 a day per person, so codes can't be guessed.
 */
export const POST = route({ auth: "shopper", body: promoPreviewBody, maxBody: 4 * 1024, rate: { key: "checkout.promo", limit: 20, windowSec: 60, daily: 100 } }, async ({ actor, body }) => {
  await mergeAnonCart(actor.userId)
  return previewPromoCodes(actor, body)
})
