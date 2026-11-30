import { z } from "zod"

/**
 * Device-location contracts ("Use my current location", docs/APP.md). Coordinates are WGS84
 * decimal degrees; JSON numbers only (no strings), finite, in range, and never the 0,0 placeholder.
 */

export const latitude = z.number({ error: "Send the latitude as a number." }).finite().min(-90, { error: "Latitude runs from -90 to 90." }).max(90, { error: "Latitude runs from -90 to 90." })
export const longitude = z.number({ error: "Send the longitude as a number." }).finite().min(-180, { error: "Longitude runs from -180 to 180." }).max(180, { error: "Longitude runs from -180 to 180." })

/** Optional `lat` / `lng` on an address object: both or neither, and not 0,0. Use with `.superRefine(bothOrNeither)`. */
export const optionalCoords = { lat: latitude.optional(), lng: longitude.optional() }

export function bothOrNeither(v: { lat?: number; lng?: number }, ctx: z.RefinementCtx) {
  if ((v.lat === undefined) !== (v.lng === undefined)) ctx.addIssue({ code: "custom", path: [v.lat === undefined ? "lat" : "lng"], message: "Send lat and lng together." })
  else if (v.lat === 0 && v.lng === 0) ctx.addIssue({ code: "custom", path: ["lat"], message: "That location isn't valid." })
}

/** POST /api/geo/reverse?as=shopper|brand */
export const reverseBody = z.object({ lat: latitude, lng: longitude }).strict().superRefine(bothOrNeither)
export type ReverseBody = z.infer<typeof reverseBody>

export type ReverseDto = {
  /** Street and number, then the area ("12 Bode Thomas Street, Surulere"); null when only the area or city is known. */
  line1: string | null
  city: string | null
  /** State / region in the words the address forms list ("Lagos", "Federal Capital Territory"). */
  region: string | null
  postcode: string | null
  /** ISO 3166-1 alpha-2 (upper case), or null. */
  country: string | null
  /** True when the street isn't known (only the area or city): ask the person to type it. */
  approximate: boolean
}
