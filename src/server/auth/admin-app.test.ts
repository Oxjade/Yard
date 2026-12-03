import assert from "node:assert/strict"
import test from "node:test"
import { safeAdminNext } from "../../app/admin/sign-in/next-path"
import { adminSignInView } from "../../app/admin/sign-in/sign-in-view"
import { adminAppExchangeBody, adminAppStartQuery } from "./contracts"
import {
  ADMIN_APP_COMPLETE_PATH,
  ADMIN_APP_MFA_FRESH_MS,
  ADMIN_APP_RESULTS,
  ADMIN_APP_SESSION_METHOD,
  adminAppCompleteUrl,
  adminAppResultMessage,
  adminAppSessionLifetimeMs,
  adminAppSignInPath,
  adminAppSourceMethodOk,
  adminAppSourceRefusal,
  adminMfaFresh,
  adminMfaPassedDuringFlow,
  isAdminAppReturnPath,
} from "../../lib/auth/admin-app"
import { AUTH_METHODS } from "../db/schema/identity"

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

const T0 = Date.UTC(2026, 11, 3, 12)
const MIN = 60_000

test("the authenticator must be passed during this flow: at or after the start, within 10 minutes", () => {
  const start = new Date(T0)
  // Passed before the app asked, however recently: never counts (no silent hand-off of an existing session).
  assert.equal(adminMfaPassedDuringFlow(new Date(T0 - 1), start, T0 + MIN), false)
  assert.equal(adminMfaPassedDuringFlow(new Date(T0 - 30_000), start, T0 + MIN), false)
  // At or after the start, and fresh.
  assert.equal(adminMfaPassedDuringFlow(new Date(T0), start, T0 + MIN), true)
  assert.equal(adminMfaPassedDuringFlow(new Date(T0 + 2 * MIN), start, T0 + 3 * MIN), true)
  assert.equal(adminMfaPassedDuringFlow(new Date(T0 + 2 * MIN).toISOString(), start.toISOString(), T0 + 3 * MIN), true)
  // The 10-minute cap still applies.
  assert.equal(adminMfaPassedDuringFlow(new Date(T0 + MIN), start, T0 + MIN + ADMIN_APP_MFA_FRESH_MS), true)
  assert.equal(adminMfaPassedDuringFlow(new Date(T0 + MIN), start, T0 + MIN + ADMIN_APP_MFA_FRESH_MS + 1), false)
  // Missing or broken times never count.
  assert.equal(adminMfaPassedDuringFlow(null, start, T0), false)
  assert.equal(adminMfaPassedDuringFlow(new Date(T0), null, T0), false)
  assert.equal(adminMfaPassedDuringFlow(new Date("nope"), start, T0), false)
  assert.equal(adminMfaPassedDuringFlow(new Date(T0), new Date("nope"), T0), false)
})

test("only a website sign-in may approve a hand-off: never an app session, never demo", () => {
  assert.equal(ADMIN_APP_SESSION_METHOD, "admin_app")
  assert.ok((AUTH_METHODS as readonly string[]).includes(ADMIN_APP_SESSION_METHOD), "admin_app is an allowed session_auth method")
  assert.equal(adminAppSourceMethodOk("password"), true)
  for (const m of ["admin_app", "demo", "google", "apple", "auth0", "magic_link", "invite", "email_verification", "yard_setup", "claim", "", null, undefined]) assert.equal(adminAppSourceMethodOk(m), false, String(m))

  const fresh = { demo: false, method: "password", mfaAt: new Date(T0 + MIN) }
  assert.equal(adminAppSourceRefusal(fresh, new Date(T0), T0 + 2 * MIN), null)
  assert.equal(adminAppSourceRefusal(null, new Date(T0), T0 + 2 * MIN), "not_signed_in")
  assert.equal(adminAppSourceRefusal({ ...fresh, method: "admin_app" }, new Date(T0), T0 + 2 * MIN), "not_allowed")
  assert.equal(adminAppSourceRefusal({ ...fresh, method: "demo" }, new Date(T0), T0 + 2 * MIN), "not_allowed")
  assert.equal(adminAppSourceRefusal({ ...fresh, method: null }, new Date(T0), T0 + 2 * MIN), "not_allowed")
  assert.equal(adminAppSourceRefusal({ ...fresh, demo: true }, new Date(T0), T0 + 2 * MIN), "not_allowed")
  // The live bug's case: an older browser session (authenticator before the start) is asked again, never handed off.
  assert.equal(adminAppSourceRefusal({ ...fresh, mfaAt: new Date(T0 - MIN) }, new Date(T0), T0 + 2 * MIN), "reauth_required")
  assert.equal(adminAppSourceRefusal({ ...fresh, mfaAt: null }, new Date(T0), T0 + 2 * MIN), "reauth_required")
  assert.equal(adminAppSourceRefusal(fresh, new Date(T0), T0 + 12 * MIN), "reauth_required")
})

test("the app's session never outlives the session that approved it", () => {
  const policy = 7 * 24 * 60 * MIN
  assert.equal(adminAppSessionLifetimeMs(new Date(T0 + 3 * MIN), policy, T0), 3 * MIN)
  assert.equal(adminAppSessionLifetimeMs(new Date(T0 + 30 * 24 * 60 * MIN), policy, T0), policy)
  assert.equal(adminAppSessionLifetimeMs(new Date(T0 + policy), policy, T0), policy)
  assert.equal(adminAppSessionLifetimeMs(new Date(T0), policy, T0), null)
  assert.equal(adminAppSessionLifetimeMs(new Date(T0 - 1), policy, T0), null)
  assert.equal(adminAppSessionLifetimeMs(new Date("nope"), policy, T0), null)
  assert.equal(adminAppSessionLifetimeMs(new Date(T0 + 5 * MIN).toISOString(), policy, T0), 5 * MIN)
})

test("the sign-in page in app hand-off mode never forwards an existing session", () => {
  const base = { status: "ready" as const, signedIn: true, hold: false, signedInHere: false }
  // App mode: an existing admin session in this browser still gets the form, whatever the session check says.
  for (const status of ["loading", "ready", "error"] as const)
    for (const signedIn of [false, true]) assert.equal(adminSignInView({ ...base, appMode: true, status, signedIn }), "form", `${status} ${signedIn}`)
  // After a sign-in on this page: the "Open Yard Admin on your phone?" step, never a redirect.
  assert.equal(adminSignInView({ ...base, appMode: true, signedInHere: true }), "open_app")
  // Recovery codes on screen (first enrolment) come first.
  assert.equal(adminSignInView({ ...base, appMode: true, signedInHere: true, hold: true }), "form")
  for (const v of [true, false]) for (const h of [true, false]) for (const sh of [true, false]) assert.notEqual(adminSignInView({ ...base, appMode: true, signedIn: v, hold: h, signedInHere: sh }), "forward")
  // Normal mode is unchanged: a signed-in admin goes straight on.
  assert.equal(adminSignInView({ ...base, appMode: false }), "forward")
  assert.equal(adminSignInView({ ...base, appMode: false, hold: true }), "form")
  assert.equal(adminSignInView({ ...base, appMode: false, signedIn: false }), "form")
  assert.equal(adminSignInView({ ...base, appMode: false, status: "loading" }), "skeleton")
  assert.equal(adminSignInView({ ...base, appMode: false, status: "error" }), "error")
  // The page decides app mode from the same allow-list as next.
  assert.equal(isAdminAppReturnPath(safeAdminNext(new URL(adminAppSignInPath(), "https://yard.example").searchParams.get("next"))), true)
  assert.equal(isAdminAppReturnPath(safeAdminNext("/admin/orders")), false)
})
