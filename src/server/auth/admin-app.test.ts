import assert from "node:assert/strict"
import test from "node:test"
import { safeAdminNext } from "../../app/admin/sign-in/next-path"
import { adminAppExchangeBody, adminAppStartQuery } from "./contracts"
import { ADMIN_APP_COMPLETE_PATH, ADMIN_APP_MFA_FRESH_MS, ADMIN_APP_RESULTS, adminAppCompleteUrl, adminAppResultMessage, adminAppSignInPath, adminMfaFresh, isAdminAppReturnPath } from "../../lib/auth/admin-app"

const challenge = "a".repeat(43)

test("app-start takes exactly a known client and a 43-character base64url challenge", () => {
  assert.equal(adminAppStartQuery.safeParse({ client: "android", challenge }).success, true)
  assert.equal(adminAppStartQuery.safeParse({ client: "ios", challenge: "A-_".repeat(14) + "z" }).success, true)
  for (const bad of [
    { client: "web", challenge },
    { client: "android", challenge: "a".repeat(42) },
    { client: "android", challenge: "a".repeat(44) },
    { client: "android", challenge: `${"a".repeat(42)}=` },
    { client: "android", challenge: `${"a".repeat(42)}+` },
    { client: "android" },
    { challenge },
    { client: "android", challenge, actor: "admin" },
    { client: "android", challenge, next: "/admin" },
  ])
    assert.equal(adminAppStartQuery.safeParse(bad).success, false, JSON.stringify(bad))
})

test("app-exchange takes only code and verifier", () => {
  assert.equal(adminAppExchangeBody.safeParse({ code: "c", verifier: "v" }).success, true)
  assert.equal(adminAppExchangeBody.safeParse({ code: "c", verifier: "v", actor: "admin" }).success, false)
  assert.equal(adminAppExchangeBody.safeParse({ code: "c".repeat(513), verifier: "v" }).success, false)
})

test("the sign-in page accepts the app hand-off path exactly, and nothing like it", () => {
  assert.equal(safeAdminNext(ADMIN_APP_COMPLETE_PATH), ADMIN_APP_COMPLETE_PATH)
  assert.equal(isAdminAppReturnPath(ADMIN_APP_COMPLETE_PATH), true)
  for (const near of [
    `${ADMIN_APP_COMPLETE_PATH}?x=1`,
    `${ADMIN_APP_COMPLETE_PATH}#x`,
    `${ADMIN_APP_COMPLETE_PATH}/`,
    `${ADMIN_APP_COMPLETE_PATH}/../app-exchange`,
    "/api/auth/admin/app-start",
    "/api/auth/admin/app-exchange",
    "/api/auth/oauth/app-exchange",
    `//evil.example${ADMIN_APP_COMPLETE_PATH}`,
    `https://evil.example${ADMIN_APP_COMPLETE_PATH}`,
    ADMIN_APP_COMPLETE_PATH.toUpperCase(),
    ` ${ADMIN_APP_COMPLETE_PATH}`,
    "/api/session",
  ]) {
    assert.equal(isAdminAppReturnPath(near), false, near)
    assert.equal(safeAdminNext(near), "/admin", near)
  }
  // The existing rules are unchanged.
  assert.equal(safeAdminNext("/admin/orders?tab=open"), "/admin/orders?tab=open")
  assert.equal(safeAdminNext("/admin/sign-in"), "/admin")
  assert.equal(safeAdminNext(null), "/admin")
})

test("the sign-in page link comes back to app-complete and nowhere else", () => {
  const u = new URL(adminAppSignInPath(), "https://yard.example")
  assert.equal(u.pathname, "/admin/sign-in")
  assert.equal(u.searchParams.get("next"), ADMIN_APP_COMPLETE_PATH)
  assert.equal(safeAdminNext(u.searchParams.get("next")), ADMIN_APP_COMPLETE_PATH)
})

test("an authenticator code counts as fresh for 10 minutes", () => {
  const now = Date.UTC(2026, 11, 3, 12)
  assert.equal(ADMIN_APP_MFA_FRESH_MS, 10 * 60_000)
  assert.equal(adminMfaFresh(new Date(now), now), true)
  assert.equal(adminMfaFresh(new Date(now - 9 * 60_000), now), true)
  assert.equal(adminMfaFresh(new Date(now - ADMIN_APP_MFA_FRESH_MS), now), true)
  assert.equal(adminMfaFresh(new Date(now - ADMIN_APP_MFA_FRESH_MS - 1), now), false)
  assert.equal(adminMfaFresh(new Date(now - 60 * 60_000), now), false)
  assert.equal(adminMfaFresh(new Date(now + 2_000), now), true)
  assert.equal(adminMfaFresh(new Date(now + 60_000), now), false)
  assert.equal(adminMfaFresh(null, now), false)
  assert.equal(adminMfaFresh(undefined, now), false)
  assert.equal(adminMfaFresh(new Date("nope"), now), false)
  assert.equal(adminMfaFresh(new Date(now - 4 * 60_000).toISOString(), now), true)
})

test("the app's completion URL carries a code only on success", () => {
  const ok = new URL(adminAppCompleteUrl({ code: "c".repeat(43) }))
  assert.equal(ok.protocol, "yard:")
  assert.equal(ok.host, "admin")
  assert.equal(ok.pathname, "/complete")
  assert.equal(ok.searchParams.get("code"), "c".repeat(43))
  assert.equal(ok.searchParams.get("result"), "signed_in")
  assert.equal(ok.searchParams.get("message"), null)
  for (const result of ADMIN_APP_RESULTS) {
    const no = new URL(adminAppCompleteUrl({ result }))
    assert.equal(`${no.protocol}//${no.host}${no.pathname}`, "yard://admin/complete")
    assert.equal(no.searchParams.get("code"), null)
    assert.equal(no.searchParams.get("result"), result)
    assert.equal(no.searchParams.get("message"), adminAppResultMessage[result])
    assert.ok(adminAppResultMessage[result].length > 10)
  }
})
