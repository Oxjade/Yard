import { pickupLinksBulkBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { adminCourierReadiness } from "@/server/shipping/courier-readiness"
import { sendPickupLinksBulk } from "@/server/shipping/pickup-link"

/**
 * POST /api/admin/delivery/couriers/readiness/links {} (brands.email): "Send to all not-ready
 * brands with an email". One location link email per brand with no verified pickup address and an
 * address on file, skipping brands emailed in the last 24 hours and founding brands nobody has
 * claimed unless the admin holds brands.founding. Answers how many were sent and why the rest
 * weren't. Twice a minute.
 */
export const POST = route(
  { auth: "admin", permission: "brands.email", body: pickupLinksBulkBody, maxBody: 256, rate: { key: "admin.delivery.pickup.links", limit: 2, windowSec: 60 } },
  async ({ actor, ipHash }) => sendPickupLinksBulk(actor, ipHash, (await adminCourierReadiness()).brands),
)
