import { countries, type CountryCode } from "@/config/markets"
import { stateForCity } from "../geo/reverse-core"

/**
 * The one-line address couriers check: street, city, state and country. Shipbubble refuses lines
 * without them ("…including the city, state and country of your address"), so an empty state is
 * filled from the city when Yard knows it, and the country is always written out. Parts already in
 * the street line aren't repeated.
 */
export function courierAddressLine(a: { address: string; city: string; state?: string | null; country: string; postcode?: string | null }): string {
  const street = a.address.trim()
  const city = a.city.trim()
  const state = a.state?.trim() || stateForCity(city, a.country) || ""
  const country = countries[a.country as CountryCode]?.name ?? a.country
  const have = street.toLowerCase()
  const parts = [street]
  for (const x of [city, state, a.postcode?.trim() ?? "", country]) if (x && !new RegExp(`(^|[^a-z])${x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(have) && !parts.some((p) => p.toLowerCase() === x.toLowerCase())) parts.push(x)
  return parts.filter(Boolean).join(", ")
}
