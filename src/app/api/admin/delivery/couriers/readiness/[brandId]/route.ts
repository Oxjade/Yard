import { courierSettingsBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { pathId } from "@/server/orders/access"
import { adminPickupSettings, adminSavePickup } from "@/server/shipping/courier-readiness"

/**
 * GET /api/admin/delivery/couriers/readiness/{brandId} (brands.founding): the courier pickup
 * settings of a founding brand nobody has claimed, as Studio shows them. 403 for a brand with an
 * owner (the owner sets it in Studio).
 */
export const GET = route({ auth: "admin", permission: "brands.founding", rate: { key: "admin.delivery.pickup.read", limit: 60, windowSec: 60 } }, async ({ params }) => adminPickupSettings(pathId(params.brandId)))

/**
 * PUT /api/admin/delivery/couriers/readiness/{brandId} (brands.founding): Yard saves that brand's
 * pickup address and default parcel through Studio's own save (validated with the courier service;
 * a refusal is a 400 on `address`; the service being down saves it unverified with a notice).
 * Audited as shipping.courier_pickup_set_by_yard. 10 a minute, since each save may call the provider.
 */
export const PUT = route(
  { auth: "admin", permission: "brands.founding", body: courierSettingsBody, rate: { key: "admin.delivery.pickup.save", limit: 10, windowSec: 60 } },
  async ({ actor, params, body, ipHash }) => adminSavePickup(actor, pathId(params.brandId), body, ipHash),
)
