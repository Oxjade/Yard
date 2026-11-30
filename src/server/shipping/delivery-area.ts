import "server-only"
import type { CountryCode } from "@/config/markets"
import { deliveryAreaReason, deliveryRefusal, deliversTo, parseDeliveryCountries } from "@/lib/delivery-area"
import { HttpError } from "../http/errors"

/**
 * Where Yard delivers: YARD_DELIVERY_COUNTRIES (comma separated codes from src/config/markets.ts,
 * default NG), read on each call like the charge currencies, so tests and a restart pick up a
 * change. Unknown codes are ignored (env.ts warns about them at boot). See src/lib/delivery-area.ts.
 */
export function deliveryCountries(): CountryCode[] {
  return parseDeliveryCountries(process.env.YARD_DELIVERY_COUNTRIES).countries
}

/** "Yard delivers within Nigeria only for now." when Yard doesn't deliver to `country`, else null. */
export function outsideDeliveryReason(country: string): string | null {
  const list = deliveryCountries()
  return deliversTo(list, country) ? null : deliveryAreaReason(list)
}

/** 409 with the delivery-area reason for a checkout to a country Yard doesn't deliver to. */
export function assertDeliversTo(country: string) {
  const r = deliveryRefusal(country, deliveryCountries())
  if (r) throw new HttpError(r.status, r.code, r.message, r.fields)
}
