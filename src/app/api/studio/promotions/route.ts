import { promotionCreateBody, type PromotionResponse } from "@/lib/api/contracts/promotions"
import { json, route } from "@/server/http/route"
import { createPromotion, listPromotions } from "@/server/promo-codes/studio"

/** GET /api/studio/promotions → { promotions, canEdit }: the active shop's promo codes, newest first. Any member may read them. */
export const GET = route({ auth: "brand", permission: "any_member", rate: { key: "studio.promotions", limit: 120, windowSec: 60 } }, async ({ actor }) => listPromotions(actor))

/** POST /api/studio/promotions (owners and admins) → 201 { promotion }. 409 with field `code` when the shop already has that code. Audited. */
export const POST = route(
  { auth: "brand", permission: "any_member", body: promotionCreateBody, maxBody: 64 * 1024, rate: { key: "studio.promotions.write", limit: 30, windowSec: 60 } },
  async ({ actor, body, ipHash }) => json({ promotion: await createPromotion(actor, body, ipHash) } satisfies PromotionResponse, 201),
)
