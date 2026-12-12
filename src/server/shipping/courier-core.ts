import { createHash } from "node:crypto"
import type { CourierStandIn } from "./courier-stand-in"
import type { CourierStatus } from "./providers/courier-types"

/**
 * Courier shipping rules with no I/O (docs/SHIPPING.md), shared by quoting, booking, the webhook
 * and the tests.
 */

/** What an order remembers about the courier rate the shopper paid (order_refs.quoted.courier). Never the request token. */
export type CourierChoice = {
  provider: string
  /** courier_quotes.id: the provider's request token stays in that row, server side. */
  quoteId: string
  courierId: string
  serviceCode: string
  name: string
  /**
   * The courier's own price for it, as the provider quoted it (order currency = the provider's
   * currency): the courier money Yard collected and its wallet pays out. Not what the shopper paid
   * in all when there's a handling charge (see `handlingMinor`).
   */
  amountMinor: number
  /**
   * Yard's courier handling charge on top (YARD_COURIER_HANDLING_MINOR): Yard revenue, never courier
   * money. The shopper paid amountMinor + handlingMinor as one delivery price. Absent on orders
   * placed before the charge existed (0).
   */
  handlingMinor?: number
  currency: string
  eta: string | null
  /** Which of Yard's two choices the shopper took ("standard" = cheapest, "express" = fastest). Absent on orders placed before Yard picked the courier. */
  tier?: CourierTier
  /**
   * Where the provider's address validation put the shopper's address, when it said (for "how far
   * away is your order"). Never shown as such; absent when the provider gave no coordinates.
   */
  receiver?: { lat: number; lng: number }
  /**
   * The price was quoted from a STAND-IN sender, not the brand's own verified pickup address
   * (courier-stand-in.ts): Yard's verified city point in the brand's state (`city_point`), or no
   * point, Yard's own courier price by the brand's state (`state`). Booking must never reuse that
   * quote's request token (its sender is Yard's point, not the brand): it re-quotes from the brand's
   * own verified address. Absent when the brand's own address, or its city_default point, priced it.
   */
  standIn?: CourierStandIn
}

export type CourierTier = "standard" | "express"

/** The one delivery price the shopper pays for a courier choice: the courier's price plus Yard's handling charge. */
export const courierShopperPrice = (c: Pick<CourierChoice, "amountMinor" | "handlingMinor">) => c.amountMinor + (c.handlingMinor ?? 0)

export const COURIER_PROVIDER_PREFIX = "courier:"
export const isCourierProviderId = (id: string | null | undefined) => !!id && id.startsWith(COURIER_PROVIDER_PREFIX)

/** The option key a shopper picks: stable across re-quotes for the same courier and service. */
export const courierOptionKey = (courierId: string, serviceCode: string) => `c:${courierId}:${serviceCode}`.replace(/[^\w:.-]/g, "_").slice(0, 80)

/** A stable hash of what a rate depends on (provider, both addresses, pickup day, parcel). */
export function quoteCacheKey(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}

const pad = (n: number) => String(n).padStart(2, "0")

/** yyyy-mm-dd in a time zone. */
export function ymdIn(timeZone: string, ms: number) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms))
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "00"
  return `${get("year")}-${get("month")}-${get("day")}`
}

