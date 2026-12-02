import { cityPointBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { pathId } from "@/server/orders/access"
import { deleteCityPoint, saveCityPoint } from "@/server/shipping/city-points"

/**
 * PUT /api/admin/delivery/couriers/city-points/{id} (brands.founding): changes a city's pickup
 * point. Once the courier service verifies the new address, every brand shipping from the point
 * moves with it (`moved`); unverified, they keep its last verified address.
 */
export const PUT = route(
  { auth: "admin", permission: "brands.founding", body: cityPointBody, maxBody: 4 * 1024, rate: { key: "admin.delivery.city_points.save", limit: 10, windowSec: 60 } },
  async ({ actor, params, body, ipHash }) => saveCityPoint(actor, pathId(params.id), body, ipHash),
)

/** DELETE /api/admin/delivery/couriers/city-points/{id} (brands.founding): 409 while any brand ships from it. Audited shipping.city_point_deleted. */
export const DELETE = route(
  { auth: "admin", permission: "brands.founding", rate: { key: "admin.delivery.city_points.delete", limit: 10, windowSec: 60 } },
  async ({ actor, params, ipHash }) => deleteCityPoint(actor, pathId(params.id), ipHash),
)
