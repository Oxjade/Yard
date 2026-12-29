import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { COURIER_PICKUP_PATH } from "../../lib/brand-emails"
import { BOOK_PICKUP_PUSH_LINE, bookingPickupRefusal, bookNudgeDue, newOrderPushBody, PICKUP_ACTION, pickupStateFor, rateForBooking, requoteReason } from "./courier-book-core"
import { bookRefusal } from "./courier-core"

/*
 * Booking a courier safely (docs/SHIPPING.md › Booking a pickup safely): the rules with no I/O
 * (courier-book-core.ts, bookRefusal), then the whole flow on a real throwaway database against the
 * LOCAL Shipbubble mock (scripts/checks/shipbubble-mock.mjs), in a child under the react-server
 * condition because booking is server-only: an order priced by Yard's own courier price booked by
 * re-quoting, a stand-in, changed settings, a city point, a courier no longer offered, no or an
 * unverified pickup address, booking again after the courier cancelled, and telling the brand to book.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.COURIER_BOOK_CHILD

if (!CHILD) {
  describe("booking again (bookRefusal)", () => {
    const quoted = { courier: { quoteId: "cq_1" } }
    const bookedAt = new Date("2026-12-01T10:00:00Z")
    const shipped = { status: "shipped", paid: true }
    it("a pickup the courier cancelled, or that failed after it was booked, books again", () => {
      for (const status of ["cancelled", "failed", "funding"]) assert.equal(bookRefusal(shipped, quoted, { status, bookedAt }), null, status)
    })
    it("never when the brand recorded the shipment itself, the pickup is live, or the order shipped another way", () => {
      assert.match(bookRefusal(shipped, quoted, { status: "cancelled", bookedAt }, true) ?? "", /already shipped/)
      for (const status of ["booked", "in_transit", "delivered", "needs_review"]) assert.match(bookRefusal(shipped, quoted, { status, bookedAt }) ?? "", /already shipped/, status)
      assert.match(bookRefusal(shipped, quoted, { status: "cancelled", bookedAt: null }) ?? "", /already shipped/, "never booked by Yard")
      assert.match(bookRefusal(shipped, quoted) ?? "", /already shipped/)
    })
    it("a booking that failed before anything shipped books again; a cancelled or refunded order never", () => {
      assert.equal(bookRefusal({ status: "paid", paid: true }, quoted, { status: "failed", bookedAt: null }), null)
      assert.match(bookRefusal({ status: "cancelled", paid: true }, quoted, { status: "cancelled", bookedAt }) ?? "", /was cancelled/)
      assert.match(bookRefusal({ status: "refunded", paid: true }, quoted, { status: "failed", bookedAt }) ?? "", /was refunded/)
    })
  })

  describe("where the rider is sent (pickupStateFor, bookingPickupRefusal)", () => {
    const provider = { id: "shipbubble", label: "Shipbubble" }
    const own = { source: "brand", provider: "shipbubble", providerAddressCode: "123", verifiedAt: new Date() }
    it("own verified address, Yard's city point, unverified, missing", () => {
      assert.equal(pickupStateFor(own, "shipbubble"), "own")
      assert.equal(pickupStateFor({ ...own, source: "link" }, "shipbubble"), "own")
      assert.equal(pickupStateFor({ ...own, source: "city_default" }, "shipbubble"), "city_point")
      assert.equal(pickupStateFor({ ...own, verifiedAt: null }, "shipbubble"), "unverified")
      assert.equal(pickupStateFor({ ...own, providerAddressCode: null }, "shipbubble"), "unverified")
      assert.equal(pickupStateFor(own, "other"), "unverified", "verified for another courier service")
      assert.equal(pickupStateFor(null, "shipbubble"), "missing")
    })
    it("refuses with what to do and where, and the Studio link goes to the pickup address form", () => {
      assert.equal(bookingPickupRefusal(own, provider), null)
      assert.equal(bookingPickupRefusal({ ...own, source: "city_default" }, provider), null, "the city point books once the brand confirms it")
      const missing = bookingPickupRefusal(null, provider)!
      assert.equal(missing.kind, "missing")
      assert.match(missing.message, /Add your pickup address before booking/)
      assert.match(missing.message, /Studio › Shipping › Courier pickup/)
      const unverified = bookingPickupRefusal({ ...own, verifiedAt: null }, provider)!
      assert.equal(unverified.kind, "unverified")
      assert.match(unverified.message, /Shipbubble hasn't verified your pickup address/)
      assert.equal(PICKUP_ACTION.href, COURIER_PICKUP_PATH)
      assert.equal(COURIER_PICKUP_PATH, "/studio/shipping#courier-pickup")
    })
  })

  describe("when booking re-quotes (requoteReason)", () => {
    const real = { quoteId: "cq_1" }
    const t0 = new Date("2026-12-10T10:00:00Z")
    const later = new Date("2026-12-10T11:00:00Z")
    it("Yard's own courier price, a stand-in sender and Yard's city point always re-quote", () => {
      assert.equal(requoteReason({ quoteId: "fallback" }, { source: "brand" }), "fallback")
      assert.equal(requoteReason({ quoteId: "fallback", standIn: { kind: "state", state: "Lagos" } }, { source: "city_default" }), "fallback", "the first reason wins")
      assert.equal(requoteReason({ ...real, standIn: { kind: "city_point", cityPointId: "ccp_1", state: "Lagos" } }, { source: "brand" }), "stand_in")
      assert.equal(requoteReason(real, { source: "city_default" }), "city_point")
    })
    it("pickup settings saved after the stored quote re-quote; before it, the token may be reused", () => {
      assert.equal(requoteReason(real, { source: "brand", updatedAt: later }, t0), "settings_changed")
      assert.equal(requoteReason(real, { source: "brand", updatedAt: t0 }, later), null)
      assert.equal(requoteReason(real, { source: "brand", updatedAt: later }), null, "the stored quote not read yet")
      assert.equal(requoteReason(real, null, t0), null)
    })
  })

  describe("what a re-quote books (rateForBooking)", () => {
    const rate = (courierId: string, amountMinor: number, transitDays: [number, number] | null, over: Record<string, unknown> = {}) => ({ courierId, courierName: courierId.toUpperCase(), serviceCode: courierId, amountMinor, currency: "NGN", transitDays, serviceType: "pickup", ...over })
    const rates = [rate("dhl", 1_128_750, [1, 2]), rate("kwik", 349_375, [1, 1]), rate("gigl", 311_750, [2, 4])]
    const choice = { courierId: "auto", serviceCode: "fallback", currency: "NGN", tier: "standard" as const }
    it("the shopper's own courier and service when the re-quote still offers it", () => {
      assert.equal(rateForBooking(rates, { ...choice, courierId: "dhl", serviceCode: "dhl" }, [])?.courierId, "dhl")
    })
    it("otherwise checkout's Standard: the cheapest door to door, never an excluded courier", () => {
      assert.equal(rateForBooking(rates, choice, [])?.courierId, "gigl")
      assert.equal(rateForBooking(rates, choice, ["gigl"])?.courierId, "kwik")
      assert.equal(rateForBooking(rates, { ...choice, courierId: "gigl", serviceCode: "gigl" }, ["GIG"])?.courierId, "gigl", "the shopper's own courier stays theirs")
      assert.equal(rateForBooking([rate("fez", 200_000, [1, 2], { courierName: "Fez (Self Pick-up)" }), ...rates], choice, [])?.courierId, "gigl", "never a self pick-up service")
      assert.equal(rateForBooking([rate("cheap", 100_000, [1, 2], { serviceType: "dropoff" }), ...rates], choice, [])?.courierId, "gigl", "never a drop-off service")
    })
    it("an Express order keeps the fastest when its courier is gone", () => {
      assert.equal(rateForBooking(rates, { ...choice, courierId: "gone", serviceCode: "gone", tier: "express" }, [])?.courierId, "kwik")
    })
    it("only rates in the order's currency; nothing usable is null", () => {
      assert.equal(rateForBooking([rate("gigl", 311_750, [2, 4], { currency: "GHS" })], choice, []), null)
      assert.equal(rateForBooking([], choice, []), null)
    })
  })

  describe("telling the brand to book", () => {
    it("the new-order push says to book a courier order's pickup", () => {
      assert.equal(newOrderPushBody("₦25,000, Boxy Tee", true), `₦25,000, Boxy Tee. ${BOOK_PICKUP_PUSH_LINE}`)
      assert.equal(newOrderPushBody("₦25,000, Boxy Tee", false), "₦25,000, Boxy Tee")
    })
    const base = { status: "paid", paid: true, courier: true, shipment: null, shipBy: "2026-12-10", today: "2026-12-10", hour: 12 }
    it("from the ship-by date, during the day, while no courier pickup is live", () => {
      assert.equal(bookNudgeDue(base), true)
      assert.equal(bookNudgeDue({ ...base, status: "processing", today: "2026-12-12" }), true)
      assert.equal(bookNudgeDue({ ...base, shipment: "failed" }), true)
      assert.equal(bookNudgeDue({ ...base, shipment: "cancelled" }), true)
      assert.equal(bookNudgeDue({ ...base, today: "2026-12-09" }), false, "before the ship-by date")
      assert.equal(bookNudgeDue({ ...base, hour: 7 }), false, "not before 8:00")
      assert.equal(bookNudgeDue({ ...base, hour: 21 }), false, "not from 21:00")
      assert.equal(bookNudgeDue({ ...base, hour: 8 }), true)
    })
    it("never for a booked, funding or reviewed pickup, a shipped or unpaid order, or one without a courier rate", () => {
      for (const shipment of ["booking", "funding", "booked", "in_transit", "needs_review"]) assert.equal(bookNudgeDue({ ...base, shipment }), false, shipment)
      assert.equal(bookNudgeDue({ ...base, status: "shipped" }), false)
      assert.equal(bookNudgeDue({ ...base, paid: false }), false)
      assert.equal(bookNudgeDue({ ...base, courier: false }), false)
      assert.equal(bookNudgeDue({ ...base, shipBy: null }), false)
    })
  })

  describe("the whole flow on a real database, against the local Shipbubble mock", () => {
    let r: FlowResult
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-book-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, COURIER_BOOK_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
          encoding: "utf8",
          timeout: 240_000,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("RESULT ")).pop()
        assert.ok(line, `child printed no result:\n${out.slice(-3000)}`)
        r = JSON.parse(line.slice(7)) as FlowResult
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it("an order priced by Yard's own courier price books by re-quoting from the brand's own address", () => {
      const f = r.fallback
      assert.equal(f.error, null)
      assert.equal(f.status, "booked")
      assert.equal(f.orderStatus, "shipped")
      assert.equal(f.requoted, true)
      assert.equal(f.reason, "fallback")
      assert.equal(f.courierId, "gigl", "checkout's Standard: the cheapest door to door")
      assert.equal(f.from, "brand", "the rider goes to the brand")
      // The shopper paid ₦3,500 (₦3,400 courier money + ₦100 handling); GIG cost ₦3,117.50.
      assert.equal(f.collectedMinor, 340_000)
      assert.equal(f.costMinor, 311_750)
      assert.equal(f.priceDiffMinor, 311_750 - 340_000, "cheaper: the difference stays with Yard")
      assert.equal(f.overCap, false)
      // Ledger: one courier posting of the cost, nothing refunded, nothing else moved.
      assert.deepEqual(f.ledger, { courierBooked: 1, bookedMinor: 311_750, refunds: 0 })
    })

    it("a courier on YARD_COURIER_EXCLUDE is never booked", () => {
      assert.equal(r.excluded.error, null)
      assert.equal(r.excluded.courierId, "kwik")
    })

    it("a price from a stand-in sender is re-quoted from the brand's own address, never the stand-in's", () => {
      assert.equal(r.standIn.error, null)
      assert.equal(r.standIn.reason, "stand_in")
      assert.equal(r.standIn.from, "brand")
      assert.equal(r.standIn.courierId, "gigl")
    })

    it("pickup settings saved after the quote re-quote; unchanged ones reuse the stored token", () => {
      assert.deepEqual(r.settingsChanged, { error: null, requoted: true, reason: "settings_changed" })
      assert.deepEqual(r.unchanged, { error: null, requoted: false, reason: null })
    })

    it("the shopper's courier no longer offered: Yard's Standard", () => {
      assert.deepEqual(r.courierGone, { error: null, requoted: true, reason: "courier_gone", courierId: "gigl" })
    })

    it("Yard's city point, once confirmed, is always priced afresh from the point", () => {
      assert.deepEqual(r.cityPoint, { error: null, requoted: true, reason: "city_point", from: "point" })
    })

    it("no pickup address, or an unverified one: refused with what to fix, nothing claimed or paid", () => {
      assert.equal(r.noAddress.status, 422)
      assert.equal(r.noAddress.field, "missing")
      assert.match(r.noAddress.message, /Add your pickup address before booking/)
      assert.equal(r.noAddress.shipments, 0)
      assert.deepEqual(r.noAddress.studio, { refusal: r.noAddress.message, action: { label: "Add pickup address", href: "/studio/shipping#courier-pickup" } })
      assert.equal(r.unverified.status, 422)
      assert.equal(r.unverified.field, "unverified")
      assert.equal(r.unverified.shipments, 0)
      assert.equal(r.booksCalled, r.booksBeforeRefusals, "the courier was never asked")
    })

    it("after the courier cancels, the brand books again on the same shipment; each pickup Yard paid for is in the ledger", () => {
      const c = r.rebook
      assert.equal(c.cancelled, "cancelled")
      assert.equal(c.orderAfterCancel, "shipped", "the order's status doesn't change")
      assert.equal(c.studioRefusal, null, "Studio offers Book pickup again")
      assert.equal(c.error, null)
      assert.equal(c.status, "booked")
      assert.equal(c.sameShipment, true)
      assert.equal(c.attempts, 2)
      assert.notEqual(c.newProviderOrder, c.firstProviderOrder)
      assert.equal(c.courierBooked, 2, "one courier_booked per booking")
      assert.equal(c.bookedMinor, c.firstCost + c.newCost, "the ledger holds both costs")
      assert.deepEqual(c.keys, [`courier:${c.shipmentId}`, `courier:${c.shipmentId}:2`])
      assert.equal(c.auditRebook, true)
      assert.equal(c.auditPreviousCost, c.firstCost, "the first booking's cost stays findable")
      assert.equal(c.claimClearedProviderOrder, true, "booking again drops the cancelled booking's provider order")
      assert.deepEqual(c.oldWebhookAgain, { matched: false, status: "booked" }, "a repeat of the old 'cancelled' webhook can't cancel the new pickup")
      assert.match(c.byHand ?? "", /already shipped/, "not once the brand recorded the shipment itself")
    })

    it("a courier that cancels after collecting the parcel: Yard checks with them, the brand can't book a second rider", () => {
      assert.deepEqual(r.collected, { status: "needs_review", refusal: 409, books: 0 })
    })

    it("a courier-priced order the brand shipped itself with no Yard pickup passes its courier money on at completion; one Yard booked a courier for doesn't", () => {
      assert.deepEqual(r.courierMoney, { neverBooked: true, notShipped: false, bookedThenCancelled: false })
    })

    it("a paid courier order: the new-order email to each member who fulfils orders says to book, and no second one", () => {
      assert.equal(r.paid.newlyPaid, 1)
      assert.deepEqual(r.paid.emails.sort(), ["boss.bk@example.test", "pack.bk@example.test"], "owner and fulfilment, not the viewer")
      assert.equal(r.paid.bookEmails, 0, "brand_courier_book is only the reminder now")
      assert.equal(r.paid.url, `/studio/orders/${r.paid.orderId}`)
      assert.equal(r.paid.pickup, "own")
      assert.equal(r.paid.again, 0, "paid again: nothing more")
      assert.match(r.paid.subject, /^New order YRD-BK-P-1: /)
      assert.match(r.paid.text, /tap Book pickup/)
    })

    it("no pickup booked by the ship-by date: one reminder (notification, push, email), in the daytime", () => {
      const n = r.nudge
      assert.equal(n.atNight, 0, "not at 23:00 in Lagos")
      assert.ok(n.checkLate >= 1, "checkLate sends it")
      assert.equal(n.notifications, 1)
      assert.equal(n.title, "Order YRD-BK-N-1: book the courier pickup")
      assert.equal(n.href, `/studio/orders/${n.orderId}`)
      assert.equal(n.emails, 2)
      assert.equal(n.again, 0, "once per order")
      assert.equal(n.notDue, 0, "not before the ship-by date")
      assert.equal(n.emailPickup, "missing", "the email says to add the pickup address first")
    })

    it("every ledger transaction balances", () => assert.equal(r.balanced, true))
  })
}

type Booked = { error: string | null; requoted: boolean; reason: string | null }
type FlowResult = {
  fallback: Booked & { status: string; orderStatus: string; courierId: string; from: string; collectedMinor: number; costMinor: number; priceDiffMinor: number; overCap: boolean; ledger: { courierBooked: number; bookedMinor: number; refunds: number } }
  excluded: { error: string | null; courierId: string }
  standIn: Booked & { from: string; courierId: string }
  settingsChanged: Booked
  unchanged: Booked
  courierGone: Booked & { courierId: string }
  cityPoint: Booked & { from: string }
  noAddress: { status: number; field: string | null; message: string; shipments: number; studio: { refusal: string | null; action: unknown } }
  unverified: { status: number; field: string | null; shipments: number }
  booksBeforeRefusals: number
  booksCalled: number
  rebook: { cancelled: string; orderAfterCancel: string; studioRefusal: string | null; error: string | null; status: string; sameShipment: boolean; attempts: number; firstProviderOrder: string; newProviderOrder: string; courierBooked: number; bookedMinor: number; firstCost: number; newCost: number; keys: string[]; shipmentId: string; auditRebook: boolean; auditPreviousCost: unknown; claimClearedProviderOrder: boolean; oldWebhookAgain: { matched: boolean; status: string }; byHand: string | null }
  collected: { status: string; refusal: number; books: number }
  courierMoney: { neverBooked: boolean; notShipped: boolean; bookedThenCancelled: boolean }
  paid: { orderId: string; newlyPaid: number; emails: string[]; bookEmails: number; url: string; pickup: string; again: number; subject: string; text: string }
  nudge: { orderId: string; atNight: number; checkLate: number; notifications: number; title: string; href: string | null; emails: number; again: number; notDue: number; emailPickup: string }
  balanced: boolean
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = http.createServer()
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port
      s.close(() => resolve(p))
    })
  })

/* ---------- The child: the real flow ---------- */

