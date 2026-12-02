import { cityPointApplyOneBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { pathId } from "@/server/orders/access"
import { applyCityPointToBrand } from "@/server/shipping/city-points"

/**
 * POST /api/admin/delivery/couriers/readiness/{brandId}/city-point {} (brands.founding): "Use Lagos
 * pickup point" for one brand with no pickup address. 409 when it has one (never replaced), 403 when
 * the rule doesn't apply (no verified point for its city, no shipping settings, outside the area).
 */
export const POST = route(
  { auth: "admin", permission: "brands.founding", body: cityPointApplyOneBody, maxBody: 256, rate: { key: "admin.delivery.city_points.apply_one", limit: 20, windowSec: 60 } },
  async ({ actor, params, ipHash }) => applyCityPointToBrand(actor, pathId(params.brandId), ipHash),
)
