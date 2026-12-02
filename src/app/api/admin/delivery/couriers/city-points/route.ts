import { cityPointBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { adminCityPoints, saveCityPoint } from "@/server/shipping/city-points"

/**
 * GET /api/admin/delivery/couriers/city-points (shipping.view): Yard's pickup point per city, how
 * many brands ship from each, and how many brands with no pickup address each would set up now
 * (docs/SHIPPING.md › City pickup points). Database only, no provider calls.
 */
export const GET = route({ auth: "admin", permission: "shipping.view", rate: { key: "admin.delivery.city_points", limit: 60, windowSec: 60 } }, async () => adminCityPoints())

/**
 * POST /api/admin/delivery/couriers/city-points (brands.founding): a new city's pickup point,
 * checked with the courier service's address validation (400 `address` when it refuses; saved
 * unverified with a `notice` when it can't answer). One per city: 400 `city` for a second.
 * Audited shipping.city_point_saved. 10 a minute, since each save may call the provider.
 */
export const POST = route(
  { auth: "admin", permission: "brands.founding", body: cityPointBody, maxBody: 4 * 1024, rate: { key: "admin.delivery.city_points.save", limit: 10, windowSec: 60 } },
  async ({ actor, body, ipHash }) => saveCityPoint(actor, null, body, ipHash),
)
