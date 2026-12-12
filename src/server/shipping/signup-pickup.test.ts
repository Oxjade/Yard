import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { onboardingStepSchemas } from "../catalog/contracts"
import { customZoneDelivers, zoneDelivers, type ZoneForm } from "../../components/studio/shipping/model"
import { courierAddressLine } from "./address-line"
import { applicationPickup, DEFAULT_PICKUP_PARCEL } from "./application-pickup"

/*
 * Zero delivery setup for sellers (docs/SHIPPING.md › Owner setup, What shoppers, brands and Admin
 * see): the sign-up's Delivery step has nothing to choose and older drafts still pass; the
 * application's business address becomes the pickup address when Yard approves the brand, never
 * blocking the approval; a new address the courier service refuses (or can't check) never replaces
 * a verified one; and Studio lets only zones that reach Nigeria be switched on. The database part
 * runs on a real throwaway database against the LOCAL Shipbubble mock, in a child under the
 * react-server condition because it is server-only. Nothing here talks to Shipbubble.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.SIGNUP_PICKUP_CHILD

const application = (business: Record<string, unknown>, name = "Ada Obi") => ({
  account: { name, email: "ada@example.test" },
  business: { country: "NG", city: "Yaba", address: "12 Herbert Macaulay Way", currency: "NGN", sellerType: "individual", legalName: "", contactEmail: "studio@example.test", phone: "+234 803 123 4567", ...business },
})

if (!CHILD) {
  describe("the application's pickup address (pure)", () => {
    it("street line, city, phone, email and the applicant's name; the state read from the city; Yard's default parcel", () => {
      const r = applicationPickup(application({}), ["NG"])
      assert.ok("body" in r)
      assert.deepEqual(r.body, { contactName: "Ada Obi", email: "studio@example.test", phone: "+234 803 123 4567", address: "12 Herbert Macaulay Way", city: "Yaba", state: "Lagos", country: "NG", ...DEFAULT_PICKUP_PARCEL })
      // The line Shipbubble checks: street, city, state and country (courierAddressLine, as for every save).
      assert.equal(courierAddressLine(r.body), "12 Herbert Macaulay Way, Yaba, Lagos, Nigeria")
    })
    it("the state from 'City, State', an Abuja area, or the street line when the city says nothing", () => {
      const state = (business: Record<string, unknown>) => {
        const r = applicationPickup(application(business), ["NG"])
        return "body" in r ? (r.body.state ?? null) : r.skip
      }
      assert.equal(state({ city: "Ikeja, Lagos" }), "Lagos")
      assert.equal(state({ city: "Gwarinpa" }), "Federal Capital Territory")
      assert.equal(state({ city: "Springfield", address: "4 Allen Avenue, Ikeja" }), "Lagos")
      assert.equal(state({ city: "Springfield", address: "4 Somewhere Road" }), null, "never guessed")
    })
    it("no street line (it's optional at sign-up), or one too short to find: no pickup address", () => {
      assert.deepEqual(applicationPickup(application({ address: "" }), ["NG"]), { skip: "no_address" })
      assert.deepEqual(applicationPickup(application({ address: "Yaba" }), ["NG"]), { skip: "no_address" })
      assert.deepEqual(applicationPickup({}, ["NG"]), { skip: "outside_area" })
    })
    it("a brand outside the courier area: none", () => {
      assert.deepEqual(applicationPickup(application({ country: "GH", city: "Accra" }), ["NG"]), { skip: "outside_area" })
    })
    it("a name or email the pickup form would refuse is left out (the owner's fill the gap); a bad phone gives none", () => {
      const r = applicationPickup(application({ contactEmail: "not-an-email" }), ["NG"])
      assert.ok("body" in r)
      assert.equal(r.body.email, undefined)
      assert.equal(r.body.contactName, undefined)
      const bad = applicationPickup(application({ phone: "call me" }), ["NG"])
      assert.ok("skip" in bad && bad.skip === "invalid")
      assert.deepEqual(bad.issues, ["phone"])
    })
  })

  describe("the sign-up's Delivery step: nothing to choose, older drafts pass", () => {
    const payments = { method: "bank", holder: "Ada Obi", bankName: "GTBank", accountLast4: "1234", processingMin: 1, processingMax: 3, returnsDays: 14 }
    it("whatever an older web draft or app build sends, courier delivery is stored", () => {
      for (const delivery of [["domestic"], ["regional", "international"], ["pickup"], [], undefined]) {
        const r = onboardingStepSchemas.payments.safeParse({ ...payments, ...(delivery ? { delivery } : {}) })
        assert.ok(r.success, JSON.stringify(delivery))
        assert.deepEqual(r.data.delivery, ["domestic"])
      }
    })
    it("anything else is still refused", () => {
      assert.equal(onboardingStepSchemas.payments.safeParse({ ...payments, delivery: ["teleport"] }).success, false)
    })
  })

  describe("Studio zones: only a zone that reaches where Yard delivers can be switched on", () => {
    const zone = (kind: ZoneForm["kind"], countries: string[], enabled = false): ZoneForm => ({ key: kind, name: kind, kind, countries, enabled, methods: [] })
    const ng = [zone("domestic", ["NG"], true), zone("regional", ["GH"]), zone("international", ["*"])]
    it("a brand shipping from Nigeria: Domestic only; Regional and International (and new custom zones) reach nobody", () => {
      assert.deepEqual(ng.map((_, i) => zoneDelivers(ng, i, ["NG"])), [true, false, false])
      assert.equal(customZoneDelivers(ng, ["NG"]), false)
    })
    it("Domestic switched off still covers Nigeria, so International can't take it", () => {
      const off = [zone("domestic", ["NG"]), zone("international", ["*"], true)]
      assert.deepEqual(off.map((_, i) => zoneDelivers(off, i, ["NG"])), [true, false])
    })
    it("a brand shipping from Ghana reaches Nigeria through its Regional zone", () => {
      const gh = [zone("domestic", ["GH"], true), zone("regional", ["NG", "CI"]), zone("international", ["*"])]
      assert.deepEqual(gh.map((_, i) => zoneDelivers(gh, i, ["NG"])), [false, true, false])
    })
    it("a wider delivery area opens the zones (and custom zones) that reach it", () => {
      assert.deepEqual(ng.map((_, i) => zoneDelivers(ng, i, ["NG", "GH"])), [true, true, false])
      assert.equal(customZoneDelivers(ng, ["NG", "KE"]), true)
    })
  })

  describe("on a real database, against the local Shipbubble mock", () => {
    let r: FlowResult
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-signup-pickup-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, SIGNUP_PICKUP_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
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

    it("approval saves the application's address as the brand's own pickup address, verified with Shipbubble", () => {
      assert.equal(r.approved.status, "approved")
      assert.deepEqual(r.approved.row, {
        source: "brand",
        verified: true,
        address: "12 Herbert Macaulay Way",
        city: "Yaba",
        state: "Lagos",
        phone: "+234 803 123 4567",
        email: "studio@example.test",
        contactName: "Ada Obi",
        formattedAddress: "12 Herbert Macaulay Way, Yaba, Lagos, Nigeria",
        parcelWeightGrams: 500,
        updatedBy: "u_su_a1",
      })
      assert.equal(r.approved.readiness, "ready", "live courier prices from the brand's own address, no seller step")
      assert.deepEqual(r.approved.audit, { actorKind: "system", via: "signup", onboardingId: "onb_su_1" })
      assert.deepEqual(r.approved.zones, [
        ["Domestic", true],
        ["Regional", false],
        ["International", false],
      ])
    })

    it("a brand approved outside Nigeria starts with the zone that reaches Nigeria switched on (Regional from Accra, International from London)", () => {
      assert.deepEqual(r.starterAbroad.gh, [
        ["Domestic", false],
        ["Regional", true],
        ["International", false],
      ])
      assert.deepEqual(r.starterAbroad.gb, [
        ["Domestic", false],
        ["Regional", false],
        ["International", true],
      ])
    })

    it("a refused application address with Yard's point in its city: approved, on the point (a rider can be booked at once), the refused address not saved over it", () => {
      assert.equal(r.refused.status, "approved")
      assert.deepEqual(r.refused.row, { source: "city_default", verified: true, address: "1 Point Road, Yaba" })
      assert.equal(r.refused.readiness, "city_default")
      assert.equal(r.refused.pricing, "live")
    })

    it("a refused application address with no point in its city: saved unverified for the brand to confirm (shoppers are priced from a stand-in)", () => {
      assert.equal(r.refusedNoPoint.status, "approved")
      assert.deepEqual(r.refusedNoPoint.row, { source: "brand", verified: false, address: "1 Nowhere Close" })
      assert.equal(r.refusedNoPoint.readiness, "unverified")
      assert.equal(r.refusedNoPoint.pricing, "stand_in")
    })

    it("no street line in the application: nothing saved from it, Yard's city point applies as before", () => {
      assert.equal(r.noStreet.status, "approved")
      assert.equal(r.noStreet.source, "city_default")
      assert.equal(r.noStreet.fromApplication, null)
    })

    it("never over an address the brand already has", () => {
      assert.equal(r.hasAddress.result, "has_address")
      assert.equal(r.hasAddress.address, "9 Kept Street, Ikeja")
    })

    it("a refused new address over a verified one: the verified address and code stay, the parcel is saved, the notice says so", () => {
      assert.equal(r.keptRefused.kept, true)
      assert.equal(r.keptRefused.verified, false)
      assert.match(r.keptRefused.notice ?? "", /^The new address isn't confirmed yet, so couriers still collect from your verified address \(5 Allen Avenue, Ikeja, Lagos, Nigeria\)\. Shipbubble couldn't confirm this address yet/)
      assert.deepEqual(r.keptRefused.row, { address: "5 Allen Avenue", sameCode: true, verified: true, parcelWeightGrams: 1500, source: "brand" })
      assert.deepEqual(r.keptRefused.audit, { kept: true, refused: ["address"], parcelSaved: true })
      assert.equal(r.keptRefused.readiness, "ready")
    })

    it("over Yard's city point: the point stays and the notice names it", () => {
      assert.equal(r.keptPoint.kept, true)
      assert.match(r.keptPoint.notice ?? "", /^The new address isn't confirmed yet, so couriers still collect from Yard's Lagos pickup point\./)
      assert.equal(r.keptPoint.source, "city_default")
      assert.equal(r.keptPoint.readiness, "city_default")
    })

    it("no verified address yet: a refused address is saved unverified with a notice, as before", () => {
      assert.equal(r.firstRefused.kept, false)
      assert.match(r.firstRefused.notice ?? "", /^Saved\. Shipbubble couldn't confirm this address yet/)
      assert.deepEqual(r.firstRefused.row, { address: "3 Nowhere Lane", verified: false })
    })

    it("Shipbubble down: a verified address stays (the notice says to save again); a brand with none is saved unverified; approval goes ahead on Yard's city point", () => {
      assert.equal(r.down.kept.kept, true)
      assert.match(r.down.kept.notice ?? "", /^The new address isn't confirmed yet, so couriers still collect from your verified address .*Shipbubble couldn't be reached to confirm it\. Save again in a few minutes\.$/)
      assert.equal(r.down.kept.address, "5 Allen Avenue", "not downgraded to the unchecked address")
      assert.equal(r.down.kept.verified, true)
      assert.equal(r.down.direct, "unverified")
      assert.equal(r.down.approval.status, "approved")
      assert.deepEqual(r.down.approval.row, { source: "city_default", verified: true })
    })
  })
}

type Row = Record<string, unknown>
type FlowResult = {
  approved: { status: string; row: Row | null; readiness: string | undefined; audit: { actorKind: string; via: unknown; onboardingId: unknown } | null; zones: [string, boolean][] }
  refused: { status: string; row: Row | null; readiness: string | undefined; pricing: string | undefined }
  refusedNoPoint: { status: string; row: Row | null; readiness: string | undefined; pricing: string | undefined }
  noStreet: { status: string; source: string | null; fromApplication: unknown }
  hasAddress: { result: string; address: string | null }
  keptRefused: { kept: boolean; verified: boolean; notice: string | null; row: Row | null; audit: Row | null; readiness: string | undefined }
  keptPoint: { kept: boolean; notice: string | null; source: string | null; readiness: string | undefined }
  firstRefused: { kept: boolean; notice: string | null; row: Row | null }
  down: { kept: { kept: boolean; notice: string | null; address: string | null; verified: boolean }; direct: string; approval: { status: string; row: Row | null } }
  starterAbroad: { gh: [string, boolean][]; gb: [string, boolean][] }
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
  Object.assign(process.env, { YARD_SHIPPING_PROVIDER: "shipbubble", SHIPBUBBLE_API_KEY: "sb_sandbox_mock_0123456789abcdef", SHIPBUBBLE_API_BASE: ship.apiBase, YARD_ALLOW_HTTP: "1" })
  const { and, asc, eq } = await import("drizzle-orm")
  const { db } = await import("../db")
  const { brands } = await import("../db/schema/brands")
  const { users, adminMembers } = await import("../db/schema/people")
  const { brandOnboardings } = await import("../db/schema/catalog")
  const { shippingProfiles, shippingZones } = await import("../db/schema/shipping")
  const { courierCityPoints, courierSettings } = await import("../db/schema/courier")
  const { auditLog } = await import("../db/schema/platform")
  const { reviewOnboarding } = await import("../catalog/onboarding")
  const { createStarterShipping } = await import("./profile")
  const { courierSettingsDtoFor, PICKUP_FROM_APPLICATION_ACTION, savePickupFor, savePickupFromApplication } = await import("./courier-settings")

  const d = await db()
  const admin = { kind: "admin", sessionId: "s1", userId: "u_su_admin", name: "Ola", role: "owner", permissions: [], demo: false } as unknown as Parameters<typeof reviewOnboarding>[0]
  await d.insert(users).values([
    { id: "u_su_admin", kind: "admin", name: "Ola", email: "ola@example.test" },
    ...["a1", "a2", "a3", "a4", "a5", "a6"].map((x) => ({ id: `u_su_${x}`, kind: "shopper", name: "Ada Obi", email: `${x}@example.test` })),
  ])
  await d.insert(adminMembers).values({ userId: "u_su_admin", role: "owner" })
  const brand = (id: string, name: string, extra: Partial<typeof brands.$inferInsert> = {}) => ({ id, handle: id.replace(/_/g, "-"), name, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true, ...extra })
  const applying = { reviewStatus: "pending_review", verified: false }
  await d.insert(brands).values([
    brand("b_su_own", "Own Co"),
    brand("b_su_point", "Point Co"),
    brand("b_su_new", "New Co"),
    brand("b_su_has", "Has Co"),
    brand("b_su_down", "Down Co"),
    brand("b_su_app1", "Signup One", applying),
    brand("b_su_app2", "Signup Two", applying),
    brand("b_su_app3", "Signup Three", applying),
    brand("b_su_app5", "Signup Five", applying),
    brand("b_su_gh", "Accra Co", { city: "Accra", citySlug: "accra", country: "GH", currency: "GHS", timeZone: "Africa/Accra" }),
    brand("b_su_gb", "London Co", { city: "London", citySlug: "london", country: "GB", currency: "GBP", timeZone: "Europe/London" }),
    brand("b_su_app6", "Signup Six", { ...applying, city: "Ibadan", citySlug: "ibadan" }),
  ])
  await d.insert(shippingProfiles).values(["b_su_own", "b_su_point", "b_su_new", "b_su_has", "b_su_down"].map((brandId) => ({ brandId, originCountry: "NG", originCity: "Lagos", timeZone: "Africa/Lagos", handlingMin: 1, handlingMax: 2, currency: "NGN" })))

  // Yard's verified Lagos point, and one brand already on it.
  const sb = (await import("./providers")).getCourier()!
  const pointCode = await sb.validateAddress({ name: "Yard Lagos", email: "lagos@example.test", phone: "+2348000000009", address: "1 Point Road, Yaba, Lagos, Nigeria", city: "Lagos", state: "Lagos", country: "NG" })
  await d.insert(courierCityPoints).values({ id: "cp_su_lagos", citySlug: "lagos", city: "Lagos", contactName: "Yard Lagos", phone: "+2348000000009", email: "lagos@example.test", address: "1 Point Road, Yaba", state: "Lagos", country: "NG", provider: "shipbubble", providerAddressCode: pointCode.code, formattedAddress: "1 Point Road, Yaba, Lagos, Nigeria", verifiedAt: new Date() })
  const ownCode = await sb.validateAddress({ name: "Own Co", email: "own@example.test", phone: "+2348000000001", address: "5 Allen Avenue, Ikeja, Lagos, Nigeria", city: "Ikeja", state: "Lagos", country: "NG" })
  await d.insert(courierSettings).values([
    { brandId: "b_su_own", contactName: "Own Co", phone: "+2348000000001", email: "own@example.test", address: "5 Allen Avenue", city: "Ikeja", state: "Lagos", country: "NG", provider: "shipbubble", providerAddressCode: ownCode.code, formattedAddress: "5 Allen Avenue, Ikeja, Lagos, Nigeria", verifiedAt: new Date(), source: "brand" },
    { brandId: "b_su_point", contactName: "Yard Lagos", phone: "+2348000000009", email: "lagos@example.test", address: "1 Point Road, Yaba", city: "Lagos", state: "Lagos", country: "NG", provider: "shipbubble", providerAddressCode: pointCode.code, formattedAddress: "1 Point Road, Yaba, Lagos, Nigeria", verifiedAt: new Date(), source: "city_default", cityPointId: "cp_su_lagos" },
    { brandId: "b_su_has", contactName: "Has Co", phone: "+2348000000002", email: "has@example.test", address: "9 Kept Street, Ikeja", city: "Ikeja", state: "Lagos", country: "NG" },
  ])

  const settings = async (brandId: string) => (await d.select().from(courierSettings).where(eq(courierSettings.brandId, brandId)))[0] ?? null
  // The approval saves the address after commit, in the background: wait for it (a few seconds at most).
  const settled = async (brandId: string, done: (row: Awaited<ReturnType<typeof settings>>) => boolean) => {
    for (let i = 0; i < 100; i++) {
      const row = await settings(brandId)
      if (done(row)) return row
      await new Promise((res) => setTimeout(res, 100))
    }
    return settings(brandId)
  }
  const submit = async (id: string, userId: string, brandId: string, data: unknown) => {
    await d.insert(brandOnboardings).values({ id, userId, status: "submitted", currentStep: "publish", completedSteps: ["account", "brand", "storefront", "business", "product", "payments"], data: data as Record<string, unknown>, revision: 3, brandId, submittedAt: new Date() })
    return (await reviewOnboarding(admin, { onboardingId: id, decision: "approve" })).status
  }
  const fromApplication = async (brandId: string) => {
    const [a] = await d.select().from(auditLog).where(and(eq(auditLog.subjectId, brandId), eq(auditLog.action, PICKUP_FROM_APPLICATION_ACTION)))
    return a ? { actorKind: a.actorKind, via: (a.meta as Row).via, onboardingId: (a.meta as Row).onboardingId } : null
  }

  // 1. Approval with a good business address.
  const s1 = await submit("onb_su_1", "u_su_a1", "b_su_app1", application({}))
  const row1 = await settled("b_su_app1", (x) => !!x)
  const zones1 = await d.select({ name: shippingZones.name, enabled: shippingZones.enabled }).from(shippingZones).where(eq(shippingZones.brandId, "b_su_app1")).orderBy(asc(shippingZones.position))
  const approved: FlowResult["approved"] = {
    status: s1,
    row: row1 && { source: row1.source, verified: !!row1.verifiedAt && !!row1.providerAddressCode, address: row1.address, city: row1.city, state: row1.state, phone: row1.phone, email: row1.email, contactName: row1.contactName, formattedAddress: row1.formattedAddress, parcelWeightGrams: row1.parcelWeightGrams, updatedBy: row1.updatedBy },
    readiness: (await courierSettingsDtoFor("b_su_app1")).readiness,
    audit: await fromApplication("b_su_app1"),
    zones: zones1.map((z) => [z.name, z.enabled]),
  }

  // 1b. The starting zones of brands shipping from Ghana and from the UK.
  const starterZones = async (id: string, country: string, city: string, currency: string) => {
    await createStarterShipping({ id, country, city, currency }, { handling: [1, 3] })
    const rows = await d.select({ name: shippingZones.name, enabled: shippingZones.enabled }).from(shippingZones).where(eq(shippingZones.brandId, id)).orderBy(asc(shippingZones.position))
    return rows.map((z): [string, boolean] => [z.name, z.enabled])
  }
  const starterAbroad = { gh: await starterZones("b_su_gh", "GH", "Accra", "GHS"), gb: await starterZones("b_su_gb", "GB", "London", "GBP") }

  // 2. Approval with an address Shipbubble refuses.
  const s2 = await submit("onb_su_2", "u_su_a2", "b_su_app2", application({ address: "1 Nowhere Close" }))
  const row2 = await settled("b_su_app2", (x) => !!x)
  const dto2 = await courierSettingsDtoFor("b_su_app2")
  const refused: FlowResult["refused"] = { status: s2, row: row2 && { source: row2.source, verified: !!row2.verifiedAt, address: row2.address }, readiness: dto2.readiness, pricing: dto2.pricing }

  // 2b. The same in a city Yard has no point for.
  const s6 = await submit("onb_su_6", "u_su_a6", "b_su_app6", application({ address: "1 Nowhere Close", city: "Ibadan" }))
  const row6 = await settled("b_su_app6", (x) => !!x)
  const dto6 = await courierSettingsDtoFor("b_su_app6")
  const refusedNoPoint: FlowResult["refusedNoPoint"] = { status: s6, row: row6 && { source: row6.source, verified: !!row6.verifiedAt, address: row6.address }, readiness: dto6.readiness, pricing: dto6.pricing }

  // 3. Approval with no street line: Yard's Lagos point, as before.
  const s3 = await submit("onb_su_3", "u_su_a3", "b_su_app3", application({ address: "" }))
  const row3 = await settled("b_su_app3", (x) => !!x)
  const noStreet = { status: s3, source: row3?.source ?? null, fromApplication: await fromApplication("b_su_app3") }

  // 4. A brand that already has an address.
  const hasAddress = { result: await savePickupFromApplication("b_su_has", application({}), { applicantId: "u_su_a4", onboardingId: "onb_su_4", approvedBy: "u_su_admin" }), address: (await settings("b_su_has"))?.address ?? null }

  // 5. A refused new address over a verified one (Studio's save), with a new parcel.
  const studio = { userId: null, audit: { kind: "brand" as const, id: null, name: "Owner" }, action: "shipping.courier_pickup_saved", via: "studio" as const }
  const body = { contactName: "Own Co", phone: "+2348000000001", email: "own@example.test", address: "7 Nowhere Street", city: "Ikeja", state: "Lagos", country: "NG", parcelWeightGrams: 1500, parcelLengthCm: 30, parcelWidthCm: 25, parcelHeightCm: 10 }
  const k1 = await savePickupFor({ id: "b_su_own", name: "Own Co" }, body, null, studio)
  const own = await settings("b_su_own")
  const audits = await d.select().from(auditLog).where(and(eq(auditLog.subjectId, "b_su_own"), eq(auditLog.action, "shipping.courier_pickup_saved")))
  const keptAudit = audits.map((a) => a.meta as Row).find((m) => m.kept)
  const keptRefused: FlowResult["keptRefused"] = {
    ...k1,
    row: own && { address: own.address, sameCode: own.providerAddressCode === ownCode.code, verified: !!own.verifiedAt, parcelWeightGrams: own.parcelWeightGrams, source: own.source },
    audit: keptAudit ? { kept: keptAudit.kept, refused: keptAudit.refused, parcelSaved: keptAudit.parcelSaved } : null,
    readiness: (await courierSettingsDtoFor("b_su_own")).readiness,
  }

  // 6. Over Yard's city point.
  const k2 = await savePickupFor({ id: "b_su_point", name: "Point Co" }, { ...body, address: "8 Nowhere Street" }, null, studio)
  const keptPoint = { kept: k2.kept, notice: k2.notice, source: (await settings("b_su_point"))?.source ?? null, readiness: (await courierSettingsDtoFor("b_su_point")).readiness }

  // 7. No verified address yet: saved unverified, as before.
  const k3 = await savePickupFor({ id: "b_su_new", name: "New Co" }, { ...body, address: "3 Nowhere Lane" }, null, studio)
  const newRow = await settings("b_su_new")
  const firstRefused = { kept: k3.kept, notice: k3.notice, row: newRow && { address: newRow.address, verified: !!newRow.verifiedAt } }

  // 8. Shipbubble down.
  await ship.close()
  await new Promise((res) => setTimeout(res, 50))
  const k4 = await savePickupFor({ id: "b_su_own", name: "Own Co" }, { ...body, address: "10 Awolowo Road" }, null, studio)
  const ownAfter = await settings("b_su_own")
  const direct = await savePickupFromApplication("b_su_down", application({}), { applicantId: null, onboardingId: "onb_su_x", approvedBy: "u_su_admin" })
  const s5 = await submit("onb_su_5", "u_su_a5", "b_su_app5", application({}))
  const row5 = await settled("b_su_app5", (x) => !!x)

  return {
    approved,
    refused,
    refusedNoPoint,
    noStreet,
    hasAddress,
    keptRefused,
    keptPoint,
    firstRefused,
    down: {
      kept: { kept: k4.kept, notice: k4.notice, address: ownAfter?.address ?? null, verified: !!ownAfter?.verifiedAt && !!ownAfter.providerAddressCode },
      direct,
      approval: { status: s5, row: row5 && { source: row5.source, verified: !!row5.verifiedAt } },
    },
    starterAbroad,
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
