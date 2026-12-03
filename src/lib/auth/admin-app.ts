/**
 * Admin (Control Center) sign-in for the native apps: the pure parts, shared by the server routes
 * and the admin sign-in page (no "server-only", no node:crypto), so `tsx --test` checks them
 * (admin-app.test.ts).
 *
 * The app opens Admin with yard://admin. Sign-in happens on the website, with the Control Center's
 * own sign-in (email, password, then the authenticator code), and comes back to the app signed in
 * through a VERIFIED https link, never a custom scheme (any app can register yard://, so any app
 * could have received the code):
 *
 *  1. GET  /api/auth/admin/app-start?client=&challenge=   remembers the app and its challenge for
 *     this browser (10 min) and always sends it to /admin/sign-in?next=/api/auth/admin/app-complete.
 *     It never skips the sign-in and never touches the browser's own admin session.
 *  2. The sign-in page, in app hand-off mode (next = app-complete), always asks for the password and
 *     the authenticator code, even over an existing admin session in this browser (which the new
 *     sign-in replaces), never forwards on its own, and then asks "Open Yard Admin on your phone?".
 *     Only a tap on "Open the Yard app" navigates to app-complete: that is the consent, and the
 *     user gesture the browser needs before it hands a link to an app.
 *  3. GET  /api/auth/admin/app-complete                   needs a live web admin session (method
 *     password, not demo, not an app session) whose authenticator code was passed during THIS flow
 *     (at or after step 1, and at most 10 minutes ago). Mints a single-use code (2 min) bound to the
 *     challenge and to that session, then redirects to https://<site>/app/admin/complete?code=…; a
 *     refusal redirects to https://<site>/app/admin/complete?result=… (no code). Only the real Yard
 *     app receives that link: iOS through ASWebAuthenticationSession's https callback (Associated
 *     Domains, /.well-known/apple-app-site-association), Android through a verified App Link
 *     (autoVerify, /.well-known/assetlinks.json). Opened anywhere else it is a plain page that says
 *     to open it on the phone with the app (src/app/app/admin/complete, admin-app-callback-page.ts).
 *  4. POST /api/auth/admin/app-exchange { code, verifier } opens a NEW admin session (method
 *     admin_app) in the app's own cookie jar, carrying the source session's authenticator and
 *     re-auth times (never "now") and never outliving it. The source session must still be live.
 *
 * The shopper / brand hand-off (yard://auth/complete, /api/auth/oauth/app-exchange) stays closed
 * to admin accounts; this is the only way an app gets an admin session.
 */

/**
 * Where every admin app flow ends, success or not: this path on the site's own https origin
 * (adminAppCompleteUrl). There is no custom-scheme (yard://) admin callback any more.
 */
export const ADMIN_APP_CALLBACK_PATH = "/app/admin/complete"

/** Step 2. The one return path the admin sign-in page accepts outside /admin (next-path.ts). */
export const ADMIN_APP_COMPLETE_PATH = "/api/auth/admin/app-complete"

/** How long app-start's remembered { client, challenge } lives in this browser. */
export const ADMIN_APP_START_TTL_MS = 10 * 60_000

/** An admin session counts as freshly signed in for this long after its authenticator code. */
export const ADMIN_APP_MFA_FRESH_MS = 10 * 60_000

/**
 * Why a flow ended without a code:
 *  - expired: nothing remembered for this browser (app-start not opened here, older than 10 min, or already used);
 *  - not_signed_in: no Control Center session when app-complete ran;
 *  - reauth_required: the session's authenticator code wasn't passed during this flow (or is older than 10 minutes);
 *  - not_allowed: a demo, suspended or removed admin account, or a session that isn't a web sign-in;
 *  - rate_limited: too many starts from this address;
 *  - error: anything else.
 */
export const ADMIN_APP_RESULTS = ["expired", "not_signed_in", "reauth_required", "not_allowed", "rate_limited", "error"] as const
export type AdminAppResult = (typeof ADMIN_APP_RESULTS)[number]

/** The words for each refusal (the callback page shows them in a browser; the apps have their own). */
export const adminAppResultMessage: Record<AdminAppResult, string> = {
  expired: "This sign-in expired or was already used. Start again from the app.",
  not_signed_in: "You're not signed in to the Control Center. Start again from the app.",
  reauth_required: "Sign in to the Control Center again to continue. Start again from the app.",
  not_allowed: "This account can't open Admin in the app.",
  rate_limited: "Too many sign-in attempts. Wait a few minutes, then try again.",
  error: "Sign-in couldn't be completed. Try again.",
}

/** True only for the exact app-complete path: no query, no fragment, nothing around it. */
export const isAdminAppReturnPath = (raw: string | null | undefined) => raw === ADMIN_APP_COMPLETE_PATH

/** The Control Center sign-in page, set to come back to app-complete. */
export const adminAppSignInPath = () => `/admin/sign-in?next=${encodeURIComponent(ADMIN_APP_COMPLETE_PATH)}`

