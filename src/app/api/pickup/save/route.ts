import { pickupLinkSaveBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { savePickupByLink } from "@/server/shipping/pickup-link"

/**
 * POST /api/pickup/save { token, contactName, phone, email, address, city, state?, country, lat?, lng? }
 * → PickupLinkSavedDto: a brand saves its courier pickup address from its location link, without
 * signing in. Studio's own save (validated with the courier service; a refusal is a 400 on
 * `address` and the link keeps working). Used up once verified; audited
 * shipping.courier_pickup_set_by_link; the brand and the admins who see Delivery are notified.
 * Same-origin only (CSRF), 10 a minute per IP and 5 a minute / 30 a day per link.
 */
export const POST = route(
  { auth: "public", body: pickupLinkSaveBody, maxBody: 4096, cache: "no-store", rate: { key: "pickup.save", limit: 10, windowSec: 60, anonGlobal: 120 } },
  async ({ body, ipHash }) => savePickupByLink(body, ipHash),
)
