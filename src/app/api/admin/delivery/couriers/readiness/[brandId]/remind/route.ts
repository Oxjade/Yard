import { remindPickupBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { pathId } from "@/server/orders/access"
import { remindPickup } from "@/server/shipping/courier-readiness"

/**
 * POST /api/admin/delivery/couriers/readiness/{brandId}/remind (brands.email): reminds a brand with
 * an owner to add its courier pickup address, as an in-app notification and an email to its owners
 * and admins. One per brand in any 24 hours, whoever sends it (429 with Retry-After otherwise).
 * Audited as shipping.courier_pickup_reminded, which Admin › Brands lists in the brand's email history.
 */
export const POST = route(
  { auth: "admin", permission: "brands.email", body: remindPickupBody, maxBody: 1024, rate: { key: "admin.delivery.pickup.remind", limit: 30, windowSec: 60 } },
  async ({ actor, params, ipHash }) => remindPickup(actor, pathId(params.brandId), ipHash),
)
