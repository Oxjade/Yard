import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * City pickup points (docs/SHIPPING.md › City pickup points) on a real throwaway database (the
 * migrations run at boot, 0043 included) against the LOCAL Shipbubble mock, in a child under the
 * react-server condition because the code is server-only: saving a point through address
 * validation, which brands are put on it (never over an address of their own; unknown city
 * skipped), the readiness status, the email and who gets it, the booking guard, the brand's own
 * save replacing the point, editing and removing a point, and the automatic paths. The pure rules
 * are in src/lib/city-points.test.ts.
 */

const SELF = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(SELF), "../../..")
const CHILD = process.env.CITY_POINTS_CHILD

type FlowResult = {
  migration: { table: boolean; source: boolean; checkRefuses: boolean; journal: boolean }
  save: { verified: boolean; slug: string; refused: number; refusedField: boolean; duplicate: number; duplicateField: string | undefined; supportForbidden: boolean }
  before: { pending: unknown; unmatched: number; ownedMatch: string | undefined; ownedStatus: string | undefined }
  bulk: { applied: number; emailed: number; perCity: unknown; skipped: unknown; noEmail: number }
  after: Record<string, { status: string; source: string | null; label: string | null; address: string | null }>
  untouched: { brandSet: string; yardSet: string; brandSetAddress: string }
  email: { owned: string[]; founding: string[]; subject: string; hasAddress: boolean; hasLink: boolean; secretKept: boolean }
  contacts: { founding: number }
  cooldown: number
  linkView: { address: string; contactEmail: string; cityPoint: string | null }
  studio: { source: string | undefined; cityPoint: string | undefined; readiness: string | undefined }
  booking: { refused: number; refusedMessage: string; confirmed: number; ownAddress: number; pickupFrom: string | null }
  ownSave: { done: boolean; source: string; cityPointId: string | null; status: string | undefined }
  edit: { moved: number; foundingAddress: string }
  remove: { used: number; unused: number }
  again: { applied: number }
  auto: { approved: string | null; approvedEmails: string[]; claimEmails: string[]; founding: string | null }
  one: { applied: number; again: number; forbiddenUnknown: number }
}