/**
 * Whether an admin session's authenticator code (session_auth.mfa_at) is within the 10-minute
 * cap (app-complete also needs it passed during this flow: adminMfaPassedDuringFlow). A missing time (demo session) is never fresh; a time more than a few
 * seconds in the future isn't trusted.
 */
export function adminMfaFresh(mfaAt: Date | string | number | null | undefined, now = Date.now(), windowMs = ADMIN_APP_MFA_FRESH_MS) {
  if (mfaAt === null || mfaAt === undefined) return false
  const at = mfaAt instanceof Date ? mfaAt.getTime() : new Date(mfaAt).getTime()
  if (!Number.isFinite(at)) return false
  const age = now - at
  return age >= -5_000 && age <= windowMs
}

/**
 * How a session that may approve an app hand-off was opened: the Control Center's web sign-in
 * (password, then the authenticator or a recovery code; session_auth records both as "password").
 * Never "admin_app" (an app session can't mint itself a successor), never "demo".
 */
export const ADMIN_APP_SOURCE_METHODS = ["password"] as const

/** session_auth.method of a session opened by POST /api/auth/admin/app-exchange. */
export const ADMIN_APP_SESSION_METHOD = "admin_app"

export const adminAppSourceMethodOk = (method: string | null | undefined) => !!method && (ADMIN_APP_SOURCE_METHODS as readonly string[]).includes(method)

const ms = (t: Date | string | number) => (t instanceof Date ? t.getTime() : new Date(t).getTime())

/**
 * Whether the authenticator code was passed during this flow: at or after the app-start that
 * began it, and still within the 10-minute window. A session that passed it before the app asked
 * (however recently) doesn't count, so an existing browser session never hands off by itself.
 */
export function adminMfaPassedDuringFlow(mfaAt: Date | string | number | null | undefined, startedAt: Date | string | number | null | undefined, now = Date.now()) {
  if (mfaAt === null || mfaAt === undefined || startedAt === null || startedAt === undefined) return false
  const at = ms(mfaAt)
  const start = ms(startedAt)
  if (!Number.isFinite(at) || !Number.isFinite(start)) return false
  return at >= start && adminMfaFresh(at, now)
}

/**
 * app-complete's verdict on the browser's admin session: null to hand off, else the refusal.
 * `session` null: no live admin session.
 */
export function adminAppSourceRefusal(
  session: { demo: boolean; method: string | null | undefined; mfaAt: Date | string | number | null | undefined } | null,
  startedAt: Date | string | number,
  now = Date.now(),
): AdminAppResult | null {
  if (!session) return "not_signed_in"
  if (session.demo || !adminAppSourceMethodOk(session.method)) return "not_allowed"
  if (!adminMfaPassedDuringFlow(session.mfaAt, startedAt, now)) return "reauth_required"
  return null
}

/**
 * The absolute lifetime (ms from `now`) of the app's new admin session: the admin policy's, but
 * never past the source session's own absolute expiry. Null when the source has already expired.
 */
export function adminAppSessionLifetimeMs(sourceAbsoluteExpiresAt: Date | string | number, policyAbsoluteMs: number, now = Date.now()) {
  const left = ms(sourceAbsoluteExpiresAt) - now
  if (!Number.isFinite(left) || left <= 0) return null
  return Math.min(policyAbsoluteMs, left)
}

/** Loopback hosts: a local development server (no app can verify one, so http stays http there). */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

/**
 * The origin of the admin callback for the site at `publicUrl` (YARD_PUBLIC_URL): always https, on
 * that host, whatever scheme or path the setting carries; plain http only for a loopback
 * development server. Null when `publicUrl` isn't an http(s) URL with a host (never a custom scheme).
 */
export function adminAppCallbackOrigin(publicUrl: string): string | null {
  let u: URL
  try {
    u = new URL(publicUrl)
  } catch {
    return null
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname || u.username || u.password) return null
  const scheme = u.protocol === "http:" && LOOPBACK.has(u.hostname) ? "http:" : "https:"
  return `${scheme}//${u.host}`
}

/**
 * https://<site>/app/admin/complete?… Success: `code` and result=signed_in. A refusal: `result`
 * only, never a code (the app and the page have their own words for each result). Throws when
 * `publicUrl` isn't a usable site URL: a misconfiguration, never a reason to fall back to yard://.
 */
export function adminAppCompleteUrl(publicUrl: string, p: { code: string } | { result: AdminAppResult }) {
  const origin = adminAppCallbackOrigin(publicUrl)
  if (!origin) throw new Error("[yard] admin app callback: YARD_PUBLIC_URL is not an http(s) URL")
  const q = new URLSearchParams()
  if ("code" in p) {
    q.set("code", p.code)
    q.set("result", "signed_in")
  } else {
    q.set("result", p.result)
  }
  return `${origin}${ADMIN_APP_CALLBACK_PATH}?${q.toString()}`
}
