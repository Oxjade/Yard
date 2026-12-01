import { pickupReverseBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { pickupLinkReverse } from "@/server/shipping/pickup-link"

/**
 * POST /api/pickup/reverse { token, lat, lng } → ReverseDto: "Use my current location" on a
 * brand's location-link page (/pickup/{token}). No sign-in: the live link authorises it (410 used
 * or expired, 404 unknown). The same geocoder and ~50 m cache as /api/geo/reverse, and the same
 * limits: 10 a minute per IP and per link, 100 a day per link. The token travels in the body, never
 * the query string, so it stays out of request logs. Coordinates aren't stored or logged here.
 */
export const POST = route(
  { auth: "public", body: pickupReverseBody, maxBody: 1024, cache: "no-store", rate: { key: "pickup.reverse", limit: 10, windowSec: 60, anonGlobal: 120 } },
  async ({ body }) => pickupLinkReverse(body.token, body.lat, body.lng),
)
