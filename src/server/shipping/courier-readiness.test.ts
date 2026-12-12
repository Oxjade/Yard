import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { courierReadiness, pickupActionFor, PICKUP_REMIND_COOLDOWN_MS, readinessSummary, yardRunsBrand, type ReadinessInput } from "../../lib/courier-readiness"

/*
 * Courier readiness (docs/SHIPPING.md › Courier readiness): the classification checkout, Studio's
 * banner and Admin › Delivery share; who may set a pickup address or remind an owner from Admin; and
 * the admin paths end to end on a real throwaway database against the LOCAL Shipbubble mock
 * (scripts/checks/shipbubble-mock.mjs), in a child under the react-server condition because they are
 * server-only. Nothing here talks to Shipbubble.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.COURIER_READINESS_CHILD

if (!CHILD) {
  const verified = { provider: "shipbubble", providerAddressCode: "123", verifiedAt: new Date("2026-11-01T10:00:00Z"), country: "NG" }
  const base: ReadinessInput = { provider: "shipbubble", originCountries: ["NG"], originCountry: "NG", settings: verified }

  describe("courierReadiness: the one rule", () => {
    it("ready only with a provider, a shipping profile and an address verified by that provider, inside its area", () => {
      assert.equal(courierReadiness(base), "ready")
    })
    it("couriers off wins over everything", () => {
      assert.equal(courierReadiness({ ...base, provider: null }), "couriers_off")
      assert.equal(courierReadiness({ ...base, provider: null, settings: null, originCountry: null }), "couriers_off")
    })
    it("no shipping profile, then no pickup address", () => {
      assert.equal(courierReadiness({ ...base, originCountry: null }), "no_profile")
      assert.equal(courierReadiness({ ...base, settings: null }), "no_pickup")
    })
    it("not verified: no code, no date, or verified with another provider", () => {
      assert.equal(courierReadiness({ ...base, settings: { ...verified, providerAddressCode: null } }), "unverified")
      assert.equal(courierReadiness({ ...base, settings: { ...verified, verifiedAt: null } }), "unverified")
      assert.equal(courierReadiness({ ...base, settings: { ...verified, provider: "other" } }), "unverified")
      assert.equal(courierReadiness({ ...base, settings: { ...verified, provider: null } }), "unverified")
    })
    it("outside the provider's area: the brand's origin or the pickup country", () => {
      assert.equal(courierReadiness({ ...base, originCountry: "GH" }), "outside_area")
      assert.equal(courierReadiness({ ...base, settings: { ...verified, country: "GH" } }), "outside_area")
      // An unverified address outside the area reads as unverified first (courierBlocker's order).
      assert.equal(courierReadiness({ ...base, originCountry: "GH", settings: { ...verified, verifiedAt: null } }), "unverified")
    })
    it("the summary line", () => {
      assert.equal(readinessSummary([{ status: "ready" }, { status: "no_pickup" }, { status: "ready" }]).line, "2 of 3 brands use live courier prices")
      assert.equal(readinessSummary([{ status: "ready" }]).line, "1 of 1 brand uses live courier prices")
    })
  })

  describe("pickupActionFor: who may act from Admin", () => {
    const founding = { founding: true, claimStatus: "unclaimed", status: "no_pickup" as const }
    const claimed = { founding: true, claimStatus: "claimed", status: "unverified" as const }
    const ordinary = { founding: false, claimStatus: "none", status: "no_pickup" as const }
    it("Yard runs only an unclaimed founding brand", () => {
      assert.equal(yardRunsBrand(founding), true)
      assert.equal(yardRunsBrand(claimed), false)
      assert.equal(yardRunsBrand(ordinary), false)
    })
    it("nothing to do when ready, couriers are off or the brand ships from outside the area", () => {
      for (const status of ["ready", "couriers_off", "outside_area"] as const) {
        assert.deepEqual(pickupActionFor({ ...founding, status }, "owner"), { kind: "none" })
        assert.deepEqual(pickupActionFor({ ...ordinary, status }, "owner"), { kind: "none" })
      }
    })
    it("setting a founding brand's address needs brands.founding (the Owner role only)", () => {
      assert.deepEqual(pickupActionFor(founding, "owner"), { kind: "set" })
      for (const role of ["support", "trust_safety", "finance", "engineering", "ads_ops"] as const) {
        const a = pickupActionFor(founding, role)
        assert.equal(a.kind, "set")
        assert.match(a.disabledReason ?? "", /Owner/, role)
      }
      assert.match(pickupActionFor(founding, null).disabledReason ?? "", /Sign in/)
    })
    it("a brand with an owner is reminded, never set from Admin: brands.email (Owner, Trust & safety, Support)", () => {
      for (const b of [claimed, ordinary]) {
        assert.deepEqual(pickupActionFor(b, "owner"), { kind: "remind" })
        assert.deepEqual(pickupActionFor(b, "support"), { kind: "remind" })
        assert.deepEqual(pickupActionFor(b, "trust_safety"), { kind: "remind" })
        for (const role of ["finance", "engineering", "ads_ops"] as const) assert.ok(pickupActionFor(b, role).disabledReason, role)
      }
    })
    it("one reminder a day per brand", () => {
      const now = Date.parse("2026-12-01T12:00:00Z")
      const recent = pickupActionFor({ ...claimed, remindedAt: new Date(now - 3600_000).toISOString() }, "owner", now)
      assert.equal(recent.kind, "remind")
      assert.match(recent.disabledReason ?? "", /last 24 hours/)
      assert.equal(recent.kind === "remind" ? recent.nextAt : null, new Date(now - 3600_000 + PICKUP_REMIND_COOLDOWN_MS).toISOString())
      assert.deepEqual(pickupActionFor({ ...claimed, remindedAt: new Date(now - PICKUP_REMIND_COOLDOWN_MS - 1).toISOString() }, "owner", now), { kind: "remind" })
    })
  })

  describe("the admin paths on a real database, against the local Shipbubble mock", () => {
    let r: FlowResult
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-readiness-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, COURIER_READINESS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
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

    it("lists public brands only, each by the checkout rule", () => {
      assert.deepEqual(r.before, { b_rd_ready: "ready", b_rd_found: "no_pickup", b_rd_owned: "unverified", b_rd_noprof: "no_profile" })
      assert.equal(r.unlistedShown, false, "a founding brand that hasn't launched isn't public")
      assert.equal(r.studioBlocker, "Shoppers already get courier prices. Add your pickup address so a rider knows where to collect.", "Studio's sentence: its shoppers are priced from a stand-in meanwhile")
    })

    it("Yard saves a founding brand's pickup through Studio's save: verified with the provider, coordinates kept, audited as Yard", () => {
      assert.equal(r.save.verified, true)
      assert.equal(r.save.readiness, "ready")
      assert.equal(r.save.updatedBy, "u_rd_admin")
      assert.equal(r.save.hasPoint, true)
      assert.equal(r.save.audit?.actorKind, "admin")
      assert.equal(r.save.audit?.action, "shipping.courier_pickup_set_by_yard")
      assert.equal(r.save.after, "ready", "the list reads it at once")
    })

    it("a refused address over a verified one: the verified address stays, and a notice says the new one isn't confirmed", () => {
      assert.equal(r.refused.status, 200, "never an error over a working address")
      assert.equal(r.refused.verified, true, "still verified: riders still collect there")
      assert.match(r.refused.notice ?? "", /^The new address isn't confirmed yet, so couriers still collect from the brand's verified address/)
      assert.match(r.refused.notice ?? "", /couldn't confirm this address yet \(We could not validate this address\)/)
      assert.equal(r.refused.kept, true)
    })

    it("Yard sets an owned brand's pickup too, and the owner is told in Studio; an unclaimed one can't be reminded", () => {
      assert.equal(r.owned.read, 200)
      assert.equal(r.owned.readiness, "ready")
      assert.equal(r.owned.notified, 1)
      assert.equal(r.owned.href, "/studio/shipping#courier-pickup")
      assert.equal(r.owned.foundingNotified, 0, "nobody to tell on an unclaimed brand")
      assert.equal(r.foundingRemind, 403)
    })

    it("a brand with no shipping settings gets the starter setup from the address, so checkout quotes couriers at once", () => {
      assert.equal(r.noProfile.readiness, "ready")
      assert.deepEqual(r.noProfile.profile, { originCountry: "NG", originCity: "Lagos" })
      assert.equal(r.noProfile.listed, "ready")
    })

    it("Remind owner: a Studio notification and an email to the owners and admins, once a day per brand", () => {
      assert.equal(r.remind.emailed, 2, "owner and admin, not the fulfilment member")
      assert.deepEqual(r.remind.outbox.sort(), ["boss@example.test", "lead@example.test"])
      assert.equal(r.remind.notified, 1)
      assert.equal(r.remind.notificationHref, "/studio/shipping#courier-pickup")
      assert.equal(r.remind.audit, 1)
      assert.equal(r.remind.second, 429)
      assert.ok(r.remind.listed, "the list shows when it was reminded")
    })
  })
}

type FlowResult = {
  before: Record<string, string>
  unlistedShown: boolean
  studioBlocker: string | null
  save: { verified: boolean; readiness: string | undefined; updatedBy: string | null; hasPoint: boolean; audit: { actorKind: string; action: string } | null; after: string | undefined }
  refused: { status: number; notice: string | null; verified: boolean; kept?: boolean }
  owned: { read: number; readiness: string | undefined; notified: number; href: string | null; foundingNotified: number }
  noProfile: { readiness: string | undefined; profile: { originCountry: string; originCity: string } | null; listed: string | undefined }
  foundingRemind: number
  remind: { emailed: number; outbox: string[]; notified: number; notificationHref: string | null; audit: number; second: number; listed: boolean }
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
  const { and, eq } = await import("drizzle-orm")
  const { db } = await import("../db")
  const { brands, brandMembers } = await import("../db/schema/brands")
  const { users, adminMembers } = await import("../db/schema/people")
  const { shippingProfiles } = await import("../db/schema/shipping")
  const { courierSettings } = await import("../db/schema/courier")
  const { auditLog, notifications } = await import("../db/schema/platform")
  const { emailOutbox } = await import("../db/schema/engagement")
  const { HttpError } = await import("../http/errors")
  const { adminCourierReadiness, adminPickupSettings, adminSavePickup, remindPickup } = await import("./courier-readiness")
  const { courierSettingsDtoFor } = await import("./courier-settings")

  const d = await db()
  await d.insert(users).values([
    { id: "u_rd_admin", kind: "admin", name: "Ola", email: "ola@example.test" },
    { id: "u_rd_boss", kind: "brand_staff", name: "Boss", email: "boss@example.test" },
    { id: "u_rd_lead", kind: "brand_staff", name: "Lead", email: "lead@example.test" },
    { id: "u_rd_pack", kind: "brand_staff", name: "Packer", email: "pack@example.test" },
  ])
  await d.insert(adminMembers).values({ userId: "u_rd_admin", role: "owner" })
  const brand = (id: string, name: string, extra: Partial<typeof brands.$inferInsert> = {}) => ({ id, handle: id.replace(/_/g, "-"), name, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true, ...extra })
  const launched = new Date("2026-10-01T00:00:00Z")
  await d.insert(brands).values([
    brand("b_rd_ready", "Ready Co"),
    brand("b_rd_found", "Founding Co", { founding: true, claimStatus: "unclaimed", launchedAt: launched }),
    brand("b_rd_owned", "Owned Co", { founding: true, claimStatus: "claimed", launchedAt: launched }),
    brand("b_rd_noprof", "No Profile Co"),
    brand("b_rd_hidden", "Not Launched Co", { founding: true, claimStatus: "unclaimed" }),
  ])
  await d.insert(shippingProfiles).values(["b_rd_ready", "b_rd_found", "b_rd_owned", "b_rd_hidden"].map((brandId) => ({ brandId, originCountry: "NG", originCity: "Lagos", timeZone: "Africa/Lagos", handlingMin: 1, handlingMax: 2, currency: "NGN" })))
  await d.insert(brandMembers).values([
    { id: "bm_1", brandId: "b_rd_owned", userId: "u_rd_boss", role: "owner" },
    { id: "bm_2", brandId: "b_rd_owned", userId: "u_rd_lead", role: "admin" },
    { id: "bm_3", brandId: "b_rd_owned", userId: "u_rd_pack", role: "fulfilment" },
  ])
  const sb = (await import("./providers")).getCourier()!
  const code = await sb.validateAddress({ name: "Ready", email: "r@example.test", phone: "+2348000000000", address: "1 Allen Ave, Ikeja", city: "Lagos", state: "Lagos", country: "NG" })
  await d.insert(courierSettings).values([
    { brandId: "b_rd_ready", contactName: "Ready", phone: "+2348000000000", email: "r@example.test", address: "1 Allen Ave, Ikeja", city: "Lagos", state: "Lagos", country: "NG", provider: "shipbubble", providerAddressCode: code.code, verifiedAt: new Date() },
    { brandId: "b_rd_owned", contactName: "Owned", phone: "+2348000000001", email: "o@example.test", address: "2 Allen Ave, Ikeja", city: "Ikeja", state: "Lagos", country: "NG" },
  ])

  const status = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
      return 200
    } catch (e) {
      if (e instanceof HttpError) return e.status
      throw e
    }
  }
  const actor = { kind: "admin", sessionId: "s1", userId: "u_rd_admin", name: "Ola", role: "owner", permissions: [], demo: false } as unknown as Parameters<typeof adminSavePickup>[0]

  const list1 = await adminCourierReadiness()
  // The test database also holds the sample brands: only this test's own rows are compared.
  const before = Object.fromEntries(list1.brands.filter((b) => b.id.startsWith("b_rd_")).map((b) => [b.id, b.status]))
  const unlistedShown = list1.brands.some((b) => b.id === "b_rd_hidden")
  const studioBlocker = (await courierSettingsDtoFor("b_rd_found")).blocker

  const body = { contactName: "Yard Setup", phone: "+2348000000002", email: "setup@example.test", address: "12 Bode Thomas St, Surulere", city: "Lagos", state: "Lagos", country: "NG", parcelWeightGrams: 500, parcelLengthCm: 30, parcelWidthCm: 25, parcelHeightCm: 10, lat: 6.4969, lng: 3.3524 }
  const saved = await adminSavePickup(actor, "b_rd_found", body, null)
  const [row] = await d.select().from(courierSettings).where(eq(courierSettings.brandId, "b_rd_found"))
  const [audit] = await d.select().from(auditLog).where(and(eq(auditLog.subjectId, "b_rd_found"), eq(auditLog.action, "shipping.courier_pickup_set_by_yard")))
  const after = (await adminCourierReadiness()).brands.find((b) => b.id === "b_rd_found")?.status

  let refused: FlowResult["refused"] = { status: 0, notice: null, verified: false }
  try {
    const out = await adminSavePickup(actor, "b_rd_found", { ...body, address: "Somewhere nowhere road" }, null)
    refused = { status: 200, notice: out.notice ?? null, verified: !!out.settings?.verified }
  } catch (e) {
    if (e instanceof HttpError) refused = { status: e.status, notice: e.message, verified: false }
  }
  const [kept] = await d.select({ address: courierSettings.address }).from(courierSettings).where(eq(courierSettings.brandId, "b_rd_found"))
  refused = { ...refused, kept: kept.address === body.address }

  const foundingRemind = await status(() => remindPickup(actor, "b_rd_found", null))

  const rem = await remindPickup(actor, "b_rd_owned", null)
  const outbox = await d.select({ to: emailOutbox.toEmail }).from(emailOutbox).where(eq(emailOutbox.template, "brand_courier_pickup"))
  const notes = await d.select().from(notifications).where(and(eq(notifications.recipientKind, "brand"), eq(notifications.recipientId, "b_rd_owned")))
  const audits = await d.select().from(auditLog).where(and(eq(auditLog.subjectId, "b_rd_owned"), eq(auditLog.action, "shipping.courier_pickup_reminded")))
  const second = await status(() => remindPickup(actor, "b_rd_owned", null))
  const listed = !!(await adminCourierReadiness()).brands.find((b) => b.id === "b_rd_owned")?.remindedAt
  // Yard sets an owned brand's pickup too (after the reminder above, which needs it unready): the owner is told in Studio.
  const ownedRead = await status(() => adminPickupSettings("b_rd_owned"))
  const ownedSaved = await adminSavePickup(actor, "b_rd_owned", body, null)
  const ownedNotes = await d.select().from(notifications).where(and(eq(notifications.recipientKind, "brand"), eq(notifications.recipientId, "b_rd_owned"), eq(notifications.eventKey, "courier-pickup-yard:b_rd_owned")))
  // A brand with no shipping settings: the save creates its starter setup, so it is quoted at once.
  const noProf = await adminSavePickup(actor, "b_rd_noprof", body, null)
  const [noProfRow] = await d.select({ originCountry: shippingProfiles.originCountry, originCity: shippingProfiles.originCity }).from(shippingProfiles).where(eq(shippingProfiles.brandId, "b_rd_noprof"))
  const noProfStatus = (await adminCourierReadiness()).brands.find((b) => b.id === "b_rd_noprof")?.status
  const foundNotes = await d.select().from(notifications).where(and(eq(notifications.recipientKind, "brand"), eq(notifications.recipientId, "b_rd_found"), eq(notifications.eventKey, "courier-pickup-yard:b_rd_found")))
  ship.close()

  return {
    before,
    unlistedShown,
    studioBlocker,
    save: { verified: !!saved.settings?.verified, readiness: saved.readiness, updatedBy: row.updatedBy, hasPoint: row.pickupLat !== null && row.pickupLng !== null, audit: audit ? { actorKind: audit.actorKind, action: audit.action } : null, after },
    refused,
    owned: { read: ownedRead, readiness: ownedSaved.readiness, notified: ownedNotes.length, href: ownedNotes[0]?.href ?? null, foundingNotified: foundNotes.length },
    noProfile: { readiness: noProf.readiness, profile: noProfRow ?? null, listed: noProfStatus },
    foundingRemind,
    remind: { emailed: rem.emailed, outbox: outbox.map((o) => o.to), notified: notes.length, notificationHref: notes[0]?.href ?? null, audit: audits.length, second, listed },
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
