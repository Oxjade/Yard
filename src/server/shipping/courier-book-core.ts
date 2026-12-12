import { COURIER_PICKUP_PATH, type CourierBookPickup } from "../../lib/brand-emails"
import { pickCourierTiers, type CourierChoice, type PickableRate } from "./courier-core"
import { isCourierFallback } from "./courier-fallback"

/**
 * "Book pickup" rules with no I/O (docs/SHIPPING.md › Booking a pickup safely): where the rider may
 * be sent, when the order's stored quote can't be reused, which courier a re-quote books, and when
 * Yard reminds the brand to book. No server-only, so tests run it as it is; courier-book.ts and
 * late.ts do the I/O.
 */

/** The brand's saved pickup address (courier_settings), as booking reads it. */
export type BookingPickup = {
  source?: string | null
  provider: string | null
  providerAddressCode: string | null
  verifiedAt: Date | string | null
  updatedAt?: Date | string | null
}

/**
 * Where a rider would collect, for the connected courier service:
 *  - `own`: the brand's own address (set in Studio, by Yard or from its location link), verified;
 *  - `city_point`: Yard's city pickup point it was put on (verified when it was copied);
 *  - `unverified`: saved, but the courier service hasn't verified it (or verified it for another service);
 *  - `missing`: no pickup address.
 */
export type PickupState = CourierBookPickup

export function pickupStateFor(settings: BookingPickup | null | undefined, providerId: string): PickupState {
  if (!settings) return "missing"
  if (!settings.providerAddressCode || settings.provider !== providerId || !settings.verifiedAt) return "unverified"
  return settings.source === "city_default" ? "city_point" : "own"
}

/** Where a brand adds or fixes its pickup address: Studio › Shipping › Courier pickup. */
export const PICKUP_ACTION = { label: "Add pickup address", href: COURIER_PICKUP_PATH } as const

/**
 * Why no rider can be booked from this brand's pickup address (null when one can: its own verified
 * address, or Yard's city point it confirms in Studio). Booking never sends a rider to a stand-in
 * sender (courier-stand-in.ts): that only priced the order. The message says what to do and where;
 * Studio shows it with PICKUP_ACTION.
 */
export function bookingPickupRefusal(settings: BookingPickup | null | undefined, provider: { id: string; label: string }): { kind: "missing" | "unverified"; message: string } | null {
  const state = pickupStateFor(settings, provider.id)
  if (state === "missing") return { kind: "missing", message: "Add your pickup address before booking: the rider collects the parcel from it. Open Studio › Shipping › Courier pickup, save your address, then book the pickup here." }
  if (state === "unverified") return { kind: "unverified", message: `${provider.label} hasn't verified your pickup address yet, so no rider can be sent to it. Open Studio › Shipping › Courier pickup and save it again (or use your current location), then book the pickup here.` }
  return null
}

/**
 * Why booking must re-quote instead of reusing the stored quote's request token (null: the token may
 * be reused, if the provider still honours it, courier-core.ts tokenUsable):
 *  - `fallback`: Yard's own courier price (courier-fallback.ts): no courier quote behind it;
 *  - `stand_in`: priced from a stand-in sender (Yard's city point, courier-stand-in.ts): its token
 *    would send the rider to Yard's point, not the brand;
 *  - `city_point`: the brand ships from Yard's city point, not its own verified address: always
 *    priced afresh from the point as it is now;
 *  - `settings_changed`: the brand's pickup settings (address or parcel) changed after the stored
 *    quote (`quotedAt`): its token holds the old sender.
 * `quotedAt` null: the stored quote isn't read yet (only the reasons that need none are checked).
 */
export type RequoteReason = "fallback" | "stand_in" | "city_point" | "settings_changed"

export function requoteReason(choice: Pick<CourierChoice, "quoteId" | "standIn">, settings: Pick<BookingPickup, "source" | "updatedAt"> | null | undefined, quotedAt: Date | string | null = null): RequoteReason | null {
  if (isCourierFallback(choice)) return "fallback"
  if (choice.standIn) return "stand_in"
  if (settings?.source === "city_default") return "city_point"
  if (quotedAt && settings?.updatedAt && new Date(settings.updatedAt).getTime() > new Date(quotedAt).getTime()) return "settings_changed"
  return null
}

/**
 * The rate a re-quote books: the shopper's own courier and service when the re-quote still offers
 * it; otherwise Yard's pick the way checkout picks (pickCourierTiers: door to door, not on
 * YARD_COURIER_EXCLUDE, a positive price), Standard (the cheapest), or for an Express order the
 * fastest when there is one. Yard's own courier price (the fallback) books Standard. Only rates in
 * the order's currency count. Null: no courier Yard offers can collect it.
 */
export function rateForBooking<T extends PickableRate & { serviceCode: string; currency: string }>(rates: readonly T[], choice: Pick<CourierChoice, "courierId" | "serviceCode" | "currency" | "tier">, exclude: readonly string[]): T | null {
  const priced = rates.filter((r) => r.currency === choice.currency)
  const same = priced.find((r) => r.courierId === choice.courierId && r.serviceCode === choice.serviceCode)
  if (same) return same
  const picks = pickCourierTiers(priced, exclude)
  return (choice.tier === "express" ? picks.express : null) ?? picks.standard
}

/** Lagos daytime: a reminder isn't sent before 8:00 or from 21:00 (the hourly check sends it at the next run in the window). */
export const NUDGE_HOURS = { from: 8, to: 21 } as const

/**
 * Whether Yard reminds the brand to book a courier order's pickup (late.ts checkLate, once per
 * order): paid, not shipped and not closed, paid with a courier rate, no live courier shipment (none,
 * or one that failed or the courier cancelled), and its ship-by date reached (`today` and `shipBy`
 * are yyyy-mm-dd in the brand's time zone), during the day there (`hour`, 0–23).
 */
export function bookNudgeDue(x: { status: string; paid: boolean; courier: boolean; shipment: string | null; shipBy: string | null; today: string; hour: number }): boolean {
  if (!x.paid || !x.courier || (x.status !== "paid" && x.status !== "processing")) return false
  if (x.shipment && x.shipment !== "failed" && x.shipment !== "cancelled") return false
  if (!x.shipBy || x.today < x.shipBy) return false
  return x.hour >= NUDGE_HOURS.from && x.hour < NUDGE_HOURS.to
}

/** The brand's "New order" push for an order paid with a courier rate ends with this; tapping it opens the order. */
export const BOOK_PICKUP_PUSH_LINE = "Book the courier pickup when it's packed."

/** The new-order push body: what was bought, and for a courier order what the brand does next. */
export const newOrderPushBody = (what: string, courier: boolean) => (courier ? `${what}. ${BOOK_PICKUP_PUSH_LINE}` : what)
