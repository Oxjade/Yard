import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { shipsFromCourierArea, shopperPricing, STAND_IN_STATES } from "../../lib/courier-readiness"
import { LEGACY_COURIER_REFUSAL } from "../http/client-protocol"
import { COURIER_ESTIMATED, COURIER_UNPRICED } from "./courier-core"
import { COURIER_FALLBACK_KEY, stateOfAddress } from "./courier-fallback"
import { brandCity, brandState, pointState, standInPointFor, type StandInPoint } from "./courier-stand-in"

/*
 * Every Nigerian brand quotes by courier (docs/SHIPPING.md › Brands without a verified pickup
 * address): the pure rules (how a brand's shoppers are priced, the brand's state, which of Yard's
 * verified points stands in), and on a real throwaway database against the LOCAL Shipbubble mock,
 * in a child under the react-server condition because the quoting code is server-only: a brand with
 * no pickup address, an unverified one, or no shipping settings at all is quoted live from Yard's
 * verified point in its state (the point's address code as the sender, nothing written to the
 * brand's settings, the choice marked `standIn`); with no verified point in its state, Yard's own
 * price by state and no Shipbubble rates call, once Shipbubble accepts the shopper's address (a
 * refused address gets no parcel price); the shipped apps (X-Yard-Client: 1) keeping a stand-in
 * brand's own rates; a brand from outside the area and couriers off keep their own rates; Studio's
 * sentence; and a bag of several brands quoted at once, one slow courier costing the bag at most
 * the budget, one brand that isn't selling leaving the rest priced, and a courier brand whose
 * price failed offered Retry.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.COURIER_STAND_IN_CHILD

const point = (id: string, city: string, citySlug: string, state: string, over: Partial<StandInPoint> = {}): StandInPoint => ({ id, city, citySlug, state, country: "NG", providerAddressCode: `code_${id}`, ...over })

if (!CHILD) {
  describe("how a brand's shoppers are priced", () => {
    it("ready and city point: live from its own address; no verified address of its own, in the area: a stand-in", () => {
      assert.equal(shopperPricing("ready", true), "live")
      assert.equal(shopperPricing("city_default", true), "live")
      for (const s of STAND_IN_STATES) assert.equal(shopperPricing(s, true), "stand_in", s)
      assert.deepEqual([...STAND_IN_STATES], ["no_profile", "no_pickup", "unverified"])
    })
    it("couriers off, outside the area, or a brand shipping from outside it: its own rates", () => {
      assert.equal(shopperPricing("couriers_off", true), "own_rates")
      assert.equal(shopperPricing("outside_area", true), "own_rates")
      for (const s of STAND_IN_STATES) assert.equal(shopperPricing(s, false), "own_rates", s)
    })
    it("ships from the area: its shipping origin and any saved pickup country", () => {
      const ng = ["NG"]
      assert.equal(shipsFromCourierArea({ originCountries: ng, originCountry: "NG" }), true)
      assert.equal(shipsFromCourierArea({ originCountries: ng, originCountry: "NG", settingsCountry: "NG" }), true)
      assert.equal(shipsFromCourierArea({ originCountries: ng, originCountry: "GH" }), false)
      assert.equal(shipsFromCourierArea({ originCountries: ng, originCountry: "NG", settingsCountry: "GH" }), false)
      assert.equal(shipsFromCourierArea({ originCountries: ng, originCountry: null }), false)
    })
  })

  describe("which state a place is in (wider than Slice A)", () => {
    it("parts, state names and common Lagos and Abuja areas", () => {
      assert.equal(stateOfAddress({ city: "Yaba Lagos" }), "Lagos")
      assert.equal(stateOfAddress({ city: "12 Herbert Macaulay Way, Yaba Lagos" }), "Lagos")
      assert.equal(stateOfAddress({ city: "Ikeja GRA" }), "Lagos")
      assert.equal(stateOfAddress({ city: "Ajah" }), "Lagos")
      assert.equal(stateOfAddress({ city: "Sangotedo" }), "Lagos")
      assert.equal(stateOfAddress({ city: "Gwarinpa" }), "Federal Capital Territory")
      assert.equal(stateOfAddress({ city: "Nsukka" }), "Enugu")
      assert.equal(stateOfAddress({ city: "Trans Amadi" }), "Rivers")
    })
    it("never a guess: a short name inside other words, a name several states share, an unknown place", () => {
      assert.equal(stateOfAddress({ city: "Phase VI" }), null)
      assert.equal(stateOfAddress({ city: "Karu" }), null)
      assert.equal(stateOfAddress({ city: "Springfield" }), null)
      assert.equal(stateOfAddress({ city: "Niger Delta" }), null)
    })
  })

  describe("the brand's state and its stand-in point", () => {
    it("the brand's state: its saved pickup address first, then its shipping origin, brand city and slug", () => {
      assert.equal(brandState({ settings: { state: "", city: "Ikeja" }, originCity: "Abuja" }), "Lagos")
      assert.equal(brandState({ settings: { state: "Oyo State", city: "Ikeja" } }), "Oyo")
      assert.equal(brandState({ settings: { state: "", city: "Springfield" }, originCity: "Gwarinpa" }), "Federal Capital Territory")
      assert.equal(brandState({ originCity: null, city: "Springfield", citySlug: "port-harcourt" }), "Rivers")
      assert.equal(brandState({ city: "Springfield" }), null)
      assert.equal(brandCity({ settings: { city: " " }, originCity: "Yaba", city: "Lagos" }), "Yaba")
      assert.equal(brandCity({}), "")
    })
    it("a point's state: its own field, else its city's", () => {
      assert.equal(pointState({ state: "", city: "Lagos" }), "Lagos")
      assert.equal(pointState({ state: "FCT", city: "Abuja" }), "Federal Capital Territory")
    })
    const points = [point("lagos", "Lagos", "lagos", ""), point("asaba", "Asaba", "asaba", "Delta"), point("warri", "Warri", "warri", "Delta State"), point("abuja", "Abuja", "abuja", "FCT"), point("accra", "Accra", "accra", "Greater Accra", { country: "GH" })]
    it("a point in the brand's state, the one for its own city first, else the first by city name", () => {
      assert.deepEqual(standInPointFor({ originCity: "Yaba" }, points), { point: points[0], state: "Lagos" })
      assert.deepEqual(standInPointFor({ originCity: "Warri" }, points), { point: points[2], state: "Delta" })
      assert.deepEqual(standInPointFor({ originCity: "Ughelli" }, points), { point: points[1], state: "Delta" }, "Asaba before Warri")
      assert.deepEqual(standInPointFor({ originCity: "Wuse 2, Abuja" }, points), { point: points[3], state: "Federal Capital Territory" })
    })
    it("no point in its state, or a state Yard can't tell: none (Yard's own price by state)", () => {
      assert.equal(standInPointFor({ originCity: "Kano" }, points), null)
      assert.equal(standInPointFor({ originCity: "Springfield" }, points), null)
      assert.equal(standInPointFor({ originCity: "Yaba" }, [point("lagos", "Lagos", "lagos", "", { providerAddressCode: "" })]), null, "a point with no address code never stands in")
      assert.equal(standInPointFor({ originCity: "Yaba" }, []), null)
    })
  })

  describe("brands without a verified pickup address, on a real database, against the local Shipbubble mock", () => {
    let r: FlowResult
    it("runs the flow", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-courier-stand-in-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, COURIER_STAND_IN_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "", YARD_COURIER_EXCLUDE: "" },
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

    it("no pickup address: live courier rates quoted from Yard's verified Lagos point, the choice marked", () => {
      assert.deepEqual(r.noPickup.keys, ["c:gigl:gigl", "c:kwik:kwik"])
      assert.deepEqual(r.noPickup.senders, [r.pointCode], "the point's address code is the sender")
      assert.deepEqual(r.noPickup.standIn, { kind: "city_point", cityPointId: "ccp_lagos", state: "Lagos" })
      assert.deepEqual(r.noPickup.fallbackStandIn, r.noPickup.standIn)
      assert.equal(r.noPickup.fallbackPrice, 350_000, "Lagos → Lagos: Yard's same-state price kept aside")
      assert.deepEqual(r.noPickup.cartChoice, r.noPickup.standIn, "the courier choice the order keeps carries the marker")
      assert.equal(r.noPickup.settingsRow, false, "nothing is written to the brand's courier settings")
    })

    it("an unverified address: quoted from the point, never from its own address", () => {
      assert.deepEqual(r.unverified.keys, ["c:gigl:gigl", "c:kwik:kwik"])
      assert.deepEqual(r.unverified.senders, [r.pointCode])
      assert.deepEqual(r.unverified.standIn, { kind: "city_point", cityPointId: "ccp_lagos", state: "Lagos" })
      assert.equal(r.unverified.ownCode, null, "its settings are untouched")
    })

    it("no verified point in its state: Yard's own price by state, and no Shipbubble rates call", () => {
      assert.equal(r.abuja.ratesCalls, 0)
      assert.deepEqual(r.abuja.keys, [COURIER_FALLBACK_KEY])
      assert.deepEqual(r.abuja.prices, { sameState: 350_000, otherState: 900_000 })
      assert.deepEqual(r.abuja.standIn, { kind: "state", state: "Federal Capital Territory" })
      assert.equal(r.abuja.atCheckout, true)
      assert.equal(r.abuja.note, COURIER_ESTIMATED)
    })

    it("no verified point in its state: the product page's 'from' price is Yard's own price to the shopper's state", () => {
      assert.deepEqual(r.abujaPdp, { garki: 350_000, surulere: 900_000, unknown: 350_000, priceFrom: true })
    })

    it("no verified point in its state and an address Shipbubble refuses: no parcel price, never Yard's flat price", () => {
      assert.deepEqual(r.abujaRefused, { keys: [], reason: COURIER_UNPRICED, fallback: false })
    })

    it("the shipped apps (X-Yard-Client: 1): a stand-in brand keeps its own rates and its order goes through; a brand with its own verified address still asks for the update", () => {
      assert.deepEqual(r.legacy.standIn, { atCheckout: false, services: ["standard", "express"], courier: false, refusal: null, picked: "standard" })
      assert.deepEqual(r.legacy.stateStandIn, { atCheckout: false, services: ["standard", "express"] })
      assert.equal(r.legacy.ownAddressRefusal, LEGACY_COURIER_REFUSAL)
      assert.deepEqual(r.legacy.website, { atCheckout: true, courier: true })
    })

    it("no shipping settings: the starter setup is made on the fly and the brand is quoted by courier", () => {
      assert.equal(r.noProfile.before, false)
      assert.deepEqual(r.noProfile.profile, { originCountry: "NG", originCity: "Ikeja" })
      assert.deepEqual(r.noProfile.keys, ["c:gigl:gigl", "c:kwik:kwik"])
      assert.deepEqual(r.noProfile.standIn, { kind: "city_point", cityPointId: "ccp_lagos", state: "Lagos" })
      assert.equal(r.noProfile.foreign, 503, "a brand from outside the area with no settings still isn't set up")
      assert.equal(r.noProfile.foreignProfile, false)
    })

    it("a brand shipping from outside the courier area keeps its own rates", () => {
      assert.equal(r.ghana.atCheckout, false)
      assert.deepEqual(r.ghana.services, ["standard", "express"])
      assert.equal(r.ghana.anyCourier, false)
    })

    it("couriers off: a brand without a pickup address keeps its own rates, and no setup is made for one with none", () => {
      assert.equal(r.off.atCheckout, false)
      assert.deepEqual(r.off.services, ["standard", "express"])
      assert.equal(r.off.noProfile, 503)
    })

    it("Studio says shoppers already get courier prices, and the address is for the rider", () => {
      const already = "Shoppers already get courier prices. Add your pickup address so a rider knows where to collect."
      assert.deepEqual(r.studio.noPickup, { readiness: "no_pickup", pricing: "stand_in", blocker: already })
      assert.deepEqual(r.studio.noProfile, { readiness: "no_profile", pricing: "stand_in", blocker: already })
      assert.equal(r.studio.unverified.readiness, "unverified")
      assert.equal(r.studio.unverified.pricing, "stand_in")
      assert.equal(r.studio.unverified.blocker, "Shoppers already get courier prices. Your pickup address isn't verified with Shipbubble yet: save it again so a rider knows where to collect.")
      assert.deepEqual(r.studio.ghana, { readiness: "no_pickup", pricing: "own_rates", blocker: "Shipbubble collects in NG only." })
    })

    it("removing the point: its brands move to Yard's own price by state at once", () => {
      assert.deepEqual(r.removed.keys, [COURIER_FALLBACK_KEY])
      assert.deepEqual(r.removed.standIn, { kind: "state", state: "Lagos" })
    })

    it("a bag of several brands is quoted at once", () => {
      assert.ok(r.bag.maxInFlight >= 2, `rates calls overlapped (${r.bag.maxInFlight} at once)`)
      assert.deepEqual(r.bag.keys, { b_oyin_atelier: ["c:gigl:gigl", "c:kwik:kwik"], b_orun_studio: ["c:gigl:gigl", "c:kwik:kwik"] })
    })

    it("one slow courier: that brand gets Yard's own price within the budget, the rest are live, and the late answer is held", () => {
      assert.ok(r.slow.ms < 2_800, `the bag took ${r.slow.ms} ms`)
      assert.deepEqual(r.slow.slowKeys, [COURIER_FALLBACK_KEY])
      assert.equal(r.slow.slowNote, COURIER_ESTIMATED)
      assert.deepEqual(r.slow.fastKeys, ["c:gigl:gigl", "c:kwik:kwik"])
      assert.deepEqual(r.slow.later, ["c:gigl:gigl", "c:kwik:kwik"], "the next check shows the courier's late answer")
    })

    it("one brand that isn't selling: unavailable with a reason, the rest of the bag priced", () => {
      assert.deepEqual(r.slow.hidden, { unavailable: true, reason: "This brand isn't selling right now.", options: 1, available: 0, name: "Lagos Static", token: true, courierAtCheckout: false })
      assert.deepEqual(r.reasons, ["This brand isn't selling right now.", "This brand hasn't set up delivery yet.", "We couldn't work out delivery for this brand right now. Try again in a moment."])
    })

    it("a courier brand whose price failed unexpectedly: 'ships by courier' with Retry, never 'doesn't ship to Nigeria'", () => {
      assert.deepEqual(r.broken, { unavailable: true, courierAtCheckout: true, reason: "We couldn't work out delivery for this brand right now. Try again in a moment.", othersPriced: true })
    })
  })
}

type Studio = { readiness: string | undefined; pricing: string | undefined; blocker: string | null }
type FlowResult = {
  pointCode: string
  noPickup: { keys: string[]; senders: string[]; standIn: unknown; fallbackStandIn: unknown; fallbackPrice: number | null; cartChoice: unknown; settingsRow: boolean }
  unverified: { keys: string[]; senders: string[]; standIn: unknown; ownCode: string | null }
  abuja: { ratesCalls: number; keys: string[]; prices: { sameState: number; otherState: number }; standIn: unknown; atCheckout: boolean; note: string | null }
  abujaRefused: { keys: string[]; reason: string | null; fallback: boolean }
  abujaPdp: { garki: number; surulere: number; unknown: number; priceFrom: boolean }
  legacy: { standIn: { atCheckout: boolean; services: string[]; courier: boolean; refusal: string | null; picked: string | null }; stateStandIn: { atCheckout: boolean; services: string[] }; ownAddressRefusal: string | null; website: { atCheckout: boolean; courier: boolean } }
  broken: { unavailable: boolean; courierAtCheckout: boolean; reason: string | null; othersPriced: boolean }
  noProfile: { before: boolean; profile: { originCountry: string; originCity: string } | null; keys: string[]; standIn: unknown; foreign: number | null; foreignProfile: boolean }
  ghana: { atCheckout: boolean; services: string[]; anyCourier: boolean }
  off: { atCheckout: boolean; services: string[]; noProfile: number | null }
  studio: { noPickup: Studio; noProfile: Studio; unverified: Studio; ghana: Studio }
  removed: { keys: string[]; standIn: unknown }
  bag: { maxInFlight: number; keys: Record<string, string[]> }
  slow: { ms: number; slowKeys: string[]; slowNote: string | null; fastKeys: string[]; later: string[]; hidden: { unavailable: boolean; reason: string | null; options: number; available: number; name: string; token: boolean; courierAtCheckout: boolean } }
  reasons: string[]
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = http.createServer()
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port
      s.close(() => resolve(p))
    })
  })

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function flow(): Promise<FlowResult> {
  const { startShipbubbleMock } = await import("../../../scripts/checks/shipbubble-mock.mjs")
  const ship = await startShipbubbleMock({ port: await freePort() })
  Object.assign(process.env, { YARD_SHIPPING_PROVIDER: "shipbubble", SHIPBUBBLE_API_KEY: "sb_sandbox_mock_0123456789abcdef", SHIPBUBBLE_API_BASE: ship.apiBase, YARD_ALLOW_HTTP: "1", YARD_COURIER_HANDLING_MINOR: "10000" })
  const { eq, inArray } = await import("drizzle-orm")
  const { db } = await import("../db")
  const { brands } = await import("../db/schema/brands")
  const { courierCityPoints, courierSettings } = await import("../db/schema/courier")
  const { shippingProfiles, shippingZones } = await import("../db/schema/shipping")
  const { HttpError } = await import("../http/errors")
  const { createStarterShipping, invalidateShippingCache } = await import("./profile")
  const { groupFailureReason, quoteBrand, quoteGroups } = await import("./quote")
  const { quoteGroup } = await import("../cart/pricing")
  const { getCourier } = await import("./providers")
  const { checkoutOption } = await import("./courier-fallback")
  const { legacyCourierRefusal } = await import("../http/client-protocol")
  const { courierSettingsDtoFor } = await import("./courier-settings")
  const { invalidateStandInPoints } = await import("./courier-quote")
  type Quote = Awaited<ReturnType<typeof quoteBrand>>

  const d = await db()
  let sb = getCourier()!
  // Yard's verified Lagos point (its state left empty: read from its city), and an Abuja point
  // that isn't verified, which never stands in.
  const pt = await sb.validateAddress({ name: "Yard Lagos", email: "ops@example.test", phone: "+2348000000001", address: "5 Point Road, Yaba", city: "Lagos", state: "Lagos", country: "NG" })
  const pointRow = { contactName: "Yard Ops", phone: "+2348000000001", email: "ops@example.test", country: "NG", provider: "shipbubble" }
  await d.insert(courierCityPoints).values([
    { id: "ccp_lagos", citySlug: "lagos", city: "Lagos", address: "5 Point Road, Yaba", state: "", providerAddressCode: pt.code, verifiedAt: new Date(), ...pointRow },
    { id: "ccp_abuja", citySlug: "abuja", city: "Abuja", address: "1 Point Close, Wuse", state: "FCT", providerAddressCode: null, verifiedAt: null, ...pointRow },
  ])

  const brand = (id: string, city: string, country = "NG", currency = "NGN") => ({ id, handle: id.replace(/_/g, "-"), name: id, city, citySlug: city.toLowerCase().replace(/[^a-z0-9]+/g, "-"), country, currency, categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
  await d.insert(brands).values([
    brand("b_si_nopick", "Yaba"),
    brand("b_si_unver", "Lagos"),
    brand("b_si_abuja", "Gwarinpa"),
    brand("b_si_noprof", "Ikeja"),
    brand("b_si_noprof2", "Lekki"),
    brand("b_si_noprof3", "Surulere"),
    brand("b_si_ghnoprof", "Accra", "GH", "GHS"),
    brand("b_si_gh", "Accra", "GH", "GHS"),
  ])
  for (const [id, city, country, currency] of [["b_si_nopick", "Yaba", "NG", "NGN"], ["b_si_unver", "Lagos", "NG", "NGN"], ["b_si_abuja", "Gwarinpa", "NG", "NGN"], ["b_si_gh", "Accra", "GH", "GHS"]] as const)
    await createStarterShipping({ id, country, city, currency }, { handling: [1, 2] })
  // The Ghana brand ships everywhere on its own rates.
  await d.update(shippingZones).set({ enabled: true }).where(eq(shippingZones.brandId, "b_si_gh"))
  // Saved, but Shipbubble never verified it (it was down).
  await d.insert(courierSettings).values({ brandId: "b_si_unver", contactName: "Unver Co", phone: "+2348000000003", email: "u@example.test", address: "7 Admiralty Way, Lekki", city: "Lekki", state: "Lagos", country: "NG", provider: null, providerAddressCode: null, verifiedAt: null })

  const now = Date.now()
  const product = (brandId: string) => ({ product: { id: `p_${brandId}`, brandId, price: 2_000_000, currency: "NGN", processingDays: undefined } as never, variantId: `v_${brandId}`, qty: 1 })
  // Coordinates given, so no map lookup is made for the address.
  const shopper = (line1: string, city: string, region: string) => ({ name: "Ada Obi", email: "ada@example.test", phone: "+2348011111111", line1, city, region, country: "NG" as const, lat: 6.5, lng: 3.37 })
  const surulere = shopper("12 Bode Thomas Street, Surulere", "Surulere", "Lagos")
  const garki = shopper("22 Gimbiya Street, Garki", "Garki", "FCT")
  const quote = (brandId: string, address: ReturnType<typeof shopper> | null) => quoteBrand({ brandId, lines: [product(brandId)], to: "NG", city: address?.city ?? null, currency: "NGN", now, address })
  const rateSenders = (from: number) => ship.state.requests.slice(from).filter((x: { path: string }) => x.path.endsWith("/shipping/fetch_rates")).map((x: { body: { sender_address_code: unknown } }) => String(x.body.sender_address_code))
  const keys = (q: Quote) => q.options.filter((o) => o.available && o.service !== "pickup").map((o) => o.key ?? o.service)
  const standInOf = (q: Quote) => [...q.courier.values()][0]?.standIn ?? null
  const status = async (p: Promise<unknown>) => p.then(() => null, (e) => (e instanceof HttpError ? e.status : -1))
  const studio = async (id: string) => {
    const x = await courierSettingsDtoFor(id)
    return { readiness: x.readiness, pricing: x.pricing, blocker: x.blocker }
  }

  // No pickup address.
  let n = ship.state.requests.length
  const noPick = await quote("b_si_nopick", surulere)
  const noPickSenders = rateSenders(n)
  const cartGroup = { brandId: "b_si_nopick", subtotalMinor: 2_000_000, lines: [{ variantId: "v_si", productId: "p_si", brandId: "b_si_nopick", title: "Tee", variantLabel: null, imagePath: null, qty: 1, available: 5, unitPrice: { amountMinor: 2_000_000, currency: "NGN" }, unitMinor: 2_000_000, lineMinor: 2_000_000, status: "ok" as const }] }
  const g = await quoteGroup(cartGroup, "NG", surulere.city, "NGN", now, surulere)
  const [noPickSettings] = await d.select({ id: courierSettings.brandId }).from(courierSettings).where(eq(courierSettings.brandId, "b_si_nopick"))

  // Unverified.
  n = ship.state.requests.length
  const unver = await quote("b_si_unver", surulere)
  const unverSenders = rateSenders(n)
  const [unverRow] = await d.select({ code: courierSettings.providerAddressCode }).from(courierSettings).where(eq(courierSettings.brandId, "b_si_unver"))

  // No verified point in the brand's state (Abuja's isn't verified).
  n = ship.state.requests.length
  const abujaSame = await quote("b_si_abuja", garki)
  const abujaOther = await quote("b_si_abuja", surulere)
  const abujaCalls = rateSenders(n).length
  const abujaNowhere = await quote("b_si_abuja", shopper("12 Nowhere Close, Garki", "Garki", "FCT"))
  const pdp = (city: string | null) => quoteBrand({ brandId: "b_si_abuja", lines: [product("b_si_abuja")], to: "NG", city, currency: "NGN", now, estimateOnly: true })
  const [pdpGarki, pdpSurulere, pdpUnknown] = [await pdp("Garki"), await pdp("Surulere"), await pdp(null)]

  // The shipped apps (X-Yard-Client: 1): a stand-in brand on its own rates.
  const legacyApp = { version: 1, legacyApp: true }
  const legacyGroup = await quoteGroup(cartGroup, "NG", surulere.city, "NGN", now, surulere, { legacyApp: true })
  const legacyPicked = checkoutOption(legacyGroup, { service: "standard" })
  const legacyAbuja = await quoteBrand({ brandId: "b_si_abuja", lines: [product("b_si_abuja")], to: "NG", city: garki.city, currency: "NGN", now, address: garki, legacyApp: true })

  // No shipping settings at all.
  const [before] = await d.select({ id: shippingProfiles.brandId }).from(shippingProfiles).where(eq(shippingProfiles.brandId, "b_si_noprof"))
  const noProf = await quote("b_si_noprof", surulere)
  const [made] = await d.select({ originCountry: shippingProfiles.originCountry, originCity: shippingProfiles.originCity }).from(shippingProfiles).where(eq(shippingProfiles.brandId, "b_si_noprof"))
  const foreign = await status(quote("b_si_ghnoprof", surulere))
  const [foreignProfile] = await d.select({ id: shippingProfiles.brandId }).from(shippingProfiles).where(eq(shippingProfiles.brandId, "b_si_ghnoprof"))

  // From Ghana.
  const gh = await quote("b_si_gh", surulere)

  // Studio's sentence.
  const studioResult = { noPickup: await studio("b_si_nopick"), noProfile: await studio("b_si_noprof2"), unverified: await studio("b_si_unver"), ghana: await studio("b_si_gh") }

  // Couriers off.
  process.env.YARD_SHIPPING_PROVIDER = "off"
  const off = await quote("b_si_nopick", shopper("3 Allen Avenue, Ikeja", "Ikeja", "Lagos"))
  const offNoProfile = await status(quote("b_si_noprof3", surulere))
  process.env.YARD_SHIPPING_PROVIDER = "shipbubble"
  // Back on: the courier is a new provider object (getCourier caches by its settings).
  sb = getCourier()!

  // A bag of sample brands (their pieces are in the bundled data): all listed, Orun with its own
  // verified address, Lagos Static's storefront unpublished.
  const sample = ["b_lagos_static", "b_oyin_atelier", "b_orun_studio"]
  await d.update(brands).set({ reviewStatus: "verified", founding: false, unpublishedAt: null }).where(inArray(brands.id, sample))
  await d.update(brands).set({ unpublishedAt: new Date() }).where(eq(brands.id, "b_lagos_static"))
  await d.delete(courierSettings).where(inArray(courierSettings.brandId, sample))
  const own = await sb.validateAddress({ name: "Orun Studio", email: "o@example.test", phone: "+2348000000004", address: "9 Awolowo Road, Ikoyi", city: "Ikoyi", state: "Lagos", country: "NG" })
  await d.insert(courierSettings).values({ brandId: "b_orun_studio", contactName: "Orun Studio", phone: "+2348000000004", email: "o@example.test", address: "9 Awolowo Road, Ikoyi", city: "Ikoyi", state: "Lagos", country: "NG", provider: "shipbubble", providerAddressCode: own.code, verifiedAt: new Date() })
  invalidateShippingCache()

  // Rates calls held a while, counted while in flight.
  const delays = new Map<string, number>()
  let inFlight = 0
  let maxInFlight = 0
  const orig = sb.quote.bind(sb)
  sb.quote = async (req) => {
    inFlight++
    maxInFlight = Math.max(maxInFlight, inFlight)
    try {
      await sleep(delays.get(String(req.senderCode)) ?? 0)
      return await orig(req)
    } finally {
      inFlight--
    }
  }
  const pieces = { b_lagos_static: ["p_static_moto_jacket", "p_static_moto_jacket_v0"], b_oyin_atelier: ["p_iseyin_sheer_blouse", "p_iseyin_sheer_blouse_v0"], b_orun_studio: ["p_igun_spiked_cuff", "p_igun_spiked_cuff_v0"] } as const
  const bagOf = (ids: (keyof typeof pieces)[], a: ReturnType<typeof shopper>, courierBudgetMs?: number) => {
    const { country: _c, ...address } = a
    void _c
    return quoteGroups({ to: "NG", city: a.city, currency: "NGN", groups: ids.map((id) => ({ brandId: id, lines: [{ productId: pieces[id][0], variantId: pieces[id][1], qty: 1 }] })), address }, { courierBudgetMs })
  }
  const groupKeys = (x: Awaited<ReturnType<typeof quoteGroups>>, id: string) => (x.groups.find((y) => y.brandId === id)?.options ?? []).filter((o) => o.available && o.service !== "pickup").map((o) => o.key ?? o.service)

  // Every rates call takes 300 ms: the two brands' calls overlap.
  delays.set(String(pt.code), 300).set(String(own.code), 300)
  const bag1 = await bagOf(["b_oyin_atelier", "b_orun_studio"], shopper("4 Herbert Macaulay Way, Yaba", "Yaba", "Lagos"))
  const bagMax = maxInFlight

  // The point's rates call takes 3 s, the budget is 1.5 s.
  delays.set(String(pt.code), 3_000).set(String(own.code), 0)
  const ikoyi = shopper("3 Awolowo Road, Ikoyi", "Ikoyi", "Lagos")
  const t0 = Date.now()
  const bag2 = await bagOf(["b_lagos_static", "b_oyin_atelier", "b_orun_studio"], ikoyi, 1_500)
  const ms = Date.now() - t0
  // A brand with its own verified address stays a courier brand for the shipped apps.
  const orunGroup = { ...cartGroup, brandId: "b_orun_studio", lines: cartGroup.lines.map((l) => ({ ...l, brandId: "b_orun_studio" })) }
  const legacyOrun = await quoteGroup(orunGroup, "NG", ikoyi.city, "NGN", now, ikoyi, { legacyApp: true })
  const slowGroup = bag2.groups.find((y) => y.brandId === "b_oyin_atelier")
  const hidden = bag2.groups.find((y) => y.brandId === "b_lagos_static")!
  // The late answer lands and is held: the next check reuses it.
  await sleep(2_500)
  delays.set(String(pt.code), 0)
  const bag3 = await bagOf(["b_oyin_atelier"], ikoyi, 1_500)
  sb.quote = orig

  // A courier brand whose price fails unexpectedly (its settings name a currency Yard doesn't know).
  await d.update(shippingProfiles).set({ currency: "XYZ" }).where(eq(shippingProfiles.brandId, "b_oyin_atelier"))
  invalidateShippingCache()
  const bag4 = await bagOf(["b_oyin_atelier", "b_orun_studio"], ikoyi)
  const broken = bag4.groups.find((y) => y.brandId === "b_oyin_atelier")!
  await d.update(shippingProfiles).set({ currency: "NGN" }).where(eq(shippingProfiles.brandId, "b_oyin_atelier"))
  invalidateShippingCache()

  // Removing the Lagos point: its brands are priced by state at once.
  await d.delete(courierCityPoints).where(eq(courierCityPoints.id, "ccp_lagos"))
  invalidateStandInPoints()
  const removed = await quote("b_si_nopick", shopper("8 Adeola Odeku Street, Victoria Island", "Victoria Island", "Lagos"))
  ship.close()

  const fb = noPick.courierFallback
  return {
    pointCode: String(pt.code),
    noPickup: { keys: keys(noPick), senders: noPickSenders, standIn: standInOf(noPick), fallbackStandIn: fb?.courier.standIn ?? null, fallbackPrice: fb?.option.price.amount ?? null, cartChoice: Object.values(g.courier ?? {})[0]?.standIn ?? null, settingsRow: !!noPickSettings },
    unverified: { keys: keys(unver), senders: unverSenders, standIn: standInOf(unver), ownCode: unverRow?.code ?? null },
    abujaPdp: { garki: pdpGarki.options[0]?.price.amount ?? 0, surulere: pdpSurulere.options[0]?.price.amount ?? 0, unknown: pdpUnknown.options[0]?.price.amount ?? 0, priceFrom: !!pdpGarki.options[0]?.priceFrom },
    abujaRefused: { keys: keys(abujaNowhere), reason: abujaNowhere.reason ?? null, fallback: !!abujaNowhere.courierFallback },
    legacy: {
      standIn: { atCheckout: !!legacyGroup.courier || !!legacyGroup.courierPending, services: legacyGroup.options.filter((o) => o.available).map((o) => o.service), courier: !!legacyGroup.courier, refusal: legacyCourierRefusal(legacyApp, legacyGroup, { service: "standard" }), picked: legacyPicked?.option.key ?? null },
      stateStandIn: { atCheckout: legacyAbuja.courierAtCheckout, services: legacyAbuja.options.filter((o) => o.available).map((o) => o.service) },
      ownAddressRefusal: legacyCourierRefusal(legacyApp, legacyOrun, { service: "standard" }),
      website: { atCheckout: noPick.courierAtCheckout, courier: noPick.courier.size > 0 },
    },
    broken: { unavailable: broken.unavailable, courierAtCheckout: !!broken.courierAtCheckout, reason: broken.reason ?? null, othersPriced: groupKeys(bag4, "b_orun_studio").length > 0 },
    abuja: { ratesCalls: abujaCalls, keys: keys(abujaSame), prices: { sameState: abujaSame.options[0]?.price.amount ?? 0, otherState: abujaOther.options[0]?.price.amount ?? 0 }, standIn: standInOf(abujaSame), atCheckout: abujaSame.courierAtCheckout, note: abujaSame.courierNote ?? null },
    noProfile: { before: !!before, profile: made ?? null, keys: keys(noProf), standIn: standInOf(noProf), foreign, foreignProfile: !!foreignProfile },
    ghana: { atCheckout: gh.courierAtCheckout, services: gh.options.filter((o) => o.available).map((o) => o.service), anyCourier: gh.courier.size > 0 },
    off: { atCheckout: off.courierAtCheckout, services: off.options.filter((o) => o.available).map((o) => o.service), noProfile: offNoProfile },
    studio: studioResult,
    removed: { keys: keys(removed), standIn: standInOf(removed) },
    bag: { maxInFlight: bagMax, keys: { b_oyin_atelier: groupKeys(bag1, "b_oyin_atelier"), b_orun_studio: groupKeys(bag1, "b_orun_studio") } },
    slow: {
      ms,
      slowKeys: groupKeys(bag2, "b_oyin_atelier"),
      slowNote: slowGroup?.courierNote ?? null,
      fastKeys: groupKeys(bag2, "b_orun_studio"),
      later: groupKeys(bag3, "b_oyin_atelier"),
      hidden: { unavailable: hidden.unavailable, reason: hidden.reason ?? null, options: hidden.options.length, available: hidden.options.filter((o) => o.available).length, name: hidden.brand.name, token: hidden.quoteToken.startsWith("q1."), courierAtCheckout: !!hidden.courierAtCheckout },
    },
    reasons: [groupFailureReason(new HttpError(404, "not_found", "x")), groupFailureReason(new HttpError(503, "not_configured", "x")), groupFailureReason(new Error("boom"))],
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