async function flow(): Promise<FlowResult> {
  const { startShipbubbleMock } = await import("../../../scripts/checks/shipbubble-mock.mjs")
  const ship = await startShipbubbleMock({ port: await freePort() })
  Object.assign(process.env, { YARD_SHIPPING_PROVIDER: "shipbubble", SHIPBUBBLE_API_KEY: "sb_sandbox_mock_0123456789abcdef", SHIPBUBBLE_API_BASE: ship.apiBase, YARD_ALLOW_HTTP: "1", YARD_COURIER_HANDLING_MINOR: "10000" })
  const { and, eq, sql } = await import("drizzle-orm")
  const { db, withTx } = await import("../db")
  const { brandMembers, brands } = await import("../db/schema/brands")
  const { users } = await import("../db/schema/people")
  const { auditLog } = await import("../db/schema")
  const { deliveryEstimates, orderGroups, orderRefs, shipmentEvents } = await import("../db/schema/orders")
  const { orderStates } = await import("../db/schema/orders-v3")
  const { shippingProfiles } = await import("../db/schema/shipping")
  const { courierCityPoints, courierSettings, courierShipments } = await import("../db/schema/courier")
  const { ledgerTransactions } = await import("../db/schema/ledger")
  const { notifications } = await import("../db/schema/platform")
  const { emailOutbox } = await import("../db/schema/engagement")
  const { HttpError } = await import("../http/errors")
  const { renderEmail } = await import("../email/templates")
  const { getCourier } = await import("./providers")
  const { quoteFor } = await import("./courier-quote")
  const { loadBrandShipping } = await import("./profile")
  const { applyCourierUpdate, bookPickup, courierShippedByHand, studioCourier } = await import("./courier-book")
  const { remindCourierBookings } = await import("./courier-book-remind")
  const { checkLate } = await import("./late")
  const { markCheckoutPaid } = await import("../orders/checkout")
  const { cityPickupVersion } = await import("../../lib/city-points")
  const { dateIn, addDays } = await import("../../lib/shipping/calendar")

  const d = await db()
  const provider = getCourier()!
  await d.insert(users).values([
    { id: "u_bk_ada", kind: "shopper", name: "Ada", email: "ada.bk@example.test" },
    { id: "u_bk_boss", kind: "brand_staff", name: "Tobi", email: "boss.bk@example.test" },
    { id: "u_bk_pack", kind: "brand_staff", name: "Kemi", email: "pack.bk@example.test" },
    { id: "u_bk_view", kind: "brand_staff", name: "Seyi", email: "view.bk@example.test" },
  ])
  const brand = (id: string, name: string) => ({ id, handle: id.replace(/_/g, "-"), name, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
  const ids = ["b_bk_own", "b_bk_city", "b_bk_none", "b_bk_unver"]
  await d.insert(brands).values([brand("b_bk_own", "Danfo Studio"), brand("b_bk_city", "Point Co"), brand("b_bk_none", "No Address Co"), brand("b_bk_unver", "Unverified Co")])
  await d.insert(shippingProfiles).values(ids.map((brandId) => ({ brandId, originCountry: "NG", originCity: "Lagos", timeZone: "Africa/Lagos", handlingMin: 1, handlingMax: 2, currency: "NGN" })))
  let m = 0
  for (const brandId of ids)
    await d.insert(brandMembers).values([
      { id: `bm_bk_${++m}`, brandId, userId: "u_bk_boss", role: "owner" },
      { id: `bm_bk_${++m}`, brandId, userId: "u_bk_pack", role: "fulfilment" },
      { id: `bm_bk_${++m}`, brandId, userId: "u_bk_view", role: "viewer" },
    ])

  // The brand's own verified address (Surulere), Yard's Yaba point, and the point as a brand's address.
  const own = await provider.validateAddress({ name: "Tobi", email: "boss.bk@example.test", phone: "+2348000000000", address: "12 Bode Thomas St, Surulere, Lagos", city: "Lagos", state: "Lagos", country: "NG" })
  const point = await provider.validateAddress({ name: "Yard Lagos", email: "ops@example.test", phone: "+2348000000001", address: "5 Point Road, Yaba, Lagos", city: "Lagos", state: "Lagos", country: "NG" })
  const contact = { contactName: "Tobi", phone: "+2348000000000", email: "boss.bk@example.test", city: "Lagos", state: "Lagos", country: "NG" }
  await d.insert(courierCityPoints).values({ id: "ccp_bk_lagos", citySlug: "lagos", city: "Lagos", address: "5 Point Road, Yaba", state: "Lagos", providerAddressCode: String(point.code), verifiedAt: new Date(), contactName: "Yard Ops", phone: "+2348000000001", email: "ops@example.test", country: "NG", provider: "shipbubble" })
  await d.insert(courierSettings).values([
    { brandId: "b_bk_own", ...contact, address: "12 Bode Thomas St, Surulere", source: "brand", provider: "shipbubble", providerAddressCode: own.code, verifiedAt: new Date() },
    { brandId: "b_bk_city", ...contact, address: "5 Point Road, Yaba", source: "city_default", cityPointId: "ccp_bk_lagos", provider: "shipbubble", providerAddressCode: point.code, verifiedAt: new Date() },
    { brandId: "b_bk_unver", ...contact, address: "7 Admiralty Way, Lekki", source: "brand", provider: null, providerAddressCode: null, verifiedAt: null },
  ])
  const settingsOf = async (brandId: string) => (await d.select().from(courierSettings).where(eq(courierSettings.brandId, brandId)))[0]
  const shippingOf = async (brandId: string) => (await loadBrandShipping(brandId, { fresh: true }))!

  // The shopper in Ikeja, with coordinates (no map lookup).
  const shopper = { name: "Ada Obi", email: "ada.bk@example.test", phone: "+2348011111111", line1: "3 Allen Avenue, Ikeja", city: "Ikeja", region: "Lagos", country: "NG" as const, lat: 6.6, lng: 3.35 }
  const items = (n: number) => [{ productId: `p_bk_${n}`, qty: 1, unitMinor: 2_500_000, currency: "NGN" }]

  type Choice = { provider: string; quoteId: string; courierId: string; serviceCode: string; name: string; amountMinor: number; handlingMinor: number; currency: string; eta: string | null; tier: "standard" | "express"; receiver: { lat: number; lng: number }; standIn?: unknown }
  /** A real courier quote for the brand, from its own code (or `senderCode`), as checkout stores it. */
  async function liveChoice(brandId: string, n: number, opts: { senderCode?: string; courierId?: string } = {}): Promise<Choice> {
    const q = await quoteFor(provider, (await settingsOf(brandId)) ?? {}, await shippingOf(brandId), items(n), shopper, Date.now(), { reuse: false, ...(opts.senderCode ? { senderCode: opts.senderCode } : {}) })
    const rate = (q.options as { courierId: string; serviceCode: string; courierName: string; amountMinor: number; deliveryEta: string | null }[]).find((x) => x.courierId === (opts.courierId ?? "gigl"))!
    return { provider: "shipbubble", quoteId: q.id, courierId: rate.courierId, serviceCode: rate.serviceCode, name: rate.courierName, amountMinor: rate.amountMinor, handlingMinor: 10_000, currency: "NGN", eta: rate.deliveryEta, tier: "standard", receiver: { lat: shopper.lat, lng: shopper.lng } }
  }
  /** Yard's own courier price (₦3,500 same state, the ₦100 handling included), as checkout stores it. */
  const fallbackChoice = (): Choice => ({ provider: "shipbubble", quoteId: "fallback", courierId: "auto", serviceCode: "fallback", name: "a Standard courier, booked at dispatch", amountMinor: 340_000, handlingMinor: 10_000, currency: "NGN", eta: "1 - 3 days", tier: "standard", receiver: { lat: shopper.lat, lng: shopper.lng } })

  let seq = 0
  async function order(brandId: string, choice: Choice, opts: { ref?: string; status?: string; paid?: boolean; checkoutId?: string; shipBy?: string } = {}) {
    const n = ++seq
    const id = `or_bk_${n}`
    const shippingMinor = choice.amountMinor + choice.handlingMinor
    const reference = opts.ref ?? `YRD-BK${n}-1`
    const paid = opts.paid ?? true
    await d.insert(orderGroups).values({ id: `og_bk_${n}`, customerId: "u_bk_ada", reference: reference.replace(/-1$/, "") })
    await d.insert(orderRefs).values({ id, groupId: `og_bk_${n}`, reference, brandId, customerId: "u_bk_ada", placedAt: new Date(), status: opts.status ?? "paid", paid, currency: "NGN", subtotalMinor: 2_500_000, shippingMinor, totalMinor: 2_500_000 + shippingMinor, items: [{ productId: `p_bk_${n}`, variantId: `v_bk_${n}`, name: "Boxy Tee", qty: 1, unitMinor: 2_500_000 }], shipToCountry: "NG", shipToCity: "Ikeja", service: "standard", quoted: { price: { amount: shippingMinor, currency: "NGN" }, providerId: "courier:shipbubble", label: choice.name, courier: choice }, source: "browser" })
    await d.insert(orderStates).values({ orderRefId: id, checkoutId: opts.checkoutId ?? null, brandId, customerId: "u_bk_ada", currency: "NGN", totalMinor: 2_500_000 + shippingMinor, paymentStatus: paid ? "paid" : "pending", shipTo: { name: "Ada Obi", phone: shopper.phone, line1: shopper.line1, city: shopper.city, region: shopper.region, country: "NG" } })
    if (opts.shipBy) await d.insert(deliveryEstimates).values({ id: `de_bk_${n}`, orderRefId: id, basis: "placed", shipBy: opts.shipBy, arrivalFrom: addDays(opts.shipBy, 1), arrivalTo: addDays(opts.shipBy, 3), providerId: "courier:shipbubble", computedAt: new Date(Date.now() - 86_400_000) })
    return id
  }
  const actor = (brandId: string) => ({ kind: "brand", sessionId: "s1", userId: "u_bk_boss", name: "Tobi", brandId, brand: { id: brandId, handle: brandId, name: brandId }, role: "owner", permissions: [], demo: false }) as unknown as Parameters<typeof bookPickup>[0]
  const book = async (brandId: string, orderId: string, body = {}) => {
    try {
      return { dto: await bookPickup(actor(brandId), orderId, null, body), error: null as string | null, status: 200, field: null as string | null }
    } catch (e) {
      return { dto: null, error: e instanceof Error ? e.message : String(e), status: e instanceof HttpError ? e.status : -1, field: e instanceof HttpError ? (e.fields?.pickupAddress ?? null) : null }
    }
  }
  const shipmentOf = async (orderId: string) => (await d.select().from(courierShipments).where(eq(courierShipments.orderRefId, orderId)))[0]
  const auditOf = async (orderId: string) => (await d.select().from(auditLog).where(and(eq(auditLog.action, "order.courier_booked"), eq(auditLog.subjectId, orderId))).orderBy(auditLog.at)).map((a) => a.meta as Record<string, unknown>)
  /** Which address the mock booked the rider to: the brand's own, Yard's point, or something else. */
  const fromOf = (providerOrderId: string | null) => {
    const s = ship.state.shipments.get(providerOrderId ?? "")
    const a = String(s?.ship_from?.address ?? "")
    return /Bode Thomas/.test(a) ? "brand" : /Point Road/.test(a) ? "point" : `unknown: ${a}`
  }
  const booked = async (orderId: string, res: { error: string | null }): Promise<Booked & { s: typeof courierShipments.$inferSelect | undefined }> => {
    const s = await shipmentOf(orderId)
    const meta = (await auditOf(orderId)).pop()
    return { error: res.error, requoted: !!s?.requoted, reason: (meta?.requoteReason as string | undefined) ?? null, s }
  }
  const labels = () => ship.state.requests.filter((x: { method: string; path: string }) => x.method === "POST" && x.path.endsWith("/shipping/labels")).length

  // 1. Yard's own courier price: re-quoted from the brand's own address, GIG booked, the ₦282.50 kept.
  const fo = await order("b_bk_own", fallbackChoice())
  const fb = await booked(fo, await book("b_bk_own", fo))
  const [foRow] = await d.select({ status: orderRefs.status }).from(orderRefs).where(eq(orderRefs.id, fo))
  const foLedger = await d.select().from(ledgerTransactions).where(eq(ledgerTransactions.orderId, fo))
  const fallback = {
    error: fb.error,
    requoted: fb.requoted,
    reason: fb.reason,
    status: fb.s?.status ?? "none",
    orderStatus: foRow.status,
    courierId: fb.s?.courierId ?? "",
    from: fromOf(fb.s?.providerOrderId ?? null),
    collectedMinor: fb.s?.collectedMinor ?? 0,
    costMinor: fb.s?.costMinor ?? 0,
    priceDiffMinor: fb.s?.priceDiffMinor ?? 0,
    overCap: !!fb.s?.overCap,
    ledger: {
      courierBooked: foLedger.filter((t) => t.kind === "courier_booked").length,
      bookedMinor: Number((await d.execute(sql`select coalesce(sum(e.amount_minor), 0) as n from ledger_entries e join ledger_transactions t on t.id = e.transaction_id where t.order_id = ${fo} and t.kind = 'courier_booked' and e.direction = 'debit'`)).rows[0]?.n ?? 0),
      refunds: foLedger.filter((t) => /refund/.test(t.kind)).length,
    },
  }

  // 2. GIG excluded: Kwik.
  process.env.YARD_COURIER_EXCLUDE = "gigl"
  const xo = await order("b_bk_own", fallbackChoice())
  const xr = await book("b_bk_own", xo)
  delete process.env.YARD_COURIER_EXCLUDE
  const excluded = { error: xr.error, courierId: (await shipmentOf(xo))?.courierId ?? "" }

  // 3. A stand-in price (quoted from Yard's point): the token is never used.
  const sc = { ...(await liveChoice("b_bk_own", 3, { senderCode: String(point.code) })), standIn: { kind: "city_point", cityPointId: "ccp_bk_lagos", state: "Lagos" } }
  const so = await order("b_bk_own", sc)
  const sb = await booked(so, await book("b_bk_own", so))
  const standIn = { error: sb.error, requoted: sb.requoted, reason: sb.reason, from: fromOf(sb.s?.providerOrderId ?? null), courierId: sb.s?.courierId ?? "" }

  // 4. Settings saved after the quote, and a control that didn't change.
  const uo = await order("b_bk_own", await liveChoice("b_bk_own", 4))
  const ub = await booked(uo, await book("b_bk_own", uo))
  const unchanged = { error: ub.error, requoted: ub.requoted, reason: ub.reason }
  const co = await order("b_bk_own", await liveChoice("b_bk_own", 5))
  await d.update(courierSettings).set({ updatedAt: new Date(Date.now() + 5_000) }).where(eq(courierSettings.brandId, "b_bk_own"))
  const cb = await booked(co, await book("b_bk_own", co))
  const settingsChanged = { error: cb.error, requoted: cb.requoted, reason: cb.reason }
  // Back to a time before the quotes below.
  await d.update(courierSettings).set({ updatedAt: new Date(Date.now() - 1_000) }).where(eq(courierSettings.brandId, "b_bk_own"))

  // 5. The shopper's courier isn't in the stored quote any more.
  const go = await order("b_bk_own", { ...(await liveChoice("b_bk_own", 6)), courierId: "fez", serviceCode: "fez", name: "Fez Delivery" })
  const gb = await booked(go, await book("b_bk_own", go))
  const courierGone = { error: gb.error, requoted: gb.requoted, reason: gb.reason, courierId: gb.s?.courierId ?? "" }

  // 6. Yard's city point as the brand's pickup, confirmed in Studio.
  const po = await order("b_bk_city", await liveChoice("b_bk_city", 7))
  const pb = await booked(po, await book("b_bk_city", po, { cityPoint: cityPickupVersion(await settingsOf("b_bk_city")) }))
  const cityPoint = { error: pb.error, requoted: pb.requoted, reason: pb.reason, from: fromOf(pb.s?.providerOrderId ?? null) }

  // 7. No pickup address; an unverified one.
  const booksBeforeRefusals = labels()
  const no = await order("b_bk_none", fallbackChoice())
  const nr = await book("b_bk_none", no)
  const studioNo = await studioCourier(actor("b_bk_none"), no)
  const vo = await order("b_bk_unver", fallbackChoice())
  const vr = await book("b_bk_unver", vo)
  const noAddress = { status: nr.status, field: nr.field, message: nr.error ?? "", shipments: (await shipmentOf(no)) ? 1 : 0, studio: { refusal: studioNo.refusal, action: studioNo.refusalAction ?? null } }
  const unverified = { status: vr.status, field: vr.field, shipments: (await shipmentOf(vo)) ? 1 : 0 }
  const booksCalled = labels()

  // 8. The courier cancels the first pickup; the brand books again.
  const first = (await shipmentOf(fo))!
  await applyCourierUpdate(provider.id, { providerOrderId: first.providerOrderId!, status: "cancelled", providerStatus: "cancelled", trackingCode: first.trackingCode, trackingUrl: null, labelUrl: null, occurredAt: new Date().toISOString(), location: null }, "webhook")
  const afterCancel = (await shipmentOf(fo))!
  const [orderAfterCancel] = await d.select({ status: orderRefs.status }).from(orderRefs).where(eq(orderRefs.id, fo))
  const studioAfterCancel = await studioCourier(actor("b_bk_own"), fo)
  // While the new booking is claimed, the cancelled booking's provider order is gone from the row.
  let claimClearedProviderOrder = false
  const origBook = provider.book.bind(provider)
  provider.book = async (rate) => {
    claimClearedProviderOrder = (await shipmentOf(fo))?.providerOrderId === null
    return origBook(rate)
  }
  const again = await book("b_bk_own", fo)
  provider.book = origBook
  const rebooked = (await shipmentOf(fo))!
  const rebookAudit = (await auditOf(fo)).pop()
  const oldAgain = await applyCourierUpdate(provider.id, { providerOrderId: first.providerOrderId!, status: "cancelled", providerStatus: "cancelled", trackingCode: first.trackingCode, trackingUrl: null, labelUrl: null, occurredAt: new Date().toISOString(), location: null }, "webhook")
  const foBooked = await d.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.orderId, fo), eq(ledgerTransactions.kind, "courier_booked"))).orderBy(ledgerTransactions.createdAt)
  // The brand ships another order by hand after its pickup was cancelled: no second booking.
  const ho = await order("b_bk_own", await liveChoice("b_bk_own", 9))
  const hb = await book("b_bk_own", ho)
  const hs = (await shipmentOf(ho))!
  await applyCourierUpdate(provider.id, { providerOrderId: hs.providerOrderId!, status: "cancelled", providerStatus: "cancelled", trackingCode: hs.trackingCode, trackingUrl: null, labelUrl: null, occurredAt: new Date().toISOString(), location: null }, "webhook")
  await d.insert(shipmentEvents).values({ id: "se_bk_hand", orderRefId: ho, status: "shipped", occurredAt: new Date(), carrier: "Own rider", trackingNumber: null, locationText: null, source: "merchant" })
  const byHand = await book("b_bk_own", ho)
  const rebook = {
    cancelled: afterCancel.status,
    orderAfterCancel: orderAfterCancel.status,
    studioRefusal: studioAfterCancel.refusal,
    error: again.error,
    status: rebooked.status,
    sameShipment: rebooked.id === first.id,
    attempts: rebooked.attempts,
    firstProviderOrder: first.providerOrderId ?? "",
    newProviderOrder: rebooked.providerOrderId ?? "",
    courierBooked: foBooked.length,
    bookedMinor: Number((await d.execute(sql`select coalesce(sum(e.amount_minor), 0) as n from ledger_entries e join ledger_transactions t on t.id = e.transaction_id where t.order_id = ${fo} and t.kind = 'courier_booked' and e.direction = 'debit'`)).rows[0]?.n ?? 0),
    firstCost: first.costMinor ?? 0,
    newCost: rebooked.costMinor ?? 0,
    keys: foBooked.map((t) => t.idempotencyKey).sort(),
    shipmentId: first.id,
    auditRebook: rebookAudit?.rebook === true,
    auditPreviousCost: rebookAudit?.previousCostMinor,
    claimClearedProviderOrder,
    oldWebhookAgain: { matched: oldAgain.matched, status: (await shipmentOf(fo))!.status },
    byHand: hb.error ? `first booking failed: ${hb.error}` : byHand.error,
  }

  // 8b. The courier collects the parcel, then cancels: no second rider.
  const io = await order("b_bk_own", await liveChoice("b_bk_own", 11))
  await book("b_bk_own", io)
  const is = (await shipmentOf(io))!
  const upd = (status: "in_transit" | "cancelled") => applyCourierUpdate(provider.id, { providerOrderId: is.providerOrderId!, status, providerStatus: status, trackingCode: is.trackingCode, trackingUrl: null, labelUrl: null, occurredAt: new Date().toISOString(), location: null }, "webhook")
  await upd("in_transit")
  await upd("cancelled")
  const labelsBefore = labels()
  const ir = await book("b_bk_own", io)
  const collected = { status: (await shipmentOf(io))!.status, refusal: ir.status, books: labels() - labelsBefore }

  // 8c. Whose courier money it is at completion (orders/jobs.ts completeDue → ledger postOrderCompleted).
  const jo = await order("b_bk_own", await liveChoice("b_bk_own", 12))
  const handNoEvent = await courierShippedByHand(d, jo)
  await d.insert(shipmentEvents).values({ id: "se_bk_hand2", orderRefId: jo, status: "shipped", occurredAt: new Date(), carrier: "Own rider", trackingNumber: null, locationText: null, source: "merchant" })
  const courierMoney = { neverBooked: await courierShippedByHand(d, jo), notShipped: handNoEvent, bookedThenCancelled: await courierShippedByHand(d, ho) }

  // 9. A courier order is paid: the brand is told to book.
  const paidId = await order("b_bk_own", await liveChoice("b_bk_own", 10), { ref: "YRD-BK-P-1", status: "pending_payment", paid: false, checkoutId: "co_bk_1" })
  const markPaid = () => withTx((tx) => markCheckoutPaid(tx, { checkoutId: "co_bk_1", paymentId: "pay_bk_1", paidAt: new Date() }))
  const paidOnce = await markPaid()
  const paidMail = async () => d.select().from(emailOutbox).where(sql`${emailOutbox.dedupeKey} like ${`brand_new_order:${paidId}:%`}`)
  const mail1 = await paidMail()
  await markPaid()
  const mail2 = await paidMail()
  const v1 = (mail1[0]?.vars ?? {}) as Record<string, string>
  const rendered = renderEmail("brand_new_order", { brand: "Danfo Studio", ...v1 }, { unsubscribeUrl: null })
  const paid = { orderId: paidId, newlyPaid: paidOnce.orderIds.length, emails: mail1.map((x) => x.toEmail), bookEmails: (await d.select().from(emailOutbox).where(sql`${emailOutbox.dedupeKey} like ${`brand_courier_book:%${paidId}:%`}`)).length, url: v1.url, pickup: v1.pickup, again: mail2.length - mail1.length, subject: rendered.subject, text: rendered.text }

  // 10. Past its ship-by date with no pickup booked (the brand has no address yet): one reminder.
  const lagosNow = Date.now()
  const today = dateIn("Africa/Lagos", lagosNow)
  const nudgeId = await order("b_bk_none", fallbackChoice(), { ref: "YRD-BK-N-1", shipBy: addDays(today, -1) })
  await order("b_bk_none", fallbackChoice(), { ref: "YRD-BK-N2-1", shipBy: addDays(today, 2) })
  const night = Date.parse(`${today}T22:00:00Z`) // 23:00 in Lagos
  const noon = Date.parse(`${today}T11:00:00Z`) // 12:00 in Lagos
  const atNight = await remindCourierBookings(night)
  const late = await checkLate(noon)
  const notes = await d.select().from(notifications).where(and(eq(notifications.recipientKind, "brand"), eq(notifications.eventKey, `courier-book-due:${nudgeId}`)))
  const dueMail = async () => d.select().from(emailOutbox).where(and(eq(emailOutbox.template, "brand_courier_book"), sql`${emailOutbox.dedupeKey} like ${`brand_courier_book:due:${nudgeId}:%`}`))
  const due1 = await dueMail()
  const againN = await remindCourierBookings(noon)
  const notDueMail = await d.select().from(emailOutbox).where(and(eq(emailOutbox.template, "brand_courier_book"), sql`${emailOutbox.dedupeKey} like 'brand_courier_book:due:%'`))
  const nudge = {
    orderId: nudgeId,
    atNight,
    checkLate: late.bookReminders,
    notifications: notes.length,
    title: notes[0]?.title ?? "",
    href: notes[0]?.href ?? null,
    emails: due1.length,
    again: againN,
    notDue: notDueMail.filter((x) => !x.dedupeKey.startsWith(`brand_courier_book:due:${nudgeId}:`)).length,
    emailPickup: String((due1[0]?.vars as Record<string, string> | undefined)?.pickup ?? ""),
  }

  const sums = await d.execute(sql`select t.id, sum(case when e.direction = 'debit' then e.amount_minor else 0 end) as dr, sum(case when e.direction = 'credit' then e.amount_minor else 0 end) as cr from ledger_transactions t join ledger_entries e on e.transaction_id = t.id group by t.id`)
  const balanced = (sums.rows as { dr: string | number; cr: string | number }[]).every((x) => Number(x.dr) === Number(x.cr))
  await ship.close()
  return { fallback, excluded, standIn, settingsChanged, unchanged, courierGone, cityPoint, noAddress, unverified, booksBeforeRefusals, booksCalled, rebook, collected, courierMoney, paid, nudge, balanced }
}

if (CHILD) {
  flow().then(
    (r) => {
      process.stdout.write(`RESULT ${JSON.stringify(r)}\n`)
      process.exit(0)
    },
    (e) => {
      process.stderr.write(`${String(e?.stack ?? e)}\n${e?.cause ? String(e.cause) : ""}`)
      process.exit(1)
    },
  )
}
