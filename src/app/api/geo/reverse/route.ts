import { reverseBody, type ReverseDto } from "@/lib/api/contracts/geo"
import { reverseGeocode } from "@/server/geo/reverse"
import { HttpError } from "@/server/http/errors"
import { route } from "@/server/http/route"

/**
 * POST /api/geo/reverse?as=shopper|brand|admin { lat, lng } → ReverseDto: the address at the device's
 * location, to prefill checkout's delivery address or Studio's courier pickup address ("Use my
 * current location"). Signed in only (a shopper, any member of the active brand, or an admin who
 * sets founding brands' pickup addresses in Admin › Delivery: brands.founding), 10 a minute
 * and 100 a day per person; answers are cached per ~50 m cell, so the third-party geocoder
 * (OpenStreetMap Nominatim, YARD_GEOCODER) is asked at most once a second for the whole server.
 * The coordinates aren't stored or logged here: the address form sends them on with the address.
 * 404 when nothing is known about the place (type the address instead).
 */
export const POST = route(
  { auth: "multi", as: ["shopper", "brand", "admin"], permission: { admin: "brands.founding" }, body: reverseBody, maxBody: 1024, cache: "no-store", rate: { key: "geo.reverse", limit: 10, windowSec: 60, daily: 100 } },
  async ({ body }): Promise<ReverseDto> => {
    const r = await reverseGeocode(body.lat, body.lng)
    if (!r) throw new HttpError(404, "not_found", "We couldn't find an address at your location. Type your address instead.")
    return { line1: r.line1, city: r.city, region: r.region, postcode: r.postcode, country: r.country, approximate: r.approximate }
  },
)
