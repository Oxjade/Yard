import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { COURIER_ESTIMATED, COURIER_NGN_ONLY, COURIER_UNPRICED, courierDelivery } from "./courier-core"
import { checkoutOption, COURIER_FALLBACK_KEY, fallbackAmounts, fallbackCourierQuote, fallbackPrice, nigerianState, stateOfAddress } from "./courier-fallback"
import { readCourierConfig } from "./providers/courier-config"

/*
 * Yard always has a courier price (docs/SHIPPING.md › When there's no live courier price): the pure
 * rules (states, the same-state / other-state price, Place order's choice), and on a real throwaway
 * database against the LOCAL Shipbubble mock, in a child under the react-server condition because
 * the quoting code is server-only: live rates, and the provider down giving one Standard option at
 * Yard's price (never the brand's own rates); a refused address and no door-to-door courier giving
 * no parcel price (no rider could be booked there); the bag before the address in any currency, a
 * checkout in another currency, and the product page's "from" price by state.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.COURIER_FALLBACK_CHILD
const cfg = { fallbackSameStateMinor: 350_000, fallbackOtherStateMinor: 900_000 }

if (!CHILD) {
  describe("which state an address is in", () => {
    it("state names, whatever the case, the 'State' suffix or the punctuation; FCT, Abuja and the Federal Capital Territory are one", () => {
      assert.equal(nigerianState("Lagos State"), "Lagos")
      assert.equal(nigerianState(" LAGOS "), "Lagos")
      assert.equal(nigerianState("lagos state."), "Lagos")
      for (const fct of ["FCT", "Abuja", "Federal Capital Territory", "Abuja FCT", "F.C.T"]) assert.equal(nigerianState(fct), nigerianState("FCT"), fct)
      assert.equal(nigerianState("FCT"), "Federal Capital Territory")
      assert.equal(nigerianState("Akwa-Ibom"), "Akwa Ibom")
      assert.equal(nigerianState("Nassarawa"), "Nasarawa")
      assert.equal(nigerianState("Cross River State"), "Cross River")
      assert.equal(nigerianState("Ikeja"), null)
      assert.equal(nigerianState(""), null)
      assert.equal(nigerianState(null), null)
    })
    it("a missing state is read from the city: 'City, State', a known city, area or alias", () => {
      assert.equal(stateOfAddress({ city: "Ikeja, Lagos" }), "Lagos")
      assert.equal(stateOfAddress({ city: "Wuse 2, Abuja" }), "Federal Capital Territory")
      assert.equal(stateOfAddress({ city: "Yaba" }), "Lagos")
      assert.equal(stateOfAddress({ city: "Lekki Phase 1" }), "Lagos")
      assert.equal(stateOfAddress({ city: "Port Harcourt" }), "Rivers")
      assert.equal(stateOfAddress({ city: "PH" }), "Rivers")
      assert.equal(stateOfAddress({ city: "Ibadan" }), "Oyo")
      assert.equal(stateOfAddress({ city: "Benin" }), "Edo")
      assert.equal(stateOfAddress({ city: "Lagos Island" }), "Lagos", "a state named inside the words")
      assert.equal(stateOfAddress({ state: "", city: "Lagos" }), "Lagos")
      assert.equal(stateOfAddress({ state: "Ikeja" }), "Lagos", "a city typed into the state box")
      assert.equal(stateOfAddress({ state: "Oyo State", city: "Ikeja" }), "Oyo", "the address's own state wins")
    })
    it("what Yard can't place stays unknown", () => {
      assert.equal(stateOfAddress({ city: "Springfield" }), null)
      assert.equal(stateOfAddress({ city: "Niger Delta" }), null, "two states named: no guess")
      assert.equal(stateOfAddress({}), null)
    })
  })

  describe("Yard's own courier price", () => {
    it("same state: the same-state price and 1-3 days; FCT and Abuja match", () => {
      assert.deepEqual(fallbackCourierQuote({ state: "Lagos", city: "Ikeja" }, { city: "Yaba, Lagos" }, cfg), { priceMinor: 350_000, transit: [1, 3], sameState: true, known: true })
      assert.deepEqual(fallbackCourierQuote("FCT", { city: "Wuse 2, Abuja" }, cfg), { priceMinor: 350_000, transit: [1, 3], sameState: true, known: true })
      assert.deepEqual(fallbackCourierQuote({ state: "", city: "Ikeja" }, { state: "Lagos State", city: "Surulere" }, cfg).sameState, true)
    })
    it("other states, or either state unknown: the other-state price and 2-5 days (the safer, higher price)", () => {
      assert.deepEqual(fallbackCourierQuote({ state: "Lagos" }, { city: "Wuse 2, Abuja" }, cfg), { priceMinor: 900_000, transit: [2, 5], sameState: false, known: true })
      assert.equal(fallbackCourierQuote({ state: "Lagos" }, { city: "Springfield" }, cfg).known, false)
      assert.equal(fallbackCourierQuote({ state: "Lagos" }, { city: "Springfield" }, cfg).priceMinor, 900_000)
      assert.equal(fallbackCourierQuote(null, { city: "Ikeja, Lagos" }, cfg).priceMinor, 900_000)
      assert.equal(fallbackCourierQuote({ city: "Springfield" }, { city: "Springfield" }, cfg).priceMinor, 900_000, "two unknowns are not the same state")
      assert.equal(fallbackCourierQuote({ state: "Lagos" }, undefined, cfg).priceMinor, 900_000)
    })
    it("heavier parcels pay the per-kg price for each started kilogram over the weight the flat price covers", () => {
      const w = { ...cfg, fallbackIncludedGrams: 2_000, fallbackPerKgSameStateMinor: 50_000, fallbackPerKgOtherStateMinor: 150_000 }
      assert.equal(fallbackPrice(true, 500, w), 350_000)
      assert.equal(fallbackPrice(true, 2_000, w), 350_000, "up to the covered weight: the flat price")
      assert.equal(fallbackPrice(true, 2_001, w), 400_000, "a started kilogram counts")
      assert.equal(fallbackPrice(true, 4_000, w), 450_000, "Lagos → Lagos, 4 kg: ₦4,500")
      assert.equal(fallbackPrice(false, 12_000, w), 900_000 + 10 * 150_000, "Enugu → Lagos, 12 kg: ₦24,000")
      assert.equal(fallbackCourierQuote({ state: "Lagos" }, { city: "Yaba" }, w, 4_000).priceMinor, 450_000)
      assert.equal(fallbackPrice(true, 9_000, cfg), 350_000, "no per-kg settings: the flat price")
    })
    it("the total splits into courier money and Yard's handling charge, never below zero", () => {
      assert.deepEqual(fallbackAmounts(350_000, 10_000), { amountMinor: 340_000, handlingMinor: 10_000 })
      assert.deepEqual(fallbackAmounts(350_000, 0), { amountMinor: 350_000, handlingMinor: 0 })
      assert.deepEqual(fallbackAmounts(5_000, 10_000), { amountMinor: 0, handlingMinor: 5_000 })
    })
    it("configuration: defaults ₦3,500 / ₦9,000 up to 2 kg, ₦500 / ₦1,500 per kg above, from ₦2,700 / ₦4,000; checked at boot", () => {
      const dev = { dev: false }
      const d = readCourierConfig({}, dev)
      assert.deepEqual([d.config.fallbackSameStateMinor, d.config.fallbackOtherStateMinor, d.config.fromMinor, d.config.fromOtherStateMinor], [350_000, 900_000, 270_000, 400_000])
      assert.deepEqual([d.config.fallbackIncludedGrams, d.config.fallbackPerKgSameStateMinor, d.config.fallbackPerKgOtherStateMinor], [2_000, 50_000, 150_000])
      assert.deepEqual(d.problems, [])
      const set = readCourierConfig({ YARD_COURIER_FALLBACK_SAME_STATE: "300000", YARD_COURIER_FALLBACK_OTHER_STATE: "800000", YARD_COURIER_FROM: "250000" }, dev)
      assert.deepEqual([set.config.fallbackSameStateMinor, set.config.fallbackOtherStateMinor, set.config.fromMinor], [300_000, 800_000, 250_000])
      assert.match(readCourierConfig({ YARD_COURIER_FALLBACK_SAME_STATE: "0" }, dev).problems.join(" "), /YARD_COURIER_FALLBACK_SAME_STATE must be a whole number/)
      assert.match(readCourierConfig({ YARD_COURIER_FROM: "abc" }, dev).problems.join(" "), /YARD_COURIER_FROM/)
      assert.match(readCourierConfig({ YARD_COURIER_FALLBACK_SAME_STATE: "5000" }, dev).problems.join(" "), /at least YARD_COURIER_HANDLING_MINOR/)
      assert.match(readCourierConfig({ YARD_COURIER_FALLBACK_SAME_STATE: "950000" }, dev).problems.join(" "), /OTHER_STATE must be at least/)
      assert.match(readCourierConfig({ YARD_COURIER_FROM_OTHER_STATE: "100000" }, dev).problems.join(" "), /YARD_COURIER_FROM_OTHER_STATE must be at least YARD_COURIER_FROM/)
      assert.match(readCourierConfig({ YARD_COURIER_FALLBACK_PER_KG_SAME_STATE: "-1" }, dev).problems.join(" "), /PER_KG_SAME_STATE/)
    })
  })

  describe("checkout with an address and no live rate: one Standard option at Yard's price, never a dead end", () => {
    const manual = [
      { service: "standard", available: true, key: "standard" },
      { service: "express", available: true, key: "express" },
      { service: "pickup", available: true, key: "pickup" },
    ]
    const fallback = { service: "standard", available: true, key: COURIER_FALLBACK_KEY }
    it("Yard's price and the store pickup, with the note; never the brand's own rates", () => {
      const r = courierDelivery(manual, { options: [], atCheckout: true, fallback }, true)
      assert.deepEqual(r.options.map((o) => o.key), [COURIER_FALLBACK_KEY, "pickup"])
      assert.equal(r.pending, false)
      assert.equal(r.reason, undefined, "nothing blocks the brand")
      assert.equal(r.note, COURIER_ESTIMATED)
      const noPickup = courierDelivery(manual.slice(0, 2), { options: [], atCheckout: true, fallback }, true)
      assert.deepEqual(noPickup.options.map((o) => o.key), [COURIER_FALLBACK_KEY], "a brand without store pickup still sells")
    })
    it("no fallback (a refused address, no door-to-door courier, another currency): store pickup and the reason", () => {
      assert.deepEqual(courierDelivery(manual, { options: [], atCheckout: true }, true), { options: [manual[2]], pending: false, reason: COURIER_UNPRICED })
      assert.equal(courierDelivery(manual, { options: [], atCheckout: true, reason: COURIER_NGN_ONLY }, true).reason, COURIER_NGN_ONLY)
    })
    it("live rates win over the fallback; the cart (no address) stays priced at checkout", () => {
      const live = [{ service: "standard", available: true, key: "c:gigl:gigl" }]
      assert.deepEqual(courierDelivery(manual, { options: live, atCheckout: true, fallback }, true).options.map((o) => o.key), ["c:gigl:gigl", "pickup"])
      assert.deepEqual(courierDelivery(manual, { options: [], atCheckout: true, fallback }, false), { options: [manual[2]], pending: true })
    })
  })

  describe("Place order: the option charged", () => {
    type O = { available: boolean; key: string; service: string; priceMinor: number }
    const fb: O = { available: true, key: COURIER_FALLBACK_KEY, service: "standard", priceMinor: 350_000 }
    const gig: O = { available: true, key: "c:gigl:gigl", service: "standard", priceMinor: 251_500 }
    const kwik: O = { available: true, key: "c:kwik:kwik", service: "express", priceMinor: 400_000 }
    const pickup: O = { available: true, key: "pickup", service: "pickup", priceMinor: 0 }
    const choice = (key: string) => ({ quoteId: key })
    const liveQuote = { options: [gig, kwik, pickup], courier: { [gig.key]: choice("cq1"), [kwik.key]: choice("cq1") }, fallback: { option: fb, courier: choice("fallback") } }
    const downQuote = { options: [fb, pickup], courier: { [fb.key]: choice("fallback") }, fallback: { option: fb, courier: choice("fallback") } }
    it("the chosen option when it's still offered", () => {
      assert.deepEqual(checkoutOption(liveQuote, { service: "standard", option: gig.key }), { option: gig, courier: choice("cq1"), substituted: false })
      assert.deepEqual(checkoutOption(downQuote, { service: "standard", option: COURIER_FALLBACK_KEY }), { option: fb, courier: choice("fallback"), substituted: false })
      assert.equal(checkoutOption(liveQuote, { service: "pickup" })?.option, pickup)
    })
    it("Yard's price, chosen while the courier was down, is honoured after the courier recovers when it covers the cheapest live rate", () => {
      assert.deepEqual(checkoutOption(liveQuote, { service: "standard", option: COURIER_FALLBACK_KEY }), { option: fb, courier: choice("fallback"), substituted: false })
      const level = { ...gig, priceMinor: fb.priceMinor }
      assert.equal(checkoutOption({ ...liveQuote, options: [level, pickup] }, { service: "standard", option: COURIER_FALLBACK_KEY })?.option, fb, "a live rate at the same price")
    })
    it("never when even the cheapest live rate costs more: a client can't pick Yard's flat price over a dearer live one", () => {
      // A 4 kg Lagos parcel: live Standard ₦6,100 and Express ₦9,600, Yard's price ₦3,500.
      const heavy = { ...liveQuote, options: [{ ...gig, priceMinor: 610_000 }, { ...kwik, priceMinor: 960_000 }, pickup] }
      assert.equal(checkoutOption(heavy, { service: "standard", option: COURIER_FALLBACK_KEY }), null)
      assert.equal(checkoutOption({ ...downQuote, fallback: undefined }, { service: "standard", option: COURIER_FALLBACK_KEY }), null, "no fallback offered at all (a refused address)")
    })
    it("a live rate chosen, and the courier now gives none: Yard's price instead, marked so the total is checked", () => {
      assert.deepEqual(checkoutOption(downQuote, { service: "standard", option: gig.key }), { option: fb, courier: choice("fallback"), substituted: true })
    })
    it("a live rate that's gone while other live rates are offered: choose again (as before)", () => {
      assert.equal(checkoutOption(liveQuote, { service: "standard", option: "c:dhl:dhl" }), null)
      assert.equal(checkoutOption({ options: [gig], courier: { [gig.key]: choice("cq1") } }, { service: "standard", option: COURIER_FALLBACK_KEY }), null, "no fallback to honour (not a courier brand any more)")
      assert.equal(checkoutOption(downQuote, { service: "express" })?.option, undefined, "a bare service the quote no longer offers")
    })
  })

  describe("courier brands on a real database, against the local Shipbubble mock", () => {
    let r: FlowResult
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-courier-fallback-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, COURIER_FALLBACK_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "", YARD_COURIER_EXCLUDE: "" },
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

    it("live rates: Standard and Express from the courier, and Yard's price kept aside for Place order", () => {
      assert.deepEqual(r.live.keys, ["c:gigl:gigl", "c:kwik:kwik"])
      assert.equal(r.live.note, null)
      assert.deepEqual(r.live.fallback, { key: COURIER_FALLBACK_KEY, price: 350_000, quoteId: "fallback" })
    })

    it("the courier service is down: one Standard option at Yard's price, the brand still sells, never its own ₦9,100 rate", () => {
      const c = r.down
      assert.equal(c.unavailable, false)
      assert.equal(c.pending, false)
      assert.equal(c.reason, null)
      assert.equal(c.note, COURIER_ESTIMATED)
      assert.equal(c.options.length, 1)
      assert.deepEqual(c.options[0], { key: COURIER_FALLBACK_KEY, service: "standard", label: "Standard", free: false, courierFallback: true, courierDto: false, hasEstimate: true, price: c.expect.price, transit: c.expect.transit })
      assert.deepEqual(c.choice, { quoteId: "fallback", courierId: "auto", tier: "standard", amountMinor: c.expect.price - 10_000, handlingMinor: 10_000, currency: "NGN" })
      assert.deepEqual(c.expect, { price: 900_000, transit: [2, 5] }, "Lagos → Abuja: the other-state price, 2-5 days")
    })

    for (const [name, label] of [
      ["refused", "the courier refuses the address"],
      ["noDoorToDoor", "no door-to-door courier is left (all excluded)"],
    ] as const) {
      it(`${label}: no parcel price at all (no rider could ever be booked there), and the shopper can fix the address`, () => {
        const c = r[name]
        assert.equal(c.reason, COURIER_UNPRICED)
        assert.equal(c.note, null)
        assert.deepEqual(c.options.filter((o) => o.service !== "pickup"), [])
        assert.equal(c.choice, null)
        assert.equal(c.fallback, false, "Yard's price isn't kept aside for Place order either")
      })
    }

    it("a checkout charging another currency: asked to pay in NGN, never the brand's own rates", () => {
      assert.equal(r.usdCheckout.reason, COURIER_NGN_ONLY)
      assert.deepEqual(r.usdCheckout.options.filter((o) => o.service !== "pickup"), [])
    })

    it("the bag before the address: priced at checkout in every currency, never the brand's own rates", () => {
      assert.deepEqual(r.bag.NGN, { pending: true, atCheckout: true, unavailable: false, options: [] })
      assert.deepEqual(r.bag.USD, { pending: true, atCheckout: true, unavailable: false, options: [] })
    })

    it("a product page: courier delivery from ₦2,700 in the brand's state (converted), no Express and no 'free over'", () => {
      assert.deepEqual(r.pdp.NGN, { options: [{ service: "standard", label: "Courier delivery", priceFrom: true, price: 270_000, currency: "NGN", freeOver: false, transit: [1, 3] }], unavailable: false })
      assert.equal(r.pdp.USD.options.length, 1)
      assert.equal(r.pdp.USD.options[0].currency, "USD")
      assert.equal(r.pdp.USD.options[0].price, r.pdp.usdExpected)
      assert.equal(r.pdp.USD.options[0].priceFrom, true)
    })

    it("a product page for a shopper in another state: the other-state 'from' price and days", () => {
      assert.deepEqual(r.pdp.abuja, { price: 400_000, transit: [2, 5] })
      assert.deepEqual(r.pdp.unknownCity, { price: 270_000, transit: [2, 5] }, "a city Yard can't place: the lowest price, the longer days")
    })

    it("a brand shipping from outside the courier area keeps its own rates (product page and checkout)", () => {
      assert.deepEqual(r.manual.pdpServices, ["standard", "express"])
      assert.equal(r.manual.pdpFreeOver, true)
      assert.equal(r.manual.checkoutCourier, false)
    })

    it("Product JSON-LD and the merchant feed: a courier brand states no flat rate and no free delivery; a brand on its own rates keeps its rate", () => {
      assert.deepEqual(r.seo.courier, [{ countries: ["NG"], rate: null }])
      assert.equal(r.seo.manual.length, 1)
      assert.deepEqual(r.seo.manual[0].countries, ["NG"])
      assert.ok((r.seo.manual[0].rate ?? 0) > 0)
    })

    it("Place order's quote: Yard's price stays on offer for a shopper who chose it after the courier recovers", () => {
      assert.deepEqual(r.place.whileDown, { key: COURIER_FALLBACK_KEY, price: 900_000, substituted: false, quoteId: "fallback" })
      assert.deepEqual(r.place.afterRecovery, { key: COURIER_FALLBACK_KEY, price: 900_000, substituted: false, quoteId: "fallback" })
      assert.equal(r.place.liveOffered, true, "the recovered quote offers live rates again")
    })
  })
}

type Opt = { key: string; service: string; label: string; free: boolean; courierFallback: boolean; courierDto: boolean; hasEstimate: boolean; price: number; transit: number[] }
type Case = { unavailable: boolean; pending: boolean; reason: string | null; note: string | null; options: Opt[]; choice: Record<string, unknown> | null; fallback: boolean; expect: { price: number; transit: number[] } }
type Bag = { pending: boolean; atCheckout: boolean; unavailable: boolean; options: string[] }
type Pdp = { options: { service: string; label: string; priceFrom: boolean; price: number; currency: string; freeOver: boolean; transit: number[] }[]; unavailable: boolean }
type Placed = { key: string; price: number; substituted: boolean; quoteId: string } | null
type FlowResult = {
  live: { keys: string[]; note: string | null; fallback: { key: string; price: number; quoteId: string } | null }
  down: Case
  refused: Case
  noDoorToDoor: Case
  bag: { NGN: Bag; USD: Bag }
  pdp: { NGN: Pdp; USD: Pdp; usdExpected: number; abuja: { price: number; transit: number[] }; unknownCity: { price: number; transit: number[] } }
  usdCheckout: { reason: string | null; options: { service: string }[] }
  manual: { pdpServices: string[]; pdpFreeOver: boolean; checkoutCourier: boolean }
  place: { whileDown: Placed; afterRecovery: Placed; liveOffered: boolean }
  seo: { courier: { countries: string[]; rate: number | null }[]; manual: { countries: string[]; rate: number | null }[] }
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = http.createServer()
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port
      s.close(() => resolve(p))
    })
  })

async function flow(): Promise<FlowResult> {
  const { startShipbubbleMock } = await import("../../../scripts/checks/shipbubble-mock.mjs")
  const ship = await startShipbubbleMock({ port: await freePort() })
  Object.assign(process.env, { YARD_SHIPPING_PROVIDER: "shipbubble", SHIPBUBBLE_API_KEY: "sb_sandbox_mock_0123456789abcdef", SHIPBUBBLE_API_BASE: ship.apiBase, YARD_ALLOW_HTTP: "1", YARD_COURIER_HANDLING_MINOR: "10000" })
  const { db } = await import("../db")
  const { brands } = await import("../db/schema/brands")
  const { courierSettings } = await import("../db/schema/courier")
  const { shippingZones } = await import("../db/schema/shipping")
  const { eq } = await import("drizzle-orm")
  const { createStarterShipping } = await import("./profile")
  const { quoteBrand } = await import("./quote")
  const { quoteGroup } = await import("../cart/pricing")
  const { getCourier } = await import("./providers")
  const { convert } = await import("../../lib/money")
  const { checkoutOption: choose } = await import("./courier-fallback")

  const d = await db()
  const brand = (id: string, name: string, at = { city: "Lagos", country: "NG", currency: "NGN" }) => ({ id, handle: id.replace(/_/g, "-"), name, city: at.city, citySlug: at.city.toLowerCase(), country: at.country, currency: at.currency, categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
  // Every Nigerian brand ships by courier (docs/SHIPPING.md › Brands without a verified pickup
  // address): the brand on its own rates ships from Ghana, every zone on so it ships to Nigeria.
  const accra = { city: "Accra", country: "GH", currency: "GHS" }
  await d.insert(brands).values([brand("b_fb_courier", "Courier Co"), brand("b_fb_manual", "Manual Co", accra)])
  await createStarterShipping({ id: "b_fb_courier", country: "NG", city: "Lagos", currency: "NGN" }, { handling: [1, 2] })
  await createStarterShipping({ id: "b_fb_manual", ...accra }, { handling: [1, 2] })
  await d.update(shippingZones).set({ enabled: true }).where(eq(shippingZones.brandId, "b_fb_manual"))
  const sb = getCourier()!
  const code = await sb.validateAddress({ name: "Courier Co", email: "c@example.test", phone: "+2348000000000", address: "1 Allen Ave, Ikeja", city: "Ikeja", state: "Lagos", country: "NG" })
  await d.insert(courierSettings).values({ brandId: "b_fb_courier", contactName: "Courier Co", phone: "+2348000000000", email: "c@example.test", address: "1 Allen Ave, Ikeja", city: "Ikeja", state: "Lagos", country: "NG", provider: "shipbubble", providerAddressCode: code.code, verifiedAt: new Date() })

  const product = (brandId: string) => ({ product: { id: `p_${brandId}`, brandId, price: 2_000_000, currency: "NGN", processingDays: undefined } as never, variantId: `v_${brandId}`, qty: 1 })
  const now = Date.now()
  const shopper = (line1: string, city: string) => ({ name: "Ada Obi", email: "ada@example.test", phone: "+2348011111111", line1, city, country: "NG" as const })
  const quote = (address: ReturnType<typeof shopper> | null, extra: { currency?: "NGN" | "USD"; city?: string; estimateOnly?: boolean; brandId?: string } = {}) =>
    quoteBrand({ brandId: extra.brandId ?? "b_fb_courier", lines: [product(extra.brandId ?? "b_fb_courier")], to: "NG", city: extra.city ?? address?.city ?? null, currency: extra.currency ?? "NGN", now, address, estimateOnly: extra.estimateOnly })
  type Q = Awaited<ReturnType<typeof quote>>
  const caseOf = (q: Q, expect: { price: number; transit: number[] }): Case => {
    const c = q.courier.get(COURIER_FALLBACK_KEY)
    return {
      unavailable: q.unavailable,
      pending: q.courierPending,
      reason: q.reason ?? null,
      note: q.courierNote ?? null,
      options: q.options.map((o) => ({ key: o.key ?? o.service, service: o.service, label: o.label, free: o.free, courierFallback: !!o.courierFallback, courierDto: !!o.courier, hasEstimate: !!o.estimate?.arrivalFrom, price: o.price.amount, transit: o.transit })),
      choice: c ? { quoteId: c.quoteId, courierId: c.courierId, tier: c.tier, amountMinor: c.amountMinor, handlingMinor: c.handlingMinor, currency: c.currency } : null,
      fallback: !!q.courierFallback,
      expect,
    }
  }

  // Live: the mock prices GIG (cheapest) and Kwik (faster).
  const live = await quote(shopper("4 Herbert Macaulay Way, Yaba", "Yaba, Lagos"))
  // The provider down (Lagos → Abuja: other state).
  ship.state.ratesDown = true
  const down = await quote(shopper("10 Aminu Kano Crescent, Wuse 2", "Wuse 2, Abuja"))
  ship.state.ratesDown = false
  // A refused address (the mock refuses "nowhere"; Lagos → Lagos).
  const refused = await quote(shopper("12 Nowhere Close, Surulere", "Surulere, Lagos"))
  // Rates, but every courier excluded: no door-to-door rate to offer.
  process.env.YARD_COURIER_EXCLUDE = "gigl,kwik,dhl"
  const noDoor = await quote(shopper("3 Awolowo Road, Ikoyi", "Ikoyi, Lagos"))
  process.env.YARD_COURIER_EXCLUDE = ""

  // The bag (no address), in naira and in dollars.
  const bagOf = (q: Q): Bag => ({ pending: q.courierPending, atCheckout: q.courierAtCheckout, unavailable: q.unavailable, options: q.options.map((o) => o.key ?? o.service) })
  const bagNgn = await quote(null, { city: "Lagos" })
  const bagUsd = await quote(null, { city: "Lagos", currency: "USD" })

  // The product page (estimate, no address).
  const pdpOf = (q: Q): Pdp => ({ options: q.options.map((o) => ({ service: o.service, label: o.label, priceFrom: !!o.priceFrom, price: o.price.amount, currency: o.price.currency, freeOver: !!o.freeOver, transit: o.transit })), unavailable: q.unavailable })
  const pdpNgn = await quote(null, { city: "Lagos", estimateOnly: true })
  const pdpUsd = await quote(null, { city: "Lagos", estimateOnly: true, currency: "USD" })
  const pdpAbuja = await quote(null, { city: "Abuja", estimateOnly: true })
  const pdpNowhere = await quote(null, { city: "Springfield", estimateOnly: true })
  const usd = await quote(shopper("4 Herbert Macaulay Way, Yaba", "Yaba, Lagos"), { currency: "USD" })
  const manualPdp = await quote(null, { city: "Lagos", estimateOnly: true, brandId: "b_fb_manual" })
  const manualCheckout = await quote(shopper("4 Herbert Macaulay Way, Yaba", "Yaba, Lagos"), { brandId: "b_fb_manual" })

  // Place order's re-quote (cart pricing → quoteGroup → courier-fallback checkoutOption).
  const group = { brandId: "b_fb_courier", subtotalMinor: 2_000_000, lines: [{ variantId: "v_fb", productId: "p_fb", brandId: "b_fb_courier", title: "Tee", variantLabel: null, imagePath: null, qty: 1, available: 5, unitPrice: { amountMinor: 2_000_000, currency: "NGN" }, unitMinor: 2_000_000, lineMinor: 2_000_000, status: "ok" as const }] }
  const abuja = shopper("22 Gimbiya Street, Garki", "Garki, Abuja")
  const placed = (g: Awaited<ReturnType<typeof quoteGroup>>, option: string): Placed => {
    const p = choose(g, { service: "standard", option })
    return p ? { key: p.option.key, price: p.option.priceMinor, substituted: p.substituted, quoteId: (p.courier as { quoteId: string } | undefined)?.quoteId ?? "" } : null
  }
  ship.state.ratesDown = true
  const gDown = await quoteGroup(group, "NG", abuja.city, "NGN", now, abuja)
  ship.state.ratesDown = false
  const gUp = await quoteGroup(group, "NG", abuja.city, "NGN", now, abuja)
  ship.close()

  // Product JSON-LD and the merchant feed (seo/catalog.ts brandDelivery), for a ₦350,000 piece:
  // over the starter profile's free-delivery threshold.
  const { brandDelivery } = await import("../seo/catalog")
  const seoOf = async (brandId: string, price: number, currency: string) => (await brandDelivery(brandId, price, currency)).options.map((o) => ({ countries: o.countries, rate: o.rateMinor }))
  const seo = { courier: await seoOf("b_fb_courier", 35_000_000, "NGN"), manual: await seoOf("b_fb_manual", 10_000, "GHS") }

  const fb = live.courierFallback
  return {
    live: { keys: live.options.map((o) => o.key ?? o.service), note: live.courierNote ?? null, fallback: fb ? { key: fb.option.key ?? "", price: fb.option.price.amount, quoteId: fb.courier.quoteId } : null },
    down: caseOf(down, { price: 900_000, transit: [2, 5] }),
    refused: caseOf(refused, { price: 350_000, transit: [1, 3] }),
    noDoorToDoor: caseOf(noDoor, { price: 350_000, transit: [1, 3] }),
    bag: { NGN: bagOf(bagNgn), USD: bagOf(bagUsd) },
    pdp: {
      NGN: pdpOf(pdpNgn),
      USD: pdpOf(pdpUsd),
      usdExpected: convert(270_000, "NGN", "USD"),
      abuja: { price: pdpAbuja.options[0]?.price.amount ?? 0, transit: pdpAbuja.options[0]?.transit ?? [] },
      unknownCity: { price: pdpNowhere.options[0]?.price.amount ?? 0, transit: pdpNowhere.options[0]?.transit ?? [] },
    },
    usdCheckout: { reason: usd.reason ?? null, options: usd.options.filter((o) => o.available).map((o) => ({ service: o.service })) },
    manual: { pdpServices: manualPdp.options.filter((o) => o.available).map((o) => o.service), pdpFreeOver: manualPdp.options.some((o) => !!o.freeOver), checkoutCourier: manualCheckout.courierAtCheckout },
    place: { whileDown: placed(gDown, COURIER_FALLBACK_KEY), afterRecovery: placed(gUp, COURIER_FALLBACK_KEY), liveOffered: gUp.options.some((o) => o.key.startsWith("c:gigl")) },
    seo,
  }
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
