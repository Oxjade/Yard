import { cityPointsApplyBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { applyCityPoints } from "@/server/shipping/city-points"

/**
 * POST /api/admin/delivery/couriers/city-points/apply {} (brands.founding): "Use city pickup points
 * for brands without an address". Every listed brand with no pickup address, shipping from the
 * courier area, whose city has a verified point, ships from that point from now on (never a brand
 * with an address of its own) and is emailed a location link to share its exact spot. Answers per
 * city and why the rest were left. Twice a minute.
 */
export const POST = route(
  { auth: "admin", permission: "brands.founding", body: cityPointsApplyBody, maxBody: 256, rate: { key: "admin.delivery.city_points.apply", limit: 2, windowSec: 60 } },
  async ({ actor, ipHash }) => applyCityPoints(actor, ipHash),
)
