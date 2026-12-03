/**
 * Admin (Control Center) sign-in for the native apps: the pure parts, shared by the server routes
 * and the admin sign-in page (no "server-only", no node:crypto), so `tsx --test` checks them
 * (admin-app.test.ts).
 *
 * The app opens Admin with yard://admin. Sign-in happens on the website, with the Control Center's
 * own sign-in (email, password, then the authenticator code), and comes back to the app signed in:
 *
 *  1. GET  /api/auth/admin/app-start?client=&challenge=   remembers the app and its challenge for
 *     this browser (10 min), then sends it to /admin/sign-in?next=/api/auth/admin/app-complete, or
 *     straight to app-complete when this browser's admin session passed the authenticator within
 *     the last 10 minutes.
 *  2. GET  /api/auth/admin/app-complete                   mints a single-use code (2 min) bound to
 *     the challenge and redirects to yard://admin/complete?code=…; a refusal redirects to
 *     yard://admin/complete?result=…&message=… (no code).
 *  3. POST /api/auth/admin/app-exchange { code, verifier } opens a NEW admin session in the app's
 *     own cookie jar.
 *
 * The shopper / brand hand-off (yard://auth/complete, /api/auth/oauth/app-exchange) stays closed
 * to admin accounts; this is the only way an app gets an admin session.
 */

/** Where every admin app flow ends, success or not. */
export const ADMIN_APP_COMPLETE_URL = "yard://admin/complete"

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
 *  - reauth_required: the session's authenticator code is older than 10 minutes;
 *  - not_allowed: a demo, suspended or removed admin account;
 *  - rate_limited: too many starts from this address;
 *  - error: anything else.
 */
export const ADMIN_APP_RESULTS = ["expired", "not_signed_in", "reauth_required", "not_allowed", "rate_limited", "error"] as const
export type AdminAppResult = (typeof ADMIN_APP_RESULTS)[number]

/** The words the app shows for a result it doesn't know yet (sent as `message`). */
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
 * Whether an admin session's authenticator code (session_auth.mfa_at) is recent enough to hand off
 * without asking again. A missing time (demo session) is never fresh; a time more than a few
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
 * yard://admin/complete?… Success: `code` and result=signed_in. A refusal: `result` and `message`
 * (the words for that result), never a code.
 */
export function adminAppCompleteUrl(p: { code: string } | { result: AdminAppResult }) {
  const q = new URLSearchParams()
  if ("code" in p) {
    q.set("code", p.code)
    q.set("result", "signed_in")
  } else {
    q.set("result", p.result)
    q.set("message", adminAppResultMessage[p.result])
  }
  return `${ADMIN_APP_COMPLETE_URL}?${q.toString()}`
}
