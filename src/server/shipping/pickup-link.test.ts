import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { pickupLinkSaveBody } from "../../lib/api/contracts/shipping"
import { pickupLinkCopy } from "../../lib/brand-emails"
import { PICKUP_REMIND_COOLDOWN_MS, pickupLinkFor, pickupLinkLine, pickupLinkPermission } from "../../lib/courier-readiness"

/*
 * Location links (docs/SHIPPING.md › Courier readiness › Location link): who may send or copy one
 * from Admin, the email's words, and the whole path on a real throwaway database against the LOCAL
 * Shipbubble mock (scripts/checks/shipbubble-mock.mjs), in a child under the react-server condition
 * because it is server-only: the token's lifecycle (create, replace, expire, single use), the
 * signed-out save (verified → used up, audited, notified; refused → link kept; courier service down
 * → saved unverified, link kept), the one-a-day window shared with "Remind owner", and the bulk send.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.PICKUP_LINK_CHILD

if (!CHILD) {
  const owned = { founding: false, claimStatus: "none", status: "no_pickup" as const, contacts: 2 }
  const yard = { founding: true, claimStatus: "unclaimed", status: "unverified" as const, contacts: 1 }

  describe("pickupLinkFor: who may send or copy a location link", () => {
    it("offered only while a pickup address would fix it (no address, or not verified)", () => {
      for (const status of ["ready", "couriers_off", "outside_area", "no_profile"] as const) assert.deepEqual(pickupLinkFor({ ...owned, status }, "owner"), { offered: false }, status)
      assert.equal(pickupLinkFor(owned, "owner").offered, true)
      assert.equal(pickupLinkFor({ ...owned, status: "unverified" }, "owner").offered, true)
      assert.deepEqual(pickupLinkFor({ ...owned, shipsFromArea: false }, "owner"), { offered: false }, "ships from outside the courier area: no address fixes it")
    })
    it("a brand with an owner: brands.email (Owner, Trust & safety, Support)", () => {
      assert.equal(pickupLinkPermission(owned), "brands.email")
      for (const role of ["owner", "trust_safety", "support"] as const) assert.deepEqual(pickupLinkFor(owned, role), { offered: true, permission: "brands.email", send: {}, copy: {} }, role)
      for (const role of ["finance", "engineering", "ads_ops"] as const) {
        const a = pickupLinkFor(owned, role)
        assert.ok(a.offered && a.send.disabledReason && a.copy.disabledReason, role)
      }
    })
    it("a founding brand nobody has claimed: brands.founding (the Owner role only), copying included", () => {
      assert.equal(pickupLinkPermission(yard), "brands.founding")
      assert.deepEqual(pickupLinkFor(yard, "owner"), { offered: true, permission: "brands.founding", send: {}, copy: {} })
      const support = pickupLinkFor(yard, "support")
      assert.ok(support.offered)
      assert.match(support.copy.disabledReason ?? "", /Owner/)
      assert.match(support.send.disabledReason ?? "", /Owner/)
    })
    it("no email on file: copy only", () => {
      const a = pickupLinkFor({ ...owned, contacts: 0 }, "support")
      assert.ok(a.offered)
      assert.match(a.send.disabledReason ?? "", /no email address/)
      assert.equal(a.copy.disabledReason, undefined)
    })
    it("one email a day per brand, shared with Remind owner; copying has no window", () => {
      const now = Date.parse("2026-12-01T12:00:00Z")
      const recent = pickupLinkFor({ ...owned, remindedAt: new Date(now - 3600_000).toISOString() }, "owner", now)
      assert.ok(recent.offered)
      assert.match(recent.send.disabledReason ?? "", /last 24 hours/)
      assert.equal(recent.send.nextAt, new Date(now - 3600_000 + PICKUP_REMIND_COOLDOWN_MS).toISOString())
      assert.equal(recent.copy.disabledReason, undefined)
      const later = pickupLinkFor({ ...owned, remindedAt: new Date(now - PICKUP_REMIND_COOLDOWN_MS - 1).toISOString() }, "owner", now)
      assert.ok(later.offered)
      assert.deepEqual(later.send, {})
    })
    it("the tray's line", () => {
      const f = (iso: string) => iso.slice(0, 10)
      assert.equal(pickupLinkLine({ via: "email", at: "2026-12-01T10:00:00Z", emailed: 2, expiresAt: "2026-12-08T10:00:00Z", state: "active", usedAt: null }, f, f), "Link sent 2026-12-01 to 2 people · expires 2026-12-08")
      assert.equal(pickupLinkLine({ via: "email", at: "2026-12-01T10:00:00Z", emailed: 1, expiresAt: "2026-12-08T10:00:00Z", state: "used", usedAt: "2026-12-02T09:00:00Z" }, f, f), "Link sent 2026-12-01 to 1 person · used 2026-12-02")
      assert.equal(pickupLinkLine({ via: "copy", at: "2026-12-01T10:00:00Z", emailed: 0, expiresAt: "2026-12-08T10:00:00Z", state: "expired", usedAt: null }, f, f), "Link copied 2026-12-01 · expired or replaced")
    })
  })

  describe("the email and the save contract", () => {
    it("the owner's words", () => {
      const c = pickupLinkCopy({ brand: "Lagos Static", url: "https://yard.test/pickup/x", days: 7 })
      assert.equal(c.subject, "A shopper wants to order from Lagos Static — share your pickup spot")
      assert.equal(c.action?.label, "Share pickup location")
      assert.match(c.paragraphs.join(" "), /Someone is trying to order from Lagos Static on Yard, but we can't price delivery yet because we don't have your pickup spot\./)
      assert.match(c.paragraphs.join(" "), /It takes 10 seconds\. Shoppers only ever see your city\./)
      assert.match(c.note ?? "", /^Link works once and expires in 7 days\./)
    })
    it("the page can't name another brand: the body has no brand field", () => {
      const body = { token: "a".repeat(43), contactName: "Ada Okafor", phone: "+2348000000000", email: "a@example.test", address: "12 Bode Thomas St", city: "Lagos", country: "NG" }
      assert.equal(pickupLinkSaveBody.safeParse(body).success, true)
      assert.equal(pickupLinkSaveBody.safeParse({ ...body, brandId: "b_other" }).success, false)
      assert.equal(pickupLinkSaveBody.safeParse({ ...body, token: "short" }).success, false)
    })
  })

  describe("location links on a real database, against the local Shipbubble mock", () => {
    let r: FlowResult
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-pickup-link-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, PICKUP_LINK_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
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

    it("the list counts who a link would reach", () => {
      assert.deepEqual(r.contacts, { b_pl_owned: 2, b_pl_found: 1, b_pl_noemail: 0 })
    })

    it("the email renders with the link, Gmail-safe (inline styles, no external assets), and refuses any other URL", () => {
      assert.equal(r.email.subject, "A shopper wants to order from Owned Co — share your pickup spot")
      assert.ok(r.email.hasButton && r.email.hasLink && r.email.hasNote)
      assert.equal(r.email.inlineButton, true, "the button is a link with its own inline styles (no class-only styling)")
      assert.equal(r.email.offsite, 0, "no image or link off Yard's origin (beyond the shared footer's social profiles)")
      assert.equal(r.email.badUrl, true)
    })

    it("token lifecycle: stored hashed, a new link replaces the old one, it expires, it works once", () => {
      assert.equal(r.life.hashedOnly, true)
      assert.equal(r.life.copiedOk, "ok")
      assert.equal(r.life.copiedAfterSend, "expired", "sending a new link expires the copied one")
      assert.equal(r.life.expired, "expired")
      assert.equal(r.life.expiredSave, 410)
      assert.equal(r.life.unknown, "invalid")
      assert.equal(r.life.reuse, 410)
      assert.equal(r.life.usedView, "used")
    })

    it("Send location link: emailed to the owners and admins, a Studio notification, audited; one a day, shared with Remind owner", () => {
      assert.deepEqual(r.send.outbox.sort(), ["boss@example.test", "lead@example.test"])
      assert.equal(r.send.emailed, 2)
      assert.equal(r.send.audit, 1)
      assert.equal(r.send.notified, 1)
      assert.equal(r.send.again, 429)
      assert.equal(r.send.remind, 429)
      assert.equal(r.send.listedLink, "active")
    })

    it("permissions: Support can't send for an unclaimed founding brand; no email → 409, copy still works; a ready brand → 403", () => {
      assert.equal(r.perm.supportFounding, 403)
      assert.equal(r.perm.supportFoundingCopy, 403)
      assert.equal(r.perm.ownerFounding, 200)
      assert.equal(r.perm.noEmailSend, 409)
      assert.equal(r.perm.noEmailCopy, 200)
      assert.equal(r.perm.ready, 403)
      assert.equal(r.perm.outside, 403, "ships from outside the courier area")
    })

    it("a refused address is saved (not verified) with a note, and the link keeps working", () => {
      assert.equal(r.save.refused.status, 200)
      assert.equal(r.save.refused.addressError, true, "the note names the address")
      assert.equal(r.save.refused.stillLive, true)
      assert.equal(r.save.refused.savedUnverified, true, "saved first (not verified), then the field error")
    })

    it("a verified save uses the link up, makes the brand ready, is audited, and tells the brand and the admins", () => {
      assert.deepEqual(r.save.ok, { done: true, verified: true, ready: true })
      assert.equal(r.save.readiness, "ready")
      assert.equal(r.save.hasPoint, true)
      assert.equal(r.save.parcelKept, true, "the link never changes the parcel")
      assert.equal(r.save.audit?.action, "shipping.courier_pickup_set_by_link")
      assert.equal(r.save.audit?.actorKind, "system")
      assert.equal(r.save.audit?.hasToken, false, "the audit row never holds the token")
      assert.equal(r.save.brandNote, 1)
      assert.equal(r.save.adminNotes, 2, "both admins see Delivery (shipping.view)")
      assert.equal(r.save.otherBrandUntouched, true)
    })

    it("the courier service down: saved unverified, the link keeps working", () => {
      assert.deepEqual(r.outage, { done: false, notice: true, stillLive: true, saved: true })
    })

    it("bulk send: counts, cooldowns and who's left out", () => {
      assert.deepEqual(r.bulk.first, { sent: 2, emailed: 3, skipped: { cooldown: 0, noEmail: 1, notAllowed: 1, failed: 0 } })
      assert.deepEqual(r.bulk.second, { sent: 0, emailed: 0, skipped: { cooldown: 2, noEmail: 1, notAllowed: 1, failed: 0 } })
    })
  })
}

type FlowResult = {
  contacts: Record<string, number>
  email: { subject: string; hasButton: boolean; hasLink: boolean; hasNote: boolean; inlineButton: boolean; offsite: number; badUrl: boolean }
  life: { hashedOnly: boolean; copiedOk: string; copiedAfterSend: string; expired: string; expiredSave: number; unknown: string; reuse: number; usedView: string }
  send: { outbox: string[]; emailed: number; audit: number; notified: number; again: number; remind: number; listedLink: string | undefined }
  perm: { supportFounding: number; supportFoundingCopy: number; ownerFounding: number; noEmailSend: number; noEmailCopy: number; ready: number; outside: number }
  save: {
    refused: { status: number; addressError: boolean; stillLive: boolean; savedUnverified: boolean }
    ok: { done: boolean; verified: boolean; ready: boolean }
    readiness: string | undefined
    hasPoint: boolean
    parcelKept: boolean
    audit: { action: string; actorKind: string; hasToken: boolean } | null
    brandNote: number
    adminNotes: number
    otherBrandUntouched: boolean
  }
  outage: { done: boolean; notice: boolean; stillLive: boolean; saved: boolean }
  bulk: { first: unknown; second: unknown }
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
  const { and, eq, inArray } = await import("drizzle-orm")
  const { db } = await import("../db")
  const { brands, brandMembers } = await import("../db/schema/brands")
  const { users, adminMembers } = await import("../db/schema/people")
  const { shippingProfiles } = await import("../db/schema/shipping")
  const { courierSettings } = await import("../db/schema/courier")
  const { auditLog, notifications } = await import("../db/schema/platform")
  const { emailOutbox } = await import("../db/schema/engagement")
  const { authTokens, brandInvites } = await import("../db/schema/identity")
  const { HttpError } = await import("../http/errors")
  const { peekToken } = await import("../auth/tokens")
  const { renderEmail } = await import("../email/templates")
  const { getEnv } = await import("../env")
  const { adminCourierReadiness, remindPickup } = await import("./courier-readiness")
  const { copyPickupLink, pickupLinkView, savePickupByLink, sendPickupLink, sendPickupLinksBulk } = await import("./pickup-link")

  const d = await db()
  await d.insert(users).values([
    { id: "u_pl_admin", kind: "admin", name: "Ola", email: "ola@example.test" },
    { id: "u_pl_sup", kind: "admin", name: "Sade", email: "sade@example.test" },
    { id: "u_pl_boss", kind: "brand_staff", name: "Boss", email: "boss@example.test" },
    { id: "u_pl_lead", kind: "brand_staff", name: "Lead", email: "lead@example.test" },
    { id: "u_pl_pack", kind: "brand_staff", name: "Packer", email: "pack@example.test" },
    { id: "u_pl_b1", kind: "brand_staff", name: "One", email: "one@example.test" },
    { id: "u_pl_b2", kind: "brand_staff", name: "Two", email: "two@example.test" },
    { id: "u_pl_b2b", kind: "brand_staff", name: "Two B", email: "twob@example.test" },
  ])
  await d.insert(adminMembers).values([
    { userId: "u_pl_admin", role: "owner" },
    { userId: "u_pl_sup", role: "support" },
  ])
  const brand = (id: string, name: string, extra: Partial<typeof brands.$inferInsert> = {}) => ({ id, handle: id.replace(/_/g, "-"), name, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true, ...extra })
  const launched = new Date("2026-10-01T00:00:00Z")
  const ids = ["b_pl_owned", "b_pl_found", "b_pl_noemail", "b_pl_ready", "b_pl_bulk1", "b_pl_bulk2"]
  await d.insert(brands).values([
    brand("b_pl_owned", "Owned Co"),
    brand("b_pl_found", "Founding Co", { founding: true, claimStatus: "unclaimed", launchedAt: launched }),
    brand("b_pl_noemail", "No Email Co"),
    brand("b_pl_ready", "Ready Co"),
    brand("b_pl_bulk1", "Bulk One"),
    brand("b_pl_bulk2", "Bulk Two"),
    brand("b_pl_gh", "Accra Co", { city: "Accra", citySlug: "accra", country: "GH", currency: "GHS", timeZone: "Africa/Accra" }),
  ])
  await d.insert(shippingProfiles).values({ brandId: "b_pl_gh", originCountry: "GH", originCity: "Accra", timeZone: "Africa/Accra", handlingMin: 1, handlingMax: 2, currency: "GHS" })
  await d.insert(shippingProfiles).values(ids.map((brandId) => ({ brandId, originCountry: "NG", originCity: "Lagos", timeZone: "Africa/Lagos", handlingMin: 1, handlingMax: 2, currency: "NGN" })))
  await d.insert(brandMembers).values([
    { id: "bm_pl_1", brandId: "b_pl_owned", userId: "u_pl_boss", role: "owner" },
    { id: "bm_pl_2", brandId: "b_pl_owned", userId: "u_pl_lead", role: "admin" },
    { id: "bm_pl_3", brandId: "b_pl_owned", userId: "u_pl_pack", role: "fulfilment" },
    { id: "bm_pl_4", brandId: "b_pl_bulk1", userId: "u_pl_b1", role: "owner" },
    { id: "bm_pl_5", brandId: "b_pl_bulk2", userId: "u_pl_b2", role: "owner" },
    { id: "bm_pl_6", brandId: "b_pl_bulk2", userId: "u_pl_b2b", role: "admin" },
  ])
  await d.insert(brandInvites).values({ id: "inv_pl_1", brandId: "b_pl_found", email: "founder@example.test", role: "owner", kind: "founding_claim", tokenHash: "h".repeat(64), status: "pending", invitedBy: "u_pl_admin", expiresAt: new Date(Date.now() + 86_400_000) })
  const sb = (await import("./providers")).getCourier()!
  const code = await sb.validateAddress({ name: "Ready", email: "r@example.test", phone: "+2348000000000", address: "1 Allen Ave, Ikeja", city: "Lagos", state: "Lagos", country: "NG" })
  await d.insert(courierSettings).values([
    { brandId: "b_pl_ready", contactName: "Ready", phone: "+2348000000000", email: "r@example.test", address: "1 Allen Ave, Ikeja", city: "Lagos", state: "Lagos", country: "NG", provider: "shipbubble", providerAddressCode: code.code, verifiedAt: new Date() },
    // Saved but never verified, with its own parcel: the link must keep the parcel.
    { brandId: "b_pl_owned", contactName: "Owned", phone: "+2348000000001", email: "o@example.test", address: "2 Allen Ave, Ikeja", city: "Ikeja", state: "Lagos", country: "NG", parcelWeightGrams: 1200, parcelLengthCm: 40, parcelWidthCm: 30, parcelHeightCm: 20 },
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
  const actor = (userId: string, name: string, role: string) => ({ kind: "admin", sessionId: `s_${userId}`, userId, name, role, permissions: [], demo: false }) as unknown as Parameters<typeof sendPickupLink>[0]
  const owner = actor("u_pl_admin", "Ola", "owner")
  const support = actor("u_pl_sup", "Sade", "support")
  const tokenOf = (url: string) => url.split("/pickup/")[1]
  const outboxUrl = async (to: string) => {
    const [row] = await d.select({ vars: emailOutbox.vars }).from(emailOutbox).where(and(eq(emailOutbox.template, "brand_pickup_link"), eq(emailOutbox.toEmail, to)))
    return String((row?.vars as Record<string, unknown> | undefined)?.url ?? "")
  }

  // The list: who a link would reach.
  const list = await adminCourierReadiness()
  const contacts = Object.fromEntries(list.brands.filter((b) => ["b_pl_owned", "b_pl_found", "b_pl_noemail"].includes(b.id)).map((b) => [b.id, b.contacts]))

  // Lifecycle: copy, then send replaces it.
  const copied = await copyPickupLink(support, "b_pl_owned", null)
  const t1 = tokenOf(copied.url!)
  const copiedOk = (await pickupLinkView(t1)).state
  const rows = await d.select({ hash: authTokens.tokenHash, meta: authTokens.meta }).from(authTokens).where(eq(authTokens.brandId, "b_pl_owned"))
  const hashedOnly = rows.every((x) => x.hash !== t1 && !JSON.stringify(x.meta).includes(t1))
  const sent = await sendPickupLink(support, "b_pl_owned", null)
  const copiedAfterSend = (await pickupLinkView(t1)).state
  const outbox = await d.select({ to: emailOutbox.toEmail }).from(emailOutbox).where(eq(emailOutbox.template, "brand_pickup_link"))
  const t2 = tokenOf(await outboxUrl("boss@example.test"))
  const sendAudit = await d.select().from(auditLog).where(and(eq(auditLog.subjectId, "b_pl_owned"), eq(auditLog.action, "shipping.courier_pickup_link_sent")))
  const studioNotes = await d.select().from(notifications).where(and(eq(notifications.recipientKind, "brand"), eq(notifications.recipientId, "b_pl_owned")))
  const again = await status(() => sendPickupLink(owner, "b_pl_owned", null))
  const remind = await status(() => remindPickup(owner, "b_pl_owned", null))
  const listedLink = (await adminCourierReadiness()).brands.find((b) => b.id === "b_pl_owned")?.link?.state

  // The email.
  const html = renderEmail("brand_pickup_link", { brand: "Owned Co", url: `${getEnv().publicOrigin}/pickup/${t2}`, days: 7 }, { unsubscribeUrl: null })
  const origin = getEnv().publicOrigin
  // Images and the email's own links stay on Yard; the shared footer's social profiles are the only links off it.
  const hrefs = [...html.html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith("mailto:") && !/^https:\/\/(www\.instagram\.com|x\.com)\//.test(u))
  let badUrl = false
  try {
    renderEmail("brand_pickup_link", { brand: "Owned Co", url: "https://evil.example/pickup/x" }, { unsubscribeUrl: null })
  } catch {
    badUrl = true
  }

  // Permissions.
  const supportFounding = await status(() => sendPickupLink(support, "b_pl_found", null))
  const supportFoundingCopy = await status(() => copyPickupLink(support, "b_pl_found", null))
  const ownerFounding = await status(() => sendPickupLink(owner, "b_pl_found", null))
  const noEmailSend = await status(() => sendPickupLink(support, "b_pl_noemail", null))
  const noEmailCopy = await status(() => copyPickupLink(support, "b_pl_noemail", null))
  const ready = await status(() => sendPickupLink(owner, "b_pl_ready", null))
  const outside = await status(() => copyPickupLink(owner, "b_pl_gh", null))

  // Expiry and unknown links.
  const exp = await copyPickupLink(owner, "b_pl_found", null)
  const t3 = tokenOf(exp.url!)
  await d.update(authTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(authTokens.brandId, "b_pl_found"))
  const expired = (await pickupLinkView(t3)).state
  const body = { contactName: "Ada Okafor", phone: "+2348000000005", email: "ada@example.test", address: "12 Bode Thomas St, Surulere", city: "Lagos", state: "Lagos", country: "NG", lat: 6.4969, lng: 3.3524 }
  const expiredSave = await status(() => savePickupByLink({ token: t3, ...body }, null))
  const unknown = (await pickupLinkView("x".repeat(43))).state

  // The save: refused first, then verified.
  let refused = { status: 0, addressError: false, stillLive: false, savedUnverified: false }
  try {
    const r = await savePickupByLink({ token: t2, ...body, address: "Somewhere nowhere road" }, null)
    refused = { status: 200, addressError: /confirm this address/.test(r.notice ?? ""), stillLive: false, savedUnverified: false }
  } catch (e) {
    if (e instanceof HttpError) refused = { status: e.status, addressError: !!e.fields?.address, stillLive: false, savedUnverified: false }
  }
  refused.stillLive = !!(await peekToken(t2, "pickup_location"))
  const [kept] = await d.select().from(courierSettings).where(eq(courierSettings.brandId, "b_pl_owned"))
  refused.savedUnverified = kept?.address === "Somewhere nowhere road" && kept.verifiedAt === null
  const ok = await savePickupByLink({ token: t2, ...body }, "iphash")
  const [row] = await d.select().from(courierSettings).where(eq(courierSettings.brandId, "b_pl_owned"))
  const [audit] = await d.select().from(auditLog).where(and(eq(auditLog.subjectId, "b_pl_owned"), eq(auditLog.action, "shipping.courier_pickup_set_by_link")))
  const brandNote = (await d.select().from(notifications).where(and(eq(notifications.recipientKind, "brand"), eq(notifications.recipientId, "b_pl_owned"), eq(notifications.eventKey, "courier-pickup-set-by-link:b_pl_owned")))).length
  // The test database also holds the demo admins: only this test's two are counted.
  const adminNotes = (await d.select().from(notifications).where(and(eq(notifications.recipientKind, "admin"), eq(notifications.eventKey, "courier-pickup-link-used:b_pl_owned"), inArray(notifications.recipientId, ["u_pl_admin", "u_pl_sup"])))).length
  const reuse = await status(() => savePickupByLink({ token: t2, ...body }, null))
  const usedView = (await pickupLinkView(t2)).state
  const others = await d.select({ brandId: courierSettings.brandId }).from(courierSettings)
  const otherBrandUntouched = !others.some((o) => o.brandId === "b_pl_noemail" || o.brandId === "b_pl_found")

  // Bulk, as Support: bulk1 and bulk2 get links (1 + 2 people); No Email Co has no address; Founding Co needs an Owner.
  // The test database also holds the sample brands: only this test's own rows are sent to.
  const mine = async () => (await adminCourierReadiness()).brands.filter((b) => b.id.startsWith("b_pl_"))
  const first = await sendPickupLinksBulk(support, null, await mine())
  const second = await sendPickupLinksBulk(support, null, await mine())

  // The courier service down: the founding brand's fresh link saves unverified and keeps working.
  const fresh = await copyPickupLink(owner, "b_pl_found", null)
  const t4 = tokenOf(fresh.url!)
  ship.close()
  await new Promise((res) => setTimeout(res, 50))
  const down = await savePickupByLink({ token: t4, ...body }, null)
  const [foundRow] = await d.select().from(courierSettings).where(eq(courierSettings.brandId, "b_pl_found"))

  return {
    contacts,
    email: {
      subject: html.subject,
      hasButton: html.html.includes("Share pickup location"),
      hasLink: html.html.includes(`/pickup/${t2}`),
      hasNote: html.html.includes("Link works once and expires in 7 days."),
      inlineButton: new RegExp(`<a [^>]*href="${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/pickup/${t2}"[^>]*style="[^"]+"`).test(html.html),
      offsite: hrefs.filter((u) => !u.startsWith(origin)).length,
      badUrl,
    },
    life: { hashedOnly, copiedOk, copiedAfterSend, expired, expiredSave, unknown, reuse, usedView },
    send: { outbox: outbox.map((o) => o.to), emailed: sent.emailed, audit: sendAudit.length, notified: studioNotes.length, again, remind, listedLink },
    perm: { supportFounding, supportFoundingCopy, ownerFounding, noEmailSend, noEmailCopy, ready, outside },
    save: {
      refused,
      ok: { done: ok.done, verified: ok.verified, ready: ok.ready },
      readiness: (await adminCourierReadiness()).brands.find((b) => b.id === "b_pl_owned")?.status,
      hasPoint: row.pickupLat !== null && row.pickupLng !== null,
      parcelKept: row.parcelWeightGrams === 1200 && row.parcelLengthCm === 40,
      audit: audit ? { action: audit.action, actorKind: audit.actorKind, hasToken: JSON.stringify(audit).includes(t2) } : null,
      brandNote,
      adminNotes,
      otherBrandUntouched,
    },
    outage: { done: down.done, notice: !!down.notice, stillLive: !!(await peekToken(t4, "pickup_location")), saved: !!foundRow && !foundRow.verifiedAt },
    bulk: { first, second },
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
