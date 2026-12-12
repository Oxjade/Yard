import "server-only"
import { and, asc, eq, inArray, isNull, lt, or } from "drizzle-orm"
import type { CurrencyCode } from "@/config/markets"
import type { BookPickupBody, StudioCourierDto } from "@/lib/api/contracts/shipping"
import { cityPickupConfirmed, cityPickupVersion } from "@/lib/city-points"
import { formatMoney } from "@/lib/money"
import type { BrandActor } from "../auth/dal"
import { writeAudit } from "../audit"
import { db, withTx, type Executor, type Tx } from "../db"
import { orderRefs, shipmentEvents, users } from "../db/schema"
import { courierEvents, courierShipments } from "../db/schema/courier"
import { orderStates } from "../db/schema/orders-v3"
import { conflict, HttpError, notConfigured, notFound, rule } from "../http/errors"
import { newId } from "../ids"
import { postCourierBooked } from "../ledger"
import { log } from "../log"
import { notify, notifyAdmins } from "../notify"
import { addEvent, announce, emailCustomer, lockOrder, orderUrl, syncFulfilment, type OrderActor } from "../orders/core"
import { bookingPickupRefusal, PICKUP_ACTION, rateForBooking, requoteReason, type RequoteReason } from "./courier-book-core"
import { absorbDecision, bookRefusal, courierShopperPrice, eventForCourierStatus, shipmentStateFor, tokenUsable, type CourierChoice } from "./courier-core"
import { courierSettingsFor, invalidateCourierSettings, noteCourierFailure, quoteFor, storedQuote, type ShopperAddress } from "./courier-quote"
import { fundBeforeBooking } from "./courier-topup"
import { FUNDING_MESSAGE } from "./courier-topup-core"
import { exactPoint, locationPoint } from "./order-distance"
import { recordCarrierShipment } from "./orders"
import { loadBrandShipping } from "./profile"
import { courierConfig, getCourier } from "./providers"
import { CourierError, type CourierProvider, type CourierRate, type CourierTracking } from "./providers/courier-types"

/**
 * Booking couriers and following them (docs/SHIPPING.md).
 *
 * "Book pickup" (Studio): one courier_shipments row per order is claimed in its own transaction
 * before the provider is called, so a double click, a second tab or a second member never books
 * twice. The provider call runs outside any transaction; its outcome is written in a second one
 * (shipment booked, ledger: courier wallet → shipping spent, order shipped, shopper told).
 *
 * A rider is only ever booked to the brand's own verified pickup address (or Yard's city point it
 * confirms): without one, booking is refused before anything is claimed or paid, with the way to
 * add it. The order's stored quote token is reused only when it was quoted from that same address
 * (courier-book-core.ts requoteReason); otherwise booking re-quotes. A shipment the courier
 * cancelled books again on the same row (bookRefusal).
 *
 * With automatic courier wallet top-ups on (courier-topup.ts), a booking the wallet can't cover
 * first waits in `funding` while Yard sends that order's courier money to the wallet; the pickup
 * then books itself (bookFundedShipment) once the wallet shows it.
 *
 * Updates (webhook, or the hourly tracking poll) move the shipment and the order along the
 * existing shipment states, and notify the shopper and the brand.
 */

type ShipmentRow = typeof courierShipments.$inferSelect
type OrderRow = typeof orderRefs.$inferSelect

const DONE = ["booked", "in_transit", "delivered"]
const STALE_BOOKING_MS = 3 * 60_000

