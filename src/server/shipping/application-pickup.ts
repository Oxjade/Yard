import { courierSettingsBody, type CourierSettingsBody } from "../../lib/api/contracts/shipping"
import { stateOfAddress } from "./courier-fallback"

/**
 * The courier pickup address a brand's application already holds (docs/SHIPPING.md › Owner setup):
 * pure, no I/O and no server-only, so tests run it as it is. Studio onboarding's Business info step
 * collects the country, the city (required), the phone (required), the contact email and an
 * optional "Studio or warehouse address" (one street line, "used for returns and pickups"); the
 * account step holds the applicant's name. There is no state field: it is read from the city (else
 * the street line) with the same rules as Yard's own courier price, so "Yaba" or "Ikeja, Lagos"
 * gives Lagos. Saved at approval as the brand's own pickup address (courier-settings.ts
 * savePickupFromApplication), the line Shipbubble checks is courierAddressLine's (street, city,
 * state, country), like any other save.
 */

/** Yard's default parcel (the pickup form's, a city point's and the location link's): 0.5 kg, 30 × 25 × 10 cm. */
export const DEFAULT_PICKUP_PARCEL = { parcelWeightGrams: 500, parcelLengthCm: 30, parcelWidthCm: 25, parcelHeightCm: 10 } as const

/** Why an application gives no pickup address: no street line typed, a country couriers don't collect in, or details the pickup form would refuse. */
export type ApplicationPickupSkip = "no_address" | "outside_area" | "invalid"

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "")
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {})

/** The pickup form's body from an application's stored data (`brand_onboardings.data`), or why there is none. */
export function applicationPickup(data: unknown, originCountries: readonly string[]): { body: CourierSettingsBody } | { skip: ApplicationPickupSkip; issues?: string[] } {
  const all = record(data)
  const business = record(all.business)
  const country = text(business.country)
  if (!originCountries.includes(country)) return { skip: "outside_area" }
  const address = text(business.address)
  // The pickup form's own minimum: a city alone would send the rider to the middle of town.
  if (address.length < 5) return { skip: "no_address" }
  const city = text(business.city)
  const state = country === "NG" ? (stateOfAddress({ city }) ?? stateOfAddress({ city: address })) : null
  const required = { phone: text(business.phone), address: address.slice(0, 300), city: city.slice(0, 80), ...(state ? { state } : {}), country, ...DEFAULT_PICKUP_PARCEL }
  const full = courierSettingsBody.safeParse({ contactName: text(record(all.account).name).slice(0, 120), email: text(business.contactEmail), ...required })
  if (full.success) return { body: full.data }
  // The name and email are optional on the pickup form (the owner's fill the gaps): one it would refuse is left out.
  const bare = courierSettingsBody.safeParse(required)
  if (bare.success) return { body: bare.data }
  return { skip: "invalid", issues: bare.error.issues.map((i) => i.path.join(".")) }
}
