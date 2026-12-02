import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { adminRolePermissions, ADMIN_PERMISSIONS } from "./permissions"
import { ADMIN_RESETS_PER_HOUR, maskEmail, providerLabel, resetRefusal, sentLine, signInSummary, type SignInHelpDto } from "./sign-in-help"

/* Admin › Users › Sign-in: the wording of the diagnosis and who may send a reset (src/lib/sign-in-help.ts). */

const NOW = Date.parse("2026-12-02T10:42:00Z")

function dto(over: Partial<SignInHelpDto> = {}): Omit<SignInHelpDto, "summary" | "canSend"> {
  return {
    userId: "u_1",
    name: "Jane",
    email: "jane.doe@gmail.com",
    kind: "shopper",
    status: "active",
    demo: false,
    adminRole: null,
    deletionPending: false,
    password: { set: true, updatedAt: "2026-11-01T00:00:00Z" },
    providers: [],
    emailVerified: true,
    lockedUntil: null,
    lastSignInAt: null,
    resets: [],
    emails: [],
    bounced: null,
    adminSends: { lastHour: 0, limit: ADMIN_RESETS_PER_HOUR, nextAt: null },
    ttlMinutes: 30,
    ...over,
  }
}

describe("permission", () => {
  it("support.manage: Owner, Trust & safety and Support send resets; no other role", () => {
    assert.ok(ADMIN_PERMISSIONS.includes("support.manage"))
    const holders = Object.entries(adminRolePermissions)
      .filter(([, ps]) => ps.includes("support.manage"))
      .map(([r]) => r)
      .sort()
    assert.deepEqual(holders, ["owner", "support", "trust_safety"])
  })
})

describe("signInSummary", () => {
  it("Google only, no password: says why there's nothing to change and what the email does", () => {
    const s = signInSummary(dto({ password: { set: false, updatedAt: null }, providers: [{ provider: "google", label: "Google", email: null, linkedAt: "2026-11-01T00:00:00Z", lastUsedAt: null }] }), NOW)
    assert.equal(s.tone, "warn")
    assert.equal(s.text, "Signs in with Google only — no password set, so there's nothing to change yet. A reset email lets them create one.")
  })
  it("the last reset email failed: names the provider's reason", () => {
    const s = signInSummary(dto({ emails: [{ id: "em_1", at: "2026-12-02T10:00:00Z", status: "failed", sentAt: null, error: "550 mailbox unavailable", attempts: 6 }] }), NOW)
    assert.deepEqual(s, { tone: "danger", text: "Last reset email failed: 550 mailbox unavailable." })
  })
  it("no provider configured, bounced, locked, expired link, unverified, all fine", () => {
    assert.match(signInSummary(dto({ emails: [{ id: "e", at: "2026-12-02T10:00:00Z", status: "stub", sentAt: null, error: null, attempts: 1 }] }), NOW).text, /no email provider/)
    assert.match(signInSummary(dto({ bounced: { reason: "bounce", at: "2026-11-01T00:00:00Z" } }), NOW).text, /bounced/)
    assert.match(signInSummary(dto({ lockedUntil: "2026-12-02T10:55:00Z" }), NOW).text, /^Locked after too many wrong passwords until 10:55 UTC/)
    assert.match(signInSummary(dto({ resets: [{ id: "t", requestedAt: "2026-12-02T09:00:00Z", expiresAt: "2026-12-02T09:30:00Z", usedAt: null, state: "expired", by: "person", adminName: null }] }), NOW).text, /expired unused/)
    assert.match(signInSummary(dto({ emailVerified: false }), NOW).text, /isn't verified/)
    assert.equal(signInSummary(dto(), NOW).tone, "ok")
  })
})

describe("resetRefusal", () => {
  it("refuses demo, admin, deleting, suspended, restricted and bounced accounts, and the fourth send in an hour", () => {
    assert.equal(resetRefusal(dto()), null)
    assert.match(resetRefusal(dto({ demo: true }))!, /demo/)
    assert.match(resetRefusal(dto({ adminRole: "support", kind: "admin" }))!, /Security/)
    assert.match(resetRefusal(dto({ deletionPending: true }))!, /delete/)
    assert.match(resetRefusal(dto({ status: "suspended" }))!, /suspended/)
    assert.match(resetRefusal(dto({ status: "restricted" }))!, /restricted.*Forgot password/)
    assert.match(resetRefusal(dto({ bounced: { reason: "bounce", at: "2026-11-01T00:00:00Z" } }))!, /bounced/)
    assert.match(resetRefusal(dto({ adminSends: { lastHour: 3, limit: 3, nextAt: "2026-12-02T11:00:00Z" } }))!, /3 reset emails already/)
  })
})

describe("words", () => {
  it("masks the address and names providers", () => {
    assert.equal(maskEmail("jane.doe@gmail.com"), "j***@gmail.com")
    assert.equal(providerLabel("google"), "Google")
    assert.equal(providerLabel("auth0", "google-oauth2|123"), "Google")
    assert.equal(providerLabel("auth0", "facebook|9"), "Facebook")
  })
  it("the tray's confirmation line uses the real expiry", () => {
    const f = (iso: string) => iso.slice(11, 16)
    assert.equal(sentLine({ to: "j***@gmail.com", at: "2026-12-02T10:42:00Z", expiresAt: "2026-12-02T11:12:00Z", ttlMinutes: 30, created: true }, f, NOW), "Reset email sent to j***@gmail.com at 10:42 · expires in 30 minutes")
    assert.equal(sentLine({ to: "j***@gmail.com", at: "2026-12-02T10:42:00Z", expiresAt: "2026-12-02T11:42:00Z", ttlMinutes: 60, created: true }, f, NOW), "Reset email sent to j***@gmail.com at 10:42 · expires in 1 hour")
  })
})
