import { pickupLinkBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { pathId } from "@/server/orders/access"
import { copyPickupLink, sendPickupLink } from "@/server/shipping/pickup-link"

/**
 * POST /api/admin/delivery/couriers/readiness/{brandId}/link { via } (brands.email; brands.founding
 * for a founding brand nobody has claimed, checked in the handler): a new one-time location link to
 * /pickup/{token}, where the brand sets its pickup address from its phone without signing in. Any
 * earlier link of the brand stops working.
 *  - via "email": emailed to the brand's owners and admins (or, unclaimed, its claim-link address),
 *    with a Studio notification. One email a day per brand, shared with "Remind owner" (429 with
 *    Retry-After); 409 when there's no address on file. Audited shipping.courier_pickup_link_sent.
 *  - via "copy": the link is returned once to send another way (WhatsApp). Audited
 *    shipping.courier_pickup_link_copied.
 * 403 when the brand is ready already, has no shipping settings, ships from outside the courier
 * area, or couriers are off (docs/SHIPPING.md › Courier readiness › Location link).
 */
export const POST = route(
  { auth: "admin", permission: "brands.email", body: pickupLinkBody, maxBody: 1024, rate: { key: "admin.delivery.pickup.link", limit: 20, windowSec: 60 } },
  async ({ actor, params, body, ipHash }) => (body.via === "copy" ? copyPickupLink(actor, pathId(params.brandId), ipHash) : sendPickupLink(actor, pathId(params.brandId), ipHash)),
)
