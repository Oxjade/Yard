import { promotionUpdateBody, type PromotionResponse } from "@/lib/api/contracts/promotions"
import { idParam } from "@/server/catalog/params"
import { route } from "@/server/http/route"
import { deletePromotion, updatePromotion } from "@/server/promo-codes/studio"

/**
 * PATCH /api/studio/promotions/{id} (owners and admins) → { promotion }: only the fields sent;
 * `{ "paused": true }` pauses. A code already used keeps its code, discount and products (409). Audited.
 */
export const PATCH = route(
  { auth: "brand", permission: "any_member", body: promotionUpdateBody, maxBody: 64 * 1024, rate: { key: "studio.promotions.write", limit: 60, windowSec: 60 } },
  async ({ actor, params, body, ipHash }) => ({ promotion: await updatePromotion(actor, idParam(params, "id"), body, ipHash) }) satisfies PromotionResponse,
)

/** DELETE /api/studio/promotions/{id} (owners and admins) → { ok: true }. Past orders keep their discount. Audited. */
export const DELETE = route(
  { auth: "brand", permission: "any_member", rate: { key: "studio.promotions.write", limit: 60, windowSec: 60 } },
  async ({ actor, params, ipHash }) => deletePromotion(actor, idParam(params, "id"), ipHash),
)