function addDays(ymd: string, n: number) {
  const d = new Date(`${ymd}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}
const weekday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay()

/**
 * When the courier should collect: after the brand's shortest handling time, on a weekday, at
 * least tomorrow and at most 6 days out (Shipbubble takes pickup dates up to 7 days ahead).
 */
export function pickupDateFor(nowMs: number, timeZone: string, handlingMin: number) {
  const today = ymdIn(timeZone, nowMs)
  let date = today
  let added = 0
  const want = Math.max(1, Math.min(5, handlingMin))
  for (let i = 0; i < 6 && added < want; i++) {
    date = addDays(date, 1)
    if (weekday(date) !== 0 && weekday(date) !== 6) added++
  }
  while (weekday(date) === 0 || weekday(date) === 6) date = addDays(date, 1)
  return date
}

/**
 * Whether booking can reuse the quote's request token: the provider still honours it, and its
 * pickup date hasn't passed (a courier can't collect yesterday). Otherwise booking re-quotes.
 */
export function tokenUsable(q: { tokenExpiresAt: Date; pickupDate: string | null }, nowMs: number, timeZone: string) {
  if (q.tokenExpiresAt.getTime() <= nowMs + 60_000) return false
  if (q.pickupDate && q.pickupDate < ymdIn(timeZone, nowMs)) return false
  return true
}

/**
 * A re-quote that costs more than the shopper paid: Yard pays the difference from the courier
 * wallet. Up to the cap that's silent; above it Admin is alerted (the booking still goes ahead,
 * so the brand's order isn't held up).
 */
export function absorbDecision(collectedMinor: number, costMinor: number, capMinor: number) {
  const diff = costMinor - collectedMinor
  return { diffMinor: diff, overCap: diff > capMinor }
}

/** The order's courier shipment (courier_shipments) as "Book pickup" reads it. */
export type BookedShipment = { status: string; bookedAt?: Date | string | null }

/**
 * The states a courier shipment that was booked once can be booked again from: the courier
 * cancelled the pickup (`cancelled`), or a booking after that didn't go through (`failed`), or
 * Yard is paying that new booking's courier money into the wallet first (`funding`, the top-up
 * step of the same booking, courier-topup.ts).
 */
export const REBOOK_FROM: readonly string[] = ["cancelled", "failed", "funding"]

/**
 * Why "Book pickup" can't run on this order (null when it can): a paid order that hasn't shipped
 * and isn't closed; or one that reads shipped only because an earlier courier booking on its
 * shipment moved it there (`shipment.bookedAt`), which is no longer live (REBOOK_FROM: the courier
 * cancelled the pickup) and the brand didn't ship it another way since (`shippedByHand`: it recorded
 * a shipment itself). A shipment that never booked (`failed` on a paid order) books again as a paid
 * order does. Booking never changes when an order becomes shipped: the new booking records it again.
 */
export function bookRefusal(order: { status: string; paid: boolean }, quoted: { courier?: unknown } | null, shipment: BookedShipment | null = null, shippedByHand = false): string | null {
  if (!quoted?.courier) return "This order wasn't paid with a courier rate, so add tracking by hand."
  if (!order.paid) return "This order isn't paid yet. Don't ship it until it is."
  if (order.status === "cancelled" || order.status === "refunded") return `This order was ${order.status}, so there's nothing to ship.`
  if (order.status === "paid" || order.status === "processing") return null
  if (order.status === "shipped" && shipment?.bookedAt && REBOOK_FROM.includes(shipment.status) && !shippedByHand) return null
  return "This order has already shipped."
}

const SHIPPED_STEPS = new Set(["shipped", "in_transit", "out_for_delivery", "delivered"])

/**
 * The shipment event a courier status adds to the order's timeline, given the events already on
 * it (each step once; nothing after delivery). Pending/confirmed add nothing: booking already
 * recorded "shipped".
 */
export function eventForCourierStatus(status: CourierStatus, existing: string[]): "shipped" | "in_transit" | "delivered" | "exception" | null {
  const has = (s: string) => existing.includes(s)
  if (has("delivered") || has("returned")) return null
  switch (status) {
    case "picked_up":
    case "in_transit":
      if (has("in_transit")) return null
      return existing.some((s) => SHIPPED_STEPS.has(s)) ? "in_transit" : "shipped"
    case "delivered":
      return "delivered"
    case "cancelled":
      return existing[existing.length - 1] === "exception" ? null : "exception"
    default:
      return null
  }
}

/**
 * The courier_shipments.status a provider status moves a booked shipment to (never backwards). A
 * cancellation after the courier collected the parcel (`in_transit`) is `needs_review`, not
 * `cancelled`: the parcel is with the courier, so Yard checks with them rather than letting the
 * brand book (and pay for) a second rider. A shipment being booked again (`booking`, `funding`)
 * isn't moved by an update: it holds no live booking yet.
 */
export function shipmentStateFor(current: string, status: CourierStatus): string {
  if (current === "delivered" || current === "cancelled" || current === "booking" || current === "funding") return current
  if (status === "delivered") return "delivered"
  if (status === "cancelled") return current === "in_transit" ? "needs_review" : "cancelled"
  if ((status === "picked_up" || status === "in_transit") && current !== "in_transit") return "in_transit"
  return current
}

/**
 * What checkout offers: live courier rates replace the brand's own parcel rates (standard and
 * express) when there are any, and its store pickup stays. No courier rates (couriers off, no
 * address yet, the provider down or silent): the brand's own options, unchanged.
 */
export function mergeCourierOptions<T extends { service: string; available: boolean }>(manual: T[], live: T[]): T[] {
  if (!live.length) return manual
  return [...live, ...manual.filter((o) => o.service === "pickup" && o.available)]
}

/** Why a courier brand's parcel can't be placed: the courier gave no price for the shopper's address (it refused the address, or no door-to-door courier serves it). */
export const COURIER_UNPRICED = "We couldn't get a courier price for this address right now. Check the address or try again in a moment."

/** Why a courier brand's parcel can't be placed in a checkout charging another currency: courier money is NGN (the provider's currency). */
export const COURIER_NGN_ONLY = "This brand's courier delivery is charged in naira. Pay in NGN (₦) to order it."

/**
 * The buyer's note when checkout offers Yard's own courier price (courier-fallback.ts): information,
 * not an error. The price is final: no refund when the booked courier costs less, no surcharge when
 * it costs more.
 */
export const COURIER_ESTIMATED = "Yard's courier price for this address. We'll book the courier when your order ships."

/**
 * What a brand group offers, given its live courier answer. A brand that ships by courier
 * (`live.atCheckout`) is never priced by its own fixed parcel rates: with courier rates, those
 * replace them (mergeCourierOptions); before the address is known (the cart) only its store
 * pickup is offered and the parcel is `pending`, priced at checkout; with an address but no live
 * rate because the provider couldn't be asked (down, slow), Yard's own courier price
 * (`live.fallback`, courier-fallback.ts) and its store pickup, with `note` saying it's Yard's price.
 * With no fallback (the courier refused the address or no door-to-door courier serves it, or the
 * checkout charges another currency): store pickup alone, and `reason` (`live.reason`, else
 * COURIER_UNPRICED).
 * A brand that doesn't ship by courier (couriers off, ships from outside the courier area, or a
 * checkout charging another currency) keeps its own options, unchanged. Every brand shipping from
 * Nigeria ships by courier, with or without its own verified pickup address (courier-stand-in.ts).
 */
export function courierDelivery<T extends { service: string; available: boolean }>(manual: T[], live: { options: T[]; atCheckout: boolean; fallback?: T; reason?: string }, hasAddress: boolean): { options: T[]; pending: boolean; reason?: string; note?: string } {
  if (!live.atCheckout || live.options.length) return { options: mergeCourierOptions(manual, live.options), pending: false }
  const pickup = manual.filter((o) => o.service === "pickup" && o.available)
  if (!hasAddress) return { options: pickup, pending: true }
  if (live.fallback) return { options: [live.fallback, ...pickup], pending: false, note: COURIER_ESTIMATED }
  return { options: pickup, pending: false, reason: live.reason ?? COURIER_UNPRICED }
}

/* ---------- Yard picks the courier ---------- */

/** What picking reads from a rate (CourierRate has all of it). */
export type PickableRate = { courierId: string; courierName: string; amountMinor: number; transitDays: [number, number] | null; serviceType?: string | null }

/**
 * Whether a rate is door to door: the courier collects from the brand and delivers to the buyer.
 * Drop-off services (the brand takes the parcel to a station) and self pick-up services (the buyer
 * collects from a station, e.g. "Fez (Self Pick-up)") are never offered: Yard promises delivery.
 */
export const doorToDoor = (r: Pick<PickableRate, "courierName" | "serviceType">) =>
  (r.serviceType ?? "").trim().toLowerCase() !== "dropoff" && !/self[\s-]*pick[\s-]*up|drop[\s-]*off/i.test(r.courierName)

/**
 * YARD_COURIER_EXCLUDE: couriers Yard never offers, by id or name ("gigl, DHL Express"). Entries are
 * matched case-insensitively against a rate's courier id and its name. Problems: entries that
 * can't be a courier id or name (the boot check lists them).
 */
export function parseCourierExclude(raw: string | undefined): { list: string[]; problems: string[] } {
  const parts = (raw ?? "")
    .split(",")
    .map((x) => x.trim().replace(/\s+/g, " ").toLowerCase())
    .filter(Boolean)
  const problems: string[] = []
  const list: string[] = []
  for (const p of parts) {
    if (p.length > 80 || !/^[\p{L}\p{N}][\p{L}\p{N} ._&'()-]*$/u.test(p)) problems.push(`YARD_COURIER_EXCLUDE: "${p.slice(0, 40)}" isn't a courier id or name (letters, digits, spaces and . _ & ' ( ) - only)`)
    else if (!list.includes(p)) list.push(p)
  }
  if (list.length > 50) problems.push("YARD_COURIER_EXCLUDE lists more than 50 couriers")
  return { list: list.slice(0, 50), problems }
}

/** Whether the exclude list names this courier (by id or by name, case-insensitive). */
export const courierExcluded = (r: Pick<PickableRate, "courierId" | "courierName">, exclude: readonly string[]) => {
  if (!exclude.length) return false
  const id = r.courierId.trim().toLowerCase()
  const name = r.courierName.trim().replace(/\s+/g, " ").toLowerCase()
  return exclude.includes(id) || exclude.includes(name)
}

/** Sorting key for speed: the slowest promised day first, then the earliest; no ETA ranks last. */
const speedOf = (r: PickableRate): [number, number] => (r.transitDays ? [r.transitDays[1], r.transitDays[0]] : [Infinity, Infinity])
const fasterThan = (a: PickableRate, b: PickableRate) => {
  const [ah, al] = speedOf(a)
  const [bh, bl] = speedOf(b)
  return ah !== bh ? ah < bh : al < bl
}
const sameSpeed = (a: PickableRate, b: PickableRate) => !fasterThan(a, b) && !fasterThan(b, a)

/**
 * The (at most) two courier choices Yard offers a brand group, from every rate the provider gave:
 *  - **standard**: the cheapest rate (a tie goes to the faster ETA, then the provider's order);
 *  - **express**: the fastest rate by its ETA (a tie goes to the cheaper), offered only when it is
 *    a different rate and really faster than standard (both ETAs known, express arrives sooner).
 * Drop-off and self pick-up services, and couriers on the exclude list (YARD_COURIER_EXCLUDE), are
 * dropped first. Pure: same rates in, same
 * picks out, so a held quote always shows the same two options.
 */
export function pickCourierTiers<T extends PickableRate>(rates: readonly T[], exclude: readonly string[] = []): { standard: T | null; express: T | null } {
  const usable = rates.filter((r) => Number.isSafeInteger(r.amountMinor) && r.amountMinor > 0 && doorToDoor(r) && !courierExcluded(r, exclude))
  let standard: T | null = null
  for (const r of usable) if (!standard || r.amountMinor < standard.amountMinor || (r.amountMinor === standard.amountMinor && fasterThan(r, standard))) standard = r
  if (!standard) return { standard: null, express: null }
  let fastest: T | null = null
  for (const r of usable) {
    if (!r.transitDays) continue
    if (!fastest || fasterThan(r, fastest) || (sameSpeed(r, fastest) && r.amountMinor < fastest.amountMinor)) fastest = r
  }
  const express = fastest && fastest !== standard && standard.transitDays && fasterThan(fastest, standard) ? fastest : null
  return { standard, express }
}

export const COURIER_TIER_LABEL: Record<CourierTier, string> = { standard: "Standard", express: "Express" }