const money = (minor: number, currency: string) => {
  try {
    return formatMoney(minor, currency as CurrencyCode)
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`
  }
}

const choiceOf = (o: Pick<OrderRow, "quoted">) => ((o.quoted as { courier?: CourierChoice } | null)?.courier ?? null) as CourierChoice | null

/* ---------- Studio: the courier side of an order ---------- */

type SettingsRow = NonNullable<Awaited<ReturnType<typeof courierSettingsFor>>>

/**
 * Where the courier collects when the brand ships from Yard's city pickup point (null for the
 * brand's own address): Studio shows it and asks before booking, and sends `version` back.
 */
export function pickupFromOf(settings: SettingsRow | null): StudioCourierDto["pickupFrom"] {
  if (!settings || settings.source !== "city_default") return null
  return { city: settings.city, address: settings.formattedAddress ?? [settings.address, settings.city].filter(Boolean).join(", "), version: cityPickupVersion(settings) }
}

/**
 * The Courier panel's view of an order. `settings`: the brand's pickup address as it is now, when
 * the caller read it (undefined: not read, so no pickup check); `shippedByHand`: the brand recorded
 * a shipment itself (a cancelled courier pickup then doesn't book again).
 */
export function toStudioCourier(order: Pick<OrderRow, "id" | "status" | "paid" | "quoted">, shipment: ShipmentRow | null, settings?: SettingsRow | null, ctx: { shippedByHand?: boolean } = {}): StudioCourierDto {
  const choice = choiceOf(order)
  const booked = !!shipment && (DONE.includes(shipment.status) || shipment.status === "funding")
  const provider = getCourier()
  const orderRefusal = booked ? null : bookRefusal(order, order.quoted as { courier?: unknown } | null, shipment, ctx.shippedByHand)
  // Nothing about the order stops it: the rider still needs the brand's own verified address.
  const pickup = !booked && !orderRefusal && choice && provider && settings !== undefined ? bookingPickupRefusal(settings, provider) : null
  return {
    pickupFrom: choice && !booked ? pickupFromOf(settings ?? null) : null,
    courierOrder: !!choice,
    // What the shopper paid for delivery: the courier's price plus Yard's handling charge, as one price.
    choice: choice ? { name: choice.name, amountMinor: courierShopperPrice(choice), currency: choice.currency, eta: choice.eta } : null,
    refusal: booked ? null : (orderRefusal ?? (provider ? (pickup?.message ?? null) : "Courier booking isn't connected on Yard right now. Add tracking by hand.")),
    refusalAction: pickup ? { ...PICKUP_ACTION } : null,
    notice: shipment?.status === "funding" ? FUNDING_MESSAGE : null,
    shipment: shipment
      ? {
          id: shipment.id,
          status: shipment.status,
          courierName: shipment.courierName,
          trackingCode: shipment.trackingCode,
          trackingUrl: shipment.trackingUrl,
          labelUrl: shipment.labelUrl,
          printUrl: `/api/studio/orders/${encodeURIComponent(order.id)}/courier/label`,
          collectedMinor: shipment.collectedMinor,
          costMinor: shipment.costMinor,
          priceDiffMinor: shipment.priceDiffMinor,
          requoted: shipment.requoted,
          currency: shipment.currency,
          error: shipment.error,
          bookedAt: shipment.bookedAt?.toISOString() ?? null,
        }
      : null,
  }
}

async function brandOrder(brandId: string, orderRefId: string) {
  const d = await db()
  const [order] = await d
    .select()
    .from(orderRefs)
    .where(and(eq(orderRefs.id, orderRefId), eq(orderRefs.brandId, brandId)))
    .limit(1)
  if (!order) throw notFound()
  const [shipment] = await d.select().from(courierShipments).where(eq(courierShipments.orderRefId, order.id)).limit(1)
  return { order, shipment: shipment ?? null }
}

export async function studioCourier(actor: BrandActor, orderRefId: string): Promise<StudioCourierDto> {
  const { order, shipment } = await brandOrder(actor.brandId, orderRefId)
  return toStudioCourier(order, shipment, await courierSettingsFor(actor.brandId), { shippedByHand: await shippedByHand(await db(), order.id) })
}

const HAND_SHIPPED = ["shipped", "in_transit", "out_for_delivery", "delivered"]

/** Whether the brand recorded a shipment on this order itself ("Add tracking"): it went another way, so no courier is booked again. */
async function shippedByHand(ex: Executor, orderRefId: string): Promise<boolean> {
  const [row] = await ex
    .select({ id: shipmentEvents.id })
    .from(shipmentEvents)
    .where(and(eq(shipmentEvents.orderRefId, orderRefId), eq(shipmentEvents.source, "merchant"), inArray(shipmentEvents.status, HAND_SHIPPED)))
    .limit(1)
  return !!row
}

/**
 * Whether a courier-priced order's parcel went with the brand itself and not with a courier Yard
 * paid: the brand recorded the shipment (shippedByHand), and no Yard pickup was ever booked or is
 * under way (no courier shipment, or only one that failed or was cancelled before it was booked).
 * At completion its courier money goes to the brand (ledger postOrderCompleted).
 */
export async function courierShippedByHand(ex: Executor, orderRefId: string): Promise<boolean> {
  if (!(await shippedByHand(ex, orderRefId))) return false
  const [s] = await ex.select({ status: courierShipments.status, bookedAt: courierShipments.bookedAt }).from(courierShipments).where(eq(courierShipments.orderRefId, orderRefId)).limit(1)
  return !s || (!s.bookedAt && (s.status === "failed" || s.status === "cancelled"))
}

/** The pickup refusal as the API answers it: 422 with `fields.pickupAddress` ("missing" or "unverified"). */
function pickupRefused(r: NonNullable<ReturnType<typeof bookingPickupRefusal>>) {
  return new HttpError(422, "rule", r.message, { pickupAddress: r.kind })
}

/**
 * Before anything is claimed or paid, against fresh settings: the rider needs the brand's own
 * verified pickup address (never a stand-in: that only priced the order), and booking from Yard's
 * city pickup point needs the brand to have seen that point's address (Studio's "Book pickup from
 * the Lagos point" sends its version back): a rider is never booked to an address the brand isn't
 * expecting.
 */
async function assertPickupConfirmed(brandId: string, confirm: string | undefined, provider: CourierProvider) {
  invalidateCourierSettings(brandId)
  const settings = await courierSettingsFor(brandId)
  const missing = bookingPickupRefusal(settings, provider)
  if (missing) throw pickupRefused(missing)
  if (cityPickupConfirmed(settings, confirm)) return settings
  const from = pickupFromOf(settings)!
  throw new HttpError(
    409,
    "conflict",
    `The courier collects this parcel from Yard's ${from.city} pickup point (${from.address}), not from you. Confirm you'll take the parcel there, or set your exact pickup spot in Studio › Shipping first.`,
    { pickupPoint: "unconfirmed" },
  )
}

/* ---------- Book pickup ---------- */

/** Claims the order's one booking (in its own transaction). Returns the row to book, or the finished one. */
async function claim(actor: BrandActor, orderRefId: string, provider: CourierProvider): Promise<{ row: ShipmentRow; order: OrderRow; done: boolean }> {
  return withTx(async (tx) => {
    const locked = await lockOrder(tx, orderRefId)
    if (!locked || locked.order.brandId !== actor.brandId) throw notFound()
    const { order } = locked
    const [existing] = await tx.select().from(courierShipments).where(eq(courierShipments.orderRefId, order.id)).for("update").limit(1)
    if (existing && DONE.includes(existing.status)) return { row: existing, order, done: true }
    // Yard is paying the courier money into its wallet for this pickup: it books itself shortly.
    if (existing?.status === "funding") return { row: existing, order, done: true }
    if (existing?.status === "booking") {
      if (Date.now() - existing.updatedAt.getTime() < STALE_BOOKING_MS) throw conflict("This pickup is being booked right now. It shows here in a moment.")
      // The process stopped mid-call: the courier may have it. Never book blind a second time.
      await tx.update(courierShipments).set({ status: "needs_review", error: "The booking didn't finish. Yard is checking with the courier before booking again.", updatedAt: new Date() }).where(eq(courierShipments.id, existing.id))
      throw conflict("The last booking didn't finish, so Yard is checking with the courier before booking again. Yard's team has been told.")
    }
    if (existing?.status === "needs_review") throw conflict("Yard is checking this booking with the courier before trying again. Yard's team has been told; add tracking by hand if you ship it another way.")
    const refusal = bookRefusal(order, order.quoted as { courier?: unknown } | null, existing ?? null, existing?.bookedAt ? await shippedByHand(tx, order.id) : false)
    if (refusal) throw rule(refusal)
    const choice = choiceOf(order)!
    const now = new Date()
    if (existing) {
      // Booking again after the courier cancelled: the cancelled booking's provider order, tracking
      // and label no longer apply (a repeat of its "cancelled" webhook then matches nothing), nor
      // where that courier last placed the parcel. Its cost stays in the ledger and the audit log.
      const fresh = existing.bookedAt ? { providerOrderId: null, trackingCode: null, trackingUrl: null, labelUrl: null, providerStatus: null, parcelLocation: null, parcelLat: null, parcelLng: null, parcelPrecise: false, parcelSeenAt: null } : {}
      const [row] = await tx
        .update(courierShipments)
        .set({ status: "booking", error: null, attempts: existing.attempts + 1, bookedBy: actor.userId, updatedAt: now, ...fresh })
        .where(and(eq(courierShipments.id, existing.id), inArray(courierShipments.status, ["failed", "cancelled"])))
        .returning()
      if (!row) throw conflict("This pickup is being booked right now. It shows here in a moment.")
      return { row, order, done: false }
    }
    const [row] = await tx
      .insert(courierShipments)
      .values({ id: newId("cs"), orderRefId: order.id, brandId: order.brandId, provider: provider.id, status: "booking", courierId: choice.courierId, serviceCode: choice.serviceCode, courierName: choice.name, currency: choice.currency, collectedMinor: choice.amountMinor, attempts: 1, bookedBy: actor.userId, createdAt: now, updatedAt: now })
      .onConflictDoNothing()
      .returning()
    if (!row) throw conflict("This pickup is being booked right now. It shows here in a moment.")
    return { row, order, done: false }
  })
}

/** The shopper's address for a re-quote, from the order (as checkout stored it) and the account email. */
async function receiverFor(order: OrderRow): Promise<ShopperAddress | null> {
  const d = await db()
  const [st] = await d.select({ shipTo: orderStates.shipTo }).from(orderStates).where(eq(orderStates.orderRefId, order.id)).limit(1)
  const [u] = await d.select({ email: users.email }).from(users).where(eq(users.id, order.customerId)).limit(1)
  const t = st?.shipTo as (Record<string, string | undefined> & { country: string }) | null
  if (!t || !t.phone || !t.line1 || !t.city || !t.name || !u?.email) return null
  return { name: t.name, email: u.email, phone: t.phone, line1: [t.line1, t.line2].filter(Boolean).join(", "), city: t.city, region: t.region, postcode: t.postalCode ?? t.postcode, country: t.country }
}

/**
 * Why booking re-quoted (courier_shipments.requoted, the audit's `requoteReason`): a RequoteReason, or
 * `refused` (the courier refused the stored token), `token` (no usable stored token: past its pickup
 * date or the provider's 7 days), `courier_gone` (the stored quote no longer lists the shopper's courier).
 */
type BookingRequote = RequoteReason | "refused" | "token" | "courier_gone"

/**
 * The rate to book: the stored quote's token while it's usable and was quoted from the address the
 * rider will go to; otherwise a fresh quote from the brand's own verified pickup address (or the city
 * point it confirmed), booking the shopper's courier when it's still offered, else Yard's pick
 * (rateForBooking: door to door, not excluded). `reason` says why it re-quoted (null: it didn't).
 */
async function rateToBook(provider: CourierProvider, order: OrderRow, choice: CourierChoice, opts: { requote?: boolean } = {}): Promise<{ requestToken: string; rate: CourierRate; requoted: boolean; reason: BookingRequote | null }> {
  const s = await loadBrandShipping(order.brandId, { fresh: true })
  if (!s) throw rule("This brand's shipping isn't set up.")
  const now = Date.now()
  invalidateCourierSettings(order.brandId)
  const fresh = await courierSettingsFor(order.brandId)
  // Checked before anything is claimed too (bookPickup); this covers a pickup that books itself
  // after a wallet top-up, when the address may have changed meanwhile.
  const missing = bookingPickupRefusal(fresh, provider)
  if (missing) throw pickupRefused(missing)
  const settings = fresh! // verified for this provider: bookingPickupRefusal checked it
  let reason: BookingRequote | null = opts.requote ? "refused" : requoteReason(choice, settings)
  if (!reason) {
    const stored = await storedQuote(choice.quoteId)
    if (!stored || stored.provider !== provider.id || !tokenUsable(stored, now, s.profile.timeZone)) reason = "token"
    else reason = requoteReason(choice, settings, stored.createdAt)
    if (stored && !reason) {
      const r = (stored.options as CourierRate[]).find((x) => x.courierId === choice.courierId && x.serviceCode === choice.serviceCode)
      if (r) return { requestToken: stored.requestToken, rate: r, requoted: false, reason: null }
      reason = "courier_gone"
    }
  }
  const found = await receiverFor(order)
  // The point the checkout quote placed the shopper at (their device location or the courier's
  // geocode): a re-quote validates the same spot, not just the words.
  const to = found && choice.receiver ? { ...found, lat: choice.receiver.lat, lng: choice.receiver.lng } : found
  if (!to) throw rule("This order's delivery address is incomplete, so the courier can't be booked. Add tracking by hand.")
  const items = ((order.items ?? []) as { productId: string; qty: number; unitMinor: number }[]).map((i) => ({ productId: i.productId, qty: i.qty, unitMinor: i.unitMinor, currency: order.currency }))
  // Sender: the brand's saved address code (its own, or the city point it confirmed), never a stand-in.
  const q = await quoteFor(provider, settings, s, items, to, now, { reuse: false })
  const rate = rateForBooking(q.options as CourierRate[], choice, courierConfig().exclude)
  if (!rate) throw new CourierError("No door-to-door courier can collect this parcel right now", "refused")
  return { requestToken: q.requestToken, rate, requoted: true, reason }
}

/** Who a booking is made for: the brand member who pressed "Book pickup", or Yard itself after a wallet top-up. */
type BookingBy = { kind: "brand" | "system"; id: string | null; name: string | null; role: string | null }

export async function bookPickup(actor: BrandActor, orderRefId: string, ipHash: string | null, body: BookPickupBody = {}): Promise<StudioCourierDto> {
  const provider = getCourier()
  if (!provider) throw notConfigured("Courier booking isn't connected on Yard right now. Add tracking by hand.")
  const settings = await assertPickupConfirmed(actor.brandId, body.cityPoint, provider)
  const claimed = await claim(actor, orderRefId, provider)
  if (claimed.done) return toStudioCourier(claimed.order, claimed.row, settings)
  const { order } = claimed
  const choice = choiceOf(order)!
  const by: BookingBy = { kind: "brand", id: actor.userId, name: actor.name, role: actor.role }

  // Automatic courier wallet top-up (courier-topup.ts): with it on and the wallet short, the
  // shipment waits in `funding` while Yard sends this order's courier money, then books itself.
  let funding: Awaited<ReturnType<typeof fundBeforeBooking>>
  try {
    funding = await fundBeforeBooking({ row: claimed.row, order, choice, userId: actor.userId, brandName: actor.brand.name })
  } catch (e) {
    // Never leave the claim in "booking": the brand can press again (fundBeforeBooking already
    // wrote its own message when it refused).
    const message = e instanceof Error && e.name === "HttpError" ? e.message : "The courier payment couldn't be arranged. Try again in a few minutes, or add tracking by hand."
    await withTx(async (tx) => {
      await tx.update(courierShipments).set({ status: "failed", error: message.slice(0, 300), updatedAt: new Date() }).where(and(eq(courierShipments.id, claimed.row.id), eq(courierShipments.status, "booking")))
    })
    if (e instanceof Error && e.name === "HttpError") throw e
    log.error(`[yard] couriers: funding the wallet for ${claimed.row.id} failed`, e)
    throw rule(message)
  }
  if (funding.action === "funding") return toStudioCourier(order, funding.row)

  const row = await performBooking(provider, claimed.row, order, choice, { by, brandName: actor.brand.name, ipHash })
  return toStudioCourier({ ...order, status: "shipped" }, row)
}

/**
 * Books a claimed shipment (status `booking`) with the courier and writes the outcome: the stored
 * rate's token while it's usable (else a re-quote), the shipment booked, the ledger (courier wallet
 * → shipping spent), the order shipped and the shopper told. A failure marks the shipment failed
 * (or needs_review when the courier may have it) and throws the brand-facing message.
 */
async function performBooking(provider: CourierProvider, claimedRow: ShipmentRow, order: OrderRow, choice: CourierChoice, opts: { by: BookingBy; brandName: string; ipHash: string | null }): Promise<ShipmentRow> {
  let picked: Awaited<ReturnType<typeof rateToBook>> | null = null
  let booking: Awaited<ReturnType<CourierProvider["book"]>>
  try {
    picked = await rateToBook(provider, order, choice)
    try {
      booking = await provider.book({ requestToken: picked.requestToken, courierId: picked.rate.courierId, serviceCode: picked.rate.serviceCode })
    } catch (e) {
      // The provider refused a stored token Yard still thought valid (expired early, or its rate
      // changed): re-quote once and book that. A refusal never booked anything, so this is safe.
      if (!(e instanceof CourierError && e.kind === "refused") || picked.requoted) throw e
      log.warn(`[yard] couriers: ${provider.label} refused the stored rate for ${order.id} (${e.message}); re-quoting`)
      picked = await rateToBook(provider, order, choice, { requote: true })
      booking = await provider.book({ requestToken: picked.requestToken, courierId: picked.rate.courierId, serviceCode: picked.rate.serviceCode })
    }
  } catch (e) {
    // Only a booking call that may have reached the courier is ambiguous; a failed quote booked nothing.
    const ambiguous = e instanceof CourierError && e.ambiguous && picked !== null
    const status = ambiguous ? "needs_review" : "failed"
    const message = e instanceof CourierError || (e instanceof Error && e.name === "HttpError") ? e.message : "The courier couldn't be booked."
    await withTx(async (tx) => {
      await tx.update(courierShipments).set({ status, error: message.slice(0, 300), updatedAt: new Date() }).where(eq(courierShipments.id, claimedRow.id))
    })
    await noteCourierFailure(provider.id, "book_failed", e, { orderRefId: order.id, shipmentId: claimedRow.id })
    if (ambiguous) await notifyAdmins("shipping.view", { key: `courier-review:${claimedRow.id}`, template: "delivery.admin_issue", vars: { kind: "courier booking unconfirmed", reference: order.reference, brand: opts.brandName }, href: `/admin/delivery?order=${order.id}` })
    if (e instanceof Error && e.name === "HttpError") throw e
    throw rule(ambiguous ? "The courier didn't confirm the booking. Yard is checking with them before trying again; you'll see it here." : `The courier couldn't be booked: ${message.replace(/\.$/, "")}. Try again in a few minutes, or add tracking by hand.`)
  }

  const cfg = courierConfig()
  const cost = booking.costMinor !== null && (booking.currency ?? picked.rate.currency) === choice.currency ? booking.costMinor : picked.rate.amountMinor
  // Who pays doesn't change with a re-quote: the shopper paid choice.amountMinor (+ handling) at
  // checkout and nothing is charged or refunded now. Dearer: Yard absorbs the gap (Admin alerted over
  // the cap). Cheaper: the difference stays with Yard (priceDiffMinor < 0), no refund.
  const absorb = absorbDecision(choice.amountMinor, cost, cfg.absorbCapMinor)
  // Booked once before (the courier cancelled that pickup): this booking is another pickup Yard pays
  // for, posted under its own attempt (postCourierBooked), next to the first booking's cost.
  const rebook = !!claimedRow.bookedAt
  const previousCostMinor = rebook ? claimedRow.costMinor : null
  const courierName = booking.courierName ?? picked.rate.courierName
  const by = opts.by
  const actorOf: OrderActor = by.kind === "brand" ? { kind: "brand", id: by.id, name: by.name, role: by.role } : { kind: "system", id: null, name: "Yard" }

  return withTx(async (tx) => {
    const now = new Date()
    const [updated] = await tx
      .update(courierShipments)
      .set({
        status: booking.status === "delivered" ? "delivered" : booking.status === "in_transit" || booking.status === "picked_up" ? "in_transit" : "booked",
        providerOrderId: booking.providerOrderId,
        courierId: picked.rate.courierId,
        serviceCode: picked.rate.serviceCode,
        courierName,
        trackingCode: booking.trackingCode,
        trackingUrl: booking.trackingUrl,
        labelUrl: booking.labelUrl,
        costMinor: cost,
        priceDiffMinor: absorb.diffMinor,
        requoted: picked.requoted,
        overCap: absorb.overCap,
        providerStatus: booking.providerStatus,
        error: null,
        bookedAt: now,
        lastEventAt: now,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(courierShipments.id, claimedRow.id))
      .returning()
    await postCourierBooked(tx, { shipmentId: updated.id, orderId: order.id, brandId: order.brandId, currency: choice.currency, costMinor: cost, ...(rebook ? { rebookAttempt: claimedRow.attempts } : {}), actor: { kind: by.kind, id: by.id } })
    await moveOrder(tx, order.id, "shipped", { carrier: courierName, tracking: booking.trackingCode, brandName: opts.brandName, actor: actorOf })
    if (absorb.overCap) {
      // One event per booking: a booking again after a cancellation that's over the cap is its own row.
      const attemptKey = rebook ? `${updated.id}:${claimedRow.attempts}` : updated.id
      await tx.insert(courierEvents).values({ id: newId("cev"), provider: provider.id, kind: "price_over_cap", eventKey: `price_over_cap:${attemptKey}`, orderRefId: order.id, shipmentId: updated.id, detail: `Re-quote cost ${money(cost, choice.currency)}; the shopper paid ${money(choice.amountMinor, choice.currency)} (Yard absorbs ${money(absorb.diffMinor, choice.currency)}, over the ${money(cfg.absorbCapMinor, choice.currency)} cap).` }).onConflictDoNothing()
      await notifyAdmins("shipping.view", { key: `courier-over-cap:${attemptKey}`, template: "delivery.admin_issue", vars: { kind: `courier price up ${money(absorb.diffMinor, choice.currency)}`, reference: order.reference, brand: opts.brandName }, href: `/admin/delivery?order=${order.id}` })
    }
    await writeAudit({
      actor: by.kind === "brand" ? { kind: "brand", id: by.id, name: by.name, role: by.role } : { kind: "system", id: null, name: "Yard" },
      action: "order.courier_booked",
      target: `Order ${order.reference}`,
      subjectType: "order_ref",
      subjectId: order.id,
      brandId: order.brandId,
      ipHash: opts.ipHash,
      meta: { provider: provider.id, courier: courierName, costMinor: cost, collectedMinor: choice.amountMinor, priceDiffMinor: absorb.diffMinor, requoted: picked.requoted, ...(picked.reason ? { requoteReason: picked.reason } : {}), overCap: absorb.overCap, ...(rebook ? { rebook: true, attempt: claimedRow.attempts, previousCostMinor } : {}), ...(by.kind === "system" ? { after: "courier_wallet_topup" } : {}) },
    })
    return updated
  })
}

/**
 * Books a pickup whose courier money Yard has paid into the wallet (courier-topup.ts calls it once
 * the wallet covers it). Only a shipment still `funding` is taken (claimed as `booking` in its own
 * transaction, so the scheduler and a webhook never book it twice). The brand is told either way.
 */
export async function bookFundedShipment(shipmentId: string): Promise<{ booked: boolean; error?: string }> {
  const provider = getCourier()
  if (!provider) return { booked: false, error: "no courier provider" }
  const claimed = await withTx(async (tx) => {
    const [s] = await tx.select().from(courierShipments).where(eq(courierShipments.id, shipmentId)).for("update").limit(1)
    if (!s || s.status !== "funding") return null
    const locked = await lockOrder(tx, s.orderRefId)
    if (!locked) return null
    const brand = await tx.query.brands.findFirst({ where: (b, { eq }) => eq(b.id, s.brandId), columns: { name: true } })
    const refusal = bookRefusal(locked.order, locked.order.quoted as { courier?: unknown } | null, s, s.bookedAt ? await shippedByHand(tx, s.orderRefId) : false)
    if (refusal) {
      await tx.update(courierShipments).set({ status: "failed", error: refusal.slice(0, 300), updatedAt: new Date() }).where(eq(courierShipments.id, s.id))
      return { refused: refusal, order: locked.order, brandName: brand?.name ?? "The brand" }
    }
    const [row] = await tx.update(courierShipments).set({ status: "booking", error: null, attempts: s.attempts + 1, updatedAt: new Date() }).where(eq(courierShipments.id, s.id)).returning()
    return { row, order: locked.order, brandName: brand?.name ?? "The brand" }
  })
  if (!claimed) return { booked: false, error: "not waiting for funding" }
  if ("refused" in claimed) return { booked: false, error: claimed.refused }
  const choice = choiceOf(claimed.order)
  if (!choice) return { booked: false, error: "no courier choice" }
  try {
    const row = await performBooking(provider, claimed.row, claimed.order, choice, { by: { kind: "system", id: null, name: "Yard", role: null }, brandName: claimed.brandName, ipHash: null })
    await notify({ kind: "brand", id: claimed.order.brandId }, { key: `courier:${row.id}:booked`, template: "delivery.courier_for_brand", vars: { reference: claimed.order.reference, step: "pickup booked", courier: row.courierName ?? undefined, tracking: row.trackingCode ?? undefined }, href: `/studio/orders/${claimed.order.id}` })
    return { booked: true }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    await notify({ kind: "brand", id: claimed.order.brandId }, { key: `courier:${claimed.row.id}:not_booked:${claimed.row.attempts}`, template: "delivery.courier_not_booked", vars: { reference: claimed.order.reference }, href: `/studio/orders/${claimed.order.id}` })
    return { booked: false, error: message }
  }
}

/**
 * Records a courier step on the order (inside the caller's transaction): the shipment event, the
 * merchant status, the order's stored fulfilment, its timeline, and the shopper's email.
 */
async function moveOrder(tx: Tx, orderRefId: string, step: "shipped" | "in_transit" | "delivered" | "exception", info: { carrier: string | null; tracking: string | null; brandName: string; actor: OrderActor; occurredAt?: Date | null; location?: string | null }) {
  const r = await recordCarrierShipment(orderRefId, { status: step, carrier: info.carrier, trackingNumber: info.tracking, occurredAt: info.occurredAt, locationText: info.location, brandName: info.brandName })
  if (!r.recorded) return false
  const locked = await lockOrder(tx, orderRefId)
  if (!locked) return true
  const before = locked.state.fulfilmentStatus
  const { state } = await syncFulfilment(tx, locked.order, locked.state)
  if (state.fulfilmentStatus !== before) await addEvent(tx, orderRefId, `fulfilment.${state.fulfilmentStatus}`, info.actor, { source: "courier" })
  const vars = { reference: locked.order.reference, brand: info.brandName, url: orderUrl(orderRefId), ...(info.carrier ? { carrier: info.carrier, courier: info.carrier } : {}), ...(info.tracking ? { tracking: info.tracking } : {}) }
  if (r.firstShip) await emailCustomer(tx, locked.order.customerId, "shipped", { ...vars, ...(r.range && r.range !== "soon" ? { range: r.range } : {}) }, `order-shipped:${orderRefId}`)
  if (step === "delivered") await emailCustomer(tx, locked.order.customerId, "delivered", vars, `order-delivered:${orderRefId}`)
  await announce(locked.order, step === "delivered" ? "delivered" : "shipped")
  return true
}

/* ---------- Courier updates (webhook and tracking) ---------- */

/**
 * A courier status for a booked shipment. Unknown shipments are logged (Admin › Delivery) and
 * otherwise ignored. Idempotent: a repeat of the same status changes nothing.
 */
export async function applyCourierUpdate(providerId: string, u: CourierTracking, source: "webhook" | "poll"): Promise<{ matched: boolean; changed: boolean }> {
  const d = await db()
  const [found] = await d
    .select()
    .from(courierShipments)
    .where(and(eq(courierShipments.provider, providerId), eq(courierShipments.providerOrderId, u.providerOrderId)))
    .limit(1)
  if (!found) {
    await d.insert(courierEvents).values({ id: newId("cev"), provider: providerId, kind: "unmatched", eventKey: `unmatched:${providerId}:${u.providerOrderId}:${u.status}`, status: u.status, detail: `No Yard shipment for ${providerId} order ${u.providerOrderId.slice(0, 60)}.` }).onConflictDoNothing()
    return { matched: false, changed: false }
  }
  return withTx(async (tx) => {
    const [s] = await tx.select().from(courierShipments).where(eq(courierShipments.id, found.id)).for("update").limit(1)
    const order = await tx.query.orderRefs.findFirst({ where: (o, { eq }) => eq(o.id, s.orderRefId) })
    if (!order) return { matched: true, changed: false }
    const brand = await tx.query.brands.findFirst({ where: (b, { eq }) => eq(b.id, order.brandId), columns: { name: true } })
    const brandName = brand?.name ?? "The brand"
    const events = await tx.select({ status: shipmentEvents.status }).from(shipmentEvents).where(eq(shipmentEvents.orderRefId, order.id)).orderBy(asc(shipmentEvents.occurredAt))
    const step = eventForCourierStatus(u.status, events.map((e) => e.status))
    const next = shipmentStateFor(s.status, u.status)
    const now = new Date()
    const patch: Partial<ShipmentRow> = { lastSyncedAt: now, updatedAt: now }
    if (u.providerStatus && u.providerStatus !== s.providerStatus) patch.providerStatus = u.providerStatus
    if (u.trackingCode && !s.trackingCode) patch.trackingCode = u.trackingCode
    if (u.trackingUrl && !s.trackingUrl) patch.trackingUrl = u.trackingUrl
    if (u.labelUrl && u.labelUrl !== s.labelUrl) patch.labelUrl = u.labelUrl
    // Where the courier last placed the parcel (the order page's distance): its own coordinates
    // when it gives them, else the city its words name (approximate). Words that place nowhere
    // Yard knows leave the last known point as it was.
    if (u.location && u.location !== s.parcelLocation) {
      const exact = exactPoint(u.locationLat, u.locationLng)
      const named = exact ?? locationPoint(u.location, order.shipToCountry)
      patch.parcelLocation = u.location.slice(0, 120)
      if (named) Object.assign(patch, { parcelLat: named.lat, parcelLng: named.lng, parcelPrecise: named.precise, parcelSeenAt: u.occurredAt ? new Date(u.occurredAt) : now })
    }
    const changed = next !== s.status || !!step || "trackingCode" in patch || "labelUrl" in patch || "parcelLat" in patch
    if (next !== s.status) patch.status = next
    if (changed) patch.lastEventAt = now
    await tx.update(courierShipments).set(patch).where(eq(courierShipments.id, s.id))
    if (step) {
      await moveOrder(tx, order.id, step, { carrier: s.courierName, tracking: patch.trackingCode ?? s.trackingCode, brandName, actor: { kind: "provider", id: null, name: s.courierName }, occurredAt: u.occurredAt ? new Date(u.occurredAt) : null, location: u.location })
      // A pickup cancelled before collection can be booked again from the order (bookRefusal); one
      // cancelled after the courier collected the parcel is checked by Yard first (needs_review).
      const words = step === "delivered" ? "delivered" : step === "exception" ? (next === "needs_review" ? "cancelled by the courier after collecting the parcel; Yard is checking with them, don't book another pickup" : "pickup cancelled by the courier, book it again") : "picked up"
      await notify({ kind: "brand", id: order.brandId }, { key: `courier:${s.id}:${step}`, template: "delivery.courier_for_brand", vars: { reference: order.reference, step: words, courier: s.courierName ?? undefined, tracking: patch.trackingCode ?? s.trackingCode ?? undefined }, href: `/studio/orders/${order.id}` })
    }
    if (next === "cancelled" && s.status !== "cancelled") {
      await notifyAdmins("shipping.view", { key: `courier-cancelled:${s.id}:${s.attempts}`, template: "delivery.admin_issue", vars: { kind: "courier cancelled the pickup", reference: order.reference, brand: brandName }, href: `/admin/delivery?order=${order.id}` })
    }
    if (next === "needs_review" && s.status !== "needs_review") {
      await notifyAdmins("shipping.view", { key: `courier-review:${s.id}:${s.attempts}`, template: "delivery.admin_issue", vars: { kind: "courier cancelled after collecting the parcel", reference: order.reference, brand: brandName }, href: `/admin/delivery?order=${order.id}` })
    }
    if (!step && changed) await announce(order, "courier")
    if (source === "poll" && changed) log.info(`[yard] couriers: ${s.id} is now ${next} (tracking poll)`)
    return { matched: true, changed }
  })
}

/** Hourly: asks the provider about booked shipments nobody has heard about for 6 hours (25 a run). */
export async function syncCourierShipments(now = Date.now()) {
  const provider = getCourier()
  if (!provider) return { checked: 0, changed: 0 }
  const d = await db()
  const due = await d
    .select({ id: courierShipments.id, providerOrderId: courierShipments.providerOrderId })
    .from(courierShipments)
    .where(and(eq(courierShipments.provider, provider.id), inArray(courierShipments.status, ["booked", "in_transit"]), or(isNull(courierShipments.lastSyncedAt), lt(courierShipments.lastSyncedAt, new Date(now - 6 * 3600_000)))))
    .orderBy(asc(courierShipments.lastSyncedAt))
    .limit(25)
  let changed = 0
  for (const s of due) {
    if (!s.providerOrderId) continue
    try {
      const t = await provider.track(s.providerOrderId)
      if ((await applyCourierUpdate(provider.id, t, "poll")).changed) changed++
    } catch (e) {
      await d.update(courierShipments).set({ lastSyncedAt: new Date() }).where(eq(courierShipments.id, s.id))
      await noteCourierFailure(provider.id, "track_failed", e, { shipmentId: s.id })
    }
  }
  return { checked: due.length, changed }
}