if (!CHILD) {
  describe("city pickup points on a real database, against the local Shipbubble mock", () => {
    let r: FlowResult
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-city-points-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, CITY_POINTS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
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

    it("migration 0043: the table, the source column and its check, in the journal", () => {
      assert.deepEqual(r.migration, { table: true, source: true, checkRefuses: true, journal: true })
    })

    it("a point is saved through the courier service's address validation; a refusal is a field error; one per city; Owner only", () => {
      assert.equal(r.save.verified, true)
      assert.equal(r.save.slug, "lagos")
      assert.equal(r.save.refused, 400)
      assert.equal(r.save.refusedField, true)
      assert.equal(r.save.duplicate, 400, "Ikeja is in Lagos, which has a point")
      assert.match(r.save.duplicateField ?? "", /Lagos already has a pickup point/)
      assert.equal(r.save.supportForbidden, true)
    })

    it("before: counts per city, the brand's match in the readiness list", () => {
      assert.deepEqual(r.before.pending, [{ city: "Lagos", brands: 2 }])
      assert.equal(r.before.unmatched, 2, "the Kano and Abuja brands: no point for their city yet")
      assert.equal(r.before.ownedMatch, "Lagos")
      assert.equal(r.before.ownedStatus, "no_pickup")
    })

    it("bulk: only brands with no address in a city with a verified point", () => {
      assert.equal(r.bulk.applied, 2)
      assert.deepEqual(r.bulk.perCity, [{ city: "Lagos", brands: 2 }])
      assert.deepEqual(r.bulk.skipped, { no_point: 2 })
      assert.equal(r.bulk.emailed, 3)
      assert.equal(r.bulk.noEmail, 0)
      assert.deepEqual(r.after.b_cp_owned, { status: "city_default", source: "city_default", label: "Using Lagos pickup point", address: "12 Test Office Road, Lagos, Nigeria" })
      assert.equal(r.after.b_cp_found.status, "city_default")
      assert.equal(r.after.b_cp_kano.status, "no_pickup")
    })

    it("never over a brand-set or Yard-set address", () => {
      assert.deepEqual(r.untouched, { brandSet: "brand", yardSet: "yard", brandSetAddress: "5 Own Street, Yaba" })
    })

    it("the email: owners and admins (never fulfilment); an unclaimed founding brand's claim address (never Yard's own point contact)", () => {
      assert.deepEqual(r.email.owned, ["boss@example.test", "lead@example.test"])
      assert.deepEqual(r.email.founding, ["founder@example.test"])
      assert.equal(r.email.subject, "Shoppers can now order from Owned Co with live delivery prices")
      assert.equal(r.email.hasAddress, true)
      assert.equal(r.email.hasLink, true)
      assert.equal(r.email.secretKept, true, "a SECRET_TEMPLATE: the outbox drops the link once sent")
      assert.equal(r.contacts.founding, 1)
    })

    it("the notice counts toward the one-email-a-day window", () => {
      assert.equal(r.cooldown, 429)
    })

    it("the location link page starts empty (not Yard's office) and says where riders collect now", () => {
      assert.deepEqual(r.linkView, { address: "", contactEmail: "boss@example.test", cityPoint: "Lagos" })
    })

    it("Studio sees the point as Yard's, ready for live prices", () => {
      assert.deepEqual(r.studio, { source: "city_default", cityPoint: "Lagos", readiness: "city_default" })
    })

    it("booking from a city point needs the brand to confirm its address; its own address is never asked about the point", () => {
      assert.equal(r.booking.refused, 409)
      assert.match(r.booking.refusedMessage, /collects this parcel from Yard's Lagos pickup point \(12 Test Office Road, Lagos, Nigeria\), not from you/)
      assert.equal(r.booking.confirmed, 404, "past the guard (the order doesn't exist)")
      // Not a 409 about the point: its own address (saved, never verified by the courier) is refused
      // with what to fix, before the order is looked up (docs/SHIPPING.md › Booking a pickup safely).
      assert.equal(r.booking.ownAddress, 422, "a brand's own address isn't asked about the point, and an unverified one can't book")
      assert.equal(r.booking.pickupFrom, "Lagos")
    })

    it("the brand's own spot (the emailed link) replaces the point for good", () => {
      assert.deepEqual(r.ownSave, { done: true, source: "link", cityPointId: null, status: "ready" })
    })

    it("editing a point moves the brands still on it; removing it is refused while used", () => {
      assert.equal(r.edit.moved, 1)
      assert.equal(r.edit.foundingAddress, "14 Test Office Road, Lagos, Nigeria")
      assert.equal(r.remove.used, 409)
      assert.equal(r.remove.unused, 200)
    })

    it("a second bulk run changes nothing", () => {
      assert.equal(r.again.applied, 0)
    })

    it("automatic: approval and founding creation apply the point; a claim tells the new owner", () => {
      assert.equal(r.auto.approved, "city_default")
      assert.deepEqual(r.auto.approvedEmails, ["newowner@example.test"])
      assert.equal(r.auto.founding, "city_default")
      assert.deepEqual(r.auto.claimEmails, ["claimer@example.test"])
    })

    it("one brand from the readiness tray: applied once, then 409; a brand it can't help is 403", () => {
      assert.deepEqual(r.one, { applied: 200, again: 409, forbiddenUnknown: 403 })
    })

    it("routes: reading needs shipping.view, every change brands.founding", () => {
      const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8")
      assert.match(read("src/app/api/admin/delivery/couriers/city-points/route.ts"), /GET = route\(\{ auth: "admin", permission: "shipping\.view"/)
      assert.match(read("src/app/api/admin/delivery/couriers/city-points/route.ts"), /POST = route\(\s*\{ auth: "admin", permission: "brands\.founding"/)
      for (const f of ["src/app/api/admin/delivery/couriers/city-points/[id]/route.ts", "src/app/api/admin/delivery/couriers/city-points/apply/route.ts", "src/app/api/admin/delivery/couriers/readiness/[brandId]/city-point/route.ts"]) {
        const src = read(f)
        assert.ok(!/permission: "(?!brands\.founding)/.test(src), f)
      }
    })
  })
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
  const { eq, sql } = await import("drizzle-orm")
  const { db } = await import("../db")
  const { brands, brandMembers } = await import("../db/schema/brands")
  const { users, adminMembers } = await import("../db/schema/people")
  const { shippingProfiles } = await import("../db/schema/shipping")
  const { courierSettings } = await import("../db/schema/courier")
  const { emailOutbox } = await import("../db/schema/engagement")
  const { brandInvites } = await import("../db/schema/identity")
  const { HttpError } = await import("../http/errors")
  const { renderEmail } = await import("../email/templates")
  const { readinessLabel } = await import("../../lib/courier-readiness")
  const { adminCourierReadiness } = await import("./courier-readiness")
  const { courierSettingsDtoFor } = await import("./courier-settings")
  const { pickupLinkContacts, pickupLinkView, savePickupByLink, sendPickupLink } = await import("./pickup-link")
  const { adminCityPoints, applyCityPoints, applyCityPointToBrand, autoApplyCityPoint, deleteCityPoint, saveCityPoint } = await import("./city-points")
  const { bookPickup } = await import("./courier-book")

  const d = await db()

  // Migration 0043.
  const [tbl] = await d.execute(sql`select count(*)::int as n from information_schema.tables where table_name = 'courier_city_points'`).then((x) => ("rows" in x ? (x.rows as { n: number }[]) : (x as unknown as { n: number }[])))
  const [col] = await d.execute(sql`select count(*)::int as n from information_schema.columns where table_name = 'courier_settings' and column_name in ('source', 'city_point_id')`).then((x) => ("rows" in x ? (x.rows as { n: number }[]) : (x as unknown as { n: number }[])))
  const journal = JSON.parse(readFileSync(path.join(ROOT, "drizzle/meta/_journal.json"), "utf8")) as { entries: { tag: string }[] }

  await d.insert(users).values([
    { id: "u_cp_owner", kind: "admin", name: "Ola", email: "ola@example.test" },
    { id: "u_cp_sup", kind: "admin", name: "Sade", email: "sade@example.test" },
    { id: "u_cp_boss", kind: "brand_staff", name: "Boss", email: "boss@example.test" },
    { id: "u_cp_lead", kind: "brand_staff", name: "Lead", email: "lead@example.test" },
    { id: "u_cp_pack", kind: "brand_staff", name: "Packer", email: "pack@example.test" },
    { id: "u_cp_new", kind: "brand_staff", name: "New", email: "newowner@example.test" },
    { id: "u_cp_claim", kind: "brand_staff", name: "Claimer", email: "claimer@example.test" },
  ])
  await d.insert(adminMembers).values([
    { userId: "u_cp_owner", role: "owner" },
    { userId: "u_cp_sup", role: "support" },
  ])
  const brand = (id: string, name: string, city: string, extra: Partial<typeof brands.$inferInsert> = {}) => ({ id, handle: id.replace(/_/g, "-"), name, city, citySlug: city.toLowerCase(), country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true, ...extra })
  const launched = new Date("2026-10-01T00:00:00Z")
  await d.insert(brands).values([
    brand("b_cp_owned", "Owned Co", "Lagos"),
    brand("b_cp_found", "Founding Co", "Ikeja", { founding: true, claimStatus: "unclaimed", launchedAt: launched }),
    brand("b_cp_brandset", "Own Address Co", "Lagos"),
    brand("b_cp_yardset", "Yard Set Co", "Lagos"),
    brand("b_cp_kano", "Kano Co", "Kano"),
    brand("b_cp_one", "One Co", "Abuja"),
  ])
  const profile = (brandId: string, originCity: string) => ({ brandId, originCountry: "NG", originCity, timeZone: "Africa/Lagos", handlingMin: 1, handlingMax: 2, currency: "NGN" })
  await d.insert(shippingProfiles).values([profile("b_cp_owned", "Lagos"), profile("b_cp_found", "Ikeja"), profile("b_cp_brandset", "Lagos"), profile("b_cp_yardset", "Lagos"), profile("b_cp_kano", "Kano"), profile("b_cp_one", "Abuja")])
  await d.insert(brandMembers).values([
    { id: "bm_cp_1", brandId: "b_cp_owned", userId: "u_cp_boss", role: "owner" },
    { id: "bm_cp_2", brandId: "b_cp_owned", userId: "u_cp_lead", role: "admin" },
    { id: "bm_cp_3", brandId: "b_cp_owned", userId: "u_cp_pack", role: "fulfilment" },
  ])
  await d.insert(brandInvites).values({ id: "inv_cp_1", brandId: "b_cp_found", email: "founder@example.test", role: "owner", kind: "founding_claim", tokenHash: "c".repeat(64), status: "pending", invitedBy: "u_cp_owner", expiresAt: new Date(Date.now() + 86_400_000) })
  await d.insert(courierSettings).values([
    { brandId: "b_cp_brandset", contactName: "Own", phone: "+2348000000001", email: "own@example.test", address: "5 Own Street, Yaba", city: "Lagos", state: "Lagos", country: "NG", source: "brand" },
    { brandId: "b_cp_yardset", contactName: "Yard", phone: "+2348000000002", email: "yard@example.test", address: "6 Yard Street, Yaba", city: "Lagos", state: "Lagos", country: "NG", source: "yard" },
  ])
  let checkRefuses = false
  try {
    await d.insert(courierSettings).values({ brandId: "b_cp_kano", contactName: "X", phone: "+2348000000009", email: "x@example.test", address: "1 Bad Row Street", city: "Kano", country: "NG", source: "city_default" })
  } catch {
    checkRefuses = true
  }

  const status = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
      return 200
    } catch (e) {
      if (e instanceof HttpError) return e.status
      throw e
    }
  }
  const actor = (userId: string, name: string, role: string) => ({ kind: "admin", sessionId: `s_${userId}`, userId, name, role, permissions: [], demo: false }) as unknown as Parameters<typeof saveCityPoint>[0]
  const owner = actor("u_cp_owner", "Ola", "owner")
  const point = { contactName: "Yard Lagos desk", phone: "+2348000000100", email: "lagos-desk@example.test", address: "12 Test Office Road", city: "Lagos", country: "NG" }

  // Saving a point.
  const saved = await saveCityPoint(owner, null, point, null)
  let refusedField = false
  const refused = await status(async () => {
    try {
      await saveCityPoint(owner, null, { ...point, city: "Abuja", address: "Somewhere nowhere road" }, null)
    } catch (e) {
      if (e instanceof HttpError) refusedField = !!e.fields?.address
      throw e
    }
  })
  let duplicateField: string | undefined
  const duplicate = await status(async () => {
    try {
      await saveCityPoint(owner, null, { ...point, city: "Ikeja" }, null)
    } catch (e) {
      if (e instanceof HttpError) duplicateField = e.fields?.city
      throw e
    }
  })
  const routeSrc = readFileSync(path.join(ROOT, "src/app/api/admin/delivery/couriers/city-points/route.ts"), "utf8")

  // Before.
  const listBefore = await adminCityPoints()
  const rowsBefore = (await adminCourierReadiness()).brands
  const ownedBefore = rowsBefore.find((b) => b.id === "b_cp_owned")

  // Bulk.
  const bulk = await applyCityPoints(owner, null)
  const rows = (await adminCourierReadiness()).brands
  const settingsOf = async (id: string) => (await d.select().from(courierSettings).where(eq(courierSettings.brandId, id)))[0] ?? null
  const after: FlowResult["after"] = {}
  for (const id of ["b_cp_owned", "b_cp_found", "b_cp_kano"]) {
    const row = rows.find((b) => b.id === id)!
    const s = await settingsOf(id)
    after[id] = { status: row.status, source: s?.source ?? null, label: row.status === "city_default" ? readinessLabel(row) : null, address: s ? (s.formattedAddress ?? s.address) : null }
  }
  const brandSet = (await settingsOf("b_cp_brandset"))!
  const yardSet = (await settingsOf("b_cp_yardset"))!

  // Email.
  const outbox = await d.select().from(emailOutbox).where(eq(emailOutbox.template, "brand_pickup_city_default"))
  const ownedRows = outbox.filter((o) => ["boss@example.test", "lead@example.test", "pack@example.test"].includes(o.toEmail))
  const ownedUrl = String((ownedRows.find((o) => o.toEmail === "boss@example.test")?.vars as Record<string, unknown>)?.url ?? "")
  const html = renderEmail("brand_pickup_city_default", ownedRows[0].vars as Record<string, string>, { unsubscribeUrl: null })
  const emailIndex = readFileSync(path.join(ROOT, "src/server/email/index.ts"), "utf8")
  const contacts = (await pickupLinkContacts(d, [{ id: "b_cp_found", founding: true, claimStatus: "unclaimed" }])).get("b_cp_found") ?? []
  const cooldown = await status(() => sendPickupLink(owner, "b_cp_owned", null))

  // Link page and Studio.
  const token = ownedUrl.split("/pickup/")[1]
  const view = await pickupLinkView(token)
  const studioDto = await courierSettingsDtoFor("b_cp_owned")

  // Booking guard (no order exists: past the guard is a 404).
  const brandActor = (brandId: string) => ({ kind: "brand", brandId, userId: "u_cp_boss", name: "Boss", role: "owner", brand: { id: brandId, name: "Owned Co" }, permissions: [] }) as unknown as Parameters<typeof bookPickup>[0]
  let refusedMessage = ""
  const bookRefused = await status(async () => {
    try {
      await bookPickup(brandActor("b_cp_owned"), "o_cp_none", null, {})
    } catch (e) {
      if (e instanceof HttpError) refusedMessage = e.message
      throw e
    }
  })
  const { cityPickupVersion } = await import("../../lib/city-points")
  const ownedSettings = (await settingsOf("b_cp_owned"))!
  const confirmed = await status(() => bookPickup(brandActor("b_cp_owned"), "o_cp_none", null, { cityPoint: cityPickupVersion(ownedSettings) }))
  const ownAddress = await status(() => bookPickup(brandActor("b_cp_brandset"), "o_cp_none", null, {}))
  const { pickupFromOf } = await import("./courier-book")

  // The brand saves its own spot from the emailed link.
  const own = await savePickupByLink({ token, contactName: "Bola Adeyemi", phone: "+2348000000200", email: "boss@example.test", address: "3 Shop Street, Surulere", city: "Lagos", state: "Lagos", country: "NG", lat: 6.4969, lng: 3.3524 }, null)
  const ownRow = (await settingsOf("b_cp_owned"))!
  const ownStatus = (await adminCourierReadiness()).brands.find((b) => b.id === "b_cp_owned")?.status

  // Edit the point: the founding brand (still on it) moves.
  const edited = await saveCityPoint(owner, saved.point.id, { ...point, address: "14 Test Office Road" }, null)
  const foundRow = (await settingsOf("b_cp_found"))!
  const used = await status(() => deleteCityPoint(owner, saved.point.id, null))
  // A point nobody uses can go.
  const spare = await saveCityPoint(owner, null, { ...point, city: "Ibadan", address: "1 Spare Road" }, null)
  const unused = await status(() => deleteCityPoint(owner, spare.point.id, null))

  const again = await applyCityPoints(owner, null)

  // Automatic paths: an approved brand, a founding brand created by Yard, then claimed.
  await d.insert(brands).values([brand("b_cp_auto", "Auto Co", "Lagos"), brand("b_cp_auto_found", "Auto Founding", "Lagos", { founding: true, claimStatus: "unclaimed", launchedAt: launched })])
  await d.insert(shippingProfiles).values([profile("b_cp_auto", "Lagos"), profile("b_cp_auto_found", "Lagos")])
  await d.insert(brandMembers).values({ id: "bm_cp_9", brandId: "b_cp_auto", userId: "u_cp_new", role: "owner" })
  await autoApplyCityPoint("b_cp_auto", { userId: owner.userId, audit: { kind: "admin", id: owner.userId, name: owner.name, role: owner.role }, via: "approved" })
  await autoApplyCityPoint("b_cp_auto_found", { userId: owner.userId, audit: { kind: "admin", id: owner.userId, name: owner.name, role: owner.role }, via: "founding" })
  // Claimed: the owner is now a member.
  await d.update(brands).set({ claimStatus: "claimed", claimedAt: new Date(), claimedBy: "u_cp_claim" }).where(eq(brands.id, "b_cp_auto_found"))
  await d.insert(brandMembers).values({ id: "bm_cp_10", brandId: "b_cp_auto_found", userId: "u_cp_claim", role: "owner" })
  await autoApplyCityPoint("b_cp_auto_found", { userId: "u_cp_claim", audit: { kind: "brand", id: "u_cp_claim", name: "Claimer", role: "owner" }, via: "claim" })
  const mailsTo = async (brandName: string) =>
    (await d.select().from(emailOutbox).where(eq(emailOutbox.template, "brand_pickup_city_default"))).filter((o) => (o.vars as Record<string, unknown>)?.brand === brandName || o.dedupeKey.includes(brandName)).map((o) => o.toEmail)

  // One brand from the tray: Abuja gets a point, then One Co is put on it.
  await saveCityPoint(owner, null, { ...point, city: "Abuja", state: "FCT", address: "2 Test Office Road" }, null)
  const one = await status(() => applyCityPointToBrand(owner, "b_cp_one", null))
  const oneAgain = await status(() => applyCityPointToBrand(owner, "b_cp_one", null))
  const forbiddenUnknown = await status(() => applyCityPointToBrand(owner, "b_cp_kano", null))

  ship.close()
  return {
    migration: { table: Number(tbl?.n) === 1, source: Number(col?.n) === 2, checkRefuses, journal: journal.entries.some((e) => e.tag === "0043_city_pickup_points") },
    save: { verified: saved.point.verified, slug: saved.point.citySlug, refused, refusedField, duplicate, duplicateField, supportForbidden: /POST = route\(\s*\{ auth: "admin", permission: "brands\.founding"/.test(routeSrc) },
    before: { pending: listBefore.pending.map((p) => ({ city: p.city, brands: p.brands })), unmatched: listBefore.unmatched, ownedMatch: ownedBefore?.cityMatch?.city, ownedStatus: ownedBefore?.status },
    bulk: { applied: bulk.applied, emailed: bulk.emailed, perCity: bulk.perCity, skipped: bulk.skipped, noEmail: bulk.noEmail },
    after,
    untouched: { brandSet: brandSet.source, yardSet: yardSet.source, brandSetAddress: brandSet.address },
    email: {
      owned: ownedRows.map((o) => o.toEmail).sort(),
      founding: outbox.filter((o) => (o.vars as Record<string, unknown>)?.brand === "Founding Co").map((o) => o.toEmail),
      subject: html.subject,
      hasAddress: html.html.includes("12 Test Office Road"),
      hasLink: html.html.includes(`/pickup/${token}`),
      secretKept: /SECRET_TEMPLATES[^\n]*"brand_pickup_city_default"/.test(emailIndex),
    },
    contacts: { founding: contacts.length },
    cooldown,
    linkView: view.state === "ok" ? { address: view.prefill.address, contactEmail: view.prefill.email, cityPoint: view.cityPoint?.city ?? null } : { address: `state:${view.state}`, contactEmail: "", cityPoint: null },
    studio: { source: studioDto.settings?.source, cityPoint: studioDto.settings?.cityPoint?.city, readiness: studioDto.readiness },
    booking: { refused: bookRefused, refusedMessage, confirmed, ownAddress, pickupFrom: pickupFromOf(ownedSettings)?.city ?? null },
    ownSave: { done: own.done, source: ownRow.source, cityPointId: ownRow.cityPointId, status: ownStatus },
    edit: { moved: edited.moved, foundingAddress: foundRow.formattedAddress ?? foundRow.address },
    remove: { used, unused },
    again: { applied: again.applied },
    auto: {
      approved: (await settingsOf("b_cp_auto"))?.source ?? null,
      approvedEmails: await mailsTo("Auto Co"),
      founding: (await settingsOf("b_cp_auto_found"))?.source ?? null,
      claimEmails: await mailsTo("Auto Founding"),
    },
    one: { applied: one, again: oneAgain, forbiddenUnknown },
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
