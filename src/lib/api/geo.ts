import { api } from "./client"
import type { ReverseDto } from "./contracts/geo"

/** The address at a device location (POST /api/geo/reverse). `as`: whose session asks. */
export function reverseGeocode(lat: number, lng: number, as: "shopper" | "brand" | "admin") {
  return api<ReverseDto>("/api/geo/reverse", { query: { as }, body: { lat, lng } })
}
