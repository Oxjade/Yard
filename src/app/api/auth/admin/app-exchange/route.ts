import { adminAppExchangeBody } from "@/server/auth/contracts"
import { exchangeAdminAppHandoff } from "@/server/auth/admin-app"
import { metaOf } from "@/server/auth/http"
import { route } from "@/server/http/route"

/**
 * POST /api/auth/admin/app-exchange { code, verifier }   (Origin: <site>, X-Yard-Client: 1, Content-Type: application/json)
 *
 * The native app's end of the Admin sign-in: `code` from https://<site>/app/admin/complete, `verifier` the
 * secret whose base64url(sha256) the app sent to /api/auth/admin/app-start as `challenge`. Opens a
 * NEW admin session for the app, exactly as the Control Center sign-in opens one (Set-Cookie
 * yard_a, __Host- prefixed on https; signed in with the password and the authenticator now), and
 * answers
 *   200 { status: "signed_in", actor: "admin", profile }
 * where `profile` is the admin profile GET /api/session returns. Audit: admin.signed_in and
 * admin.app_sign_in.
 * 400 invalid_code: unknown, used, expired, not an admin hand-off, the verifier doesn't match (a
 * wrong verifier doesn't spend the code), or the account is no longer an active, non-demo admin.
 * 429 when rate limited (30 tries per IP per 10 minutes, as for app-exchange).
 */
export const POST = route({ auth: "public", body: adminAppExchangeBody, maxBody: 2 * 1024 }, async ({ req, body, ipHash }) => exchangeAdminAppHandoff(body, metaOf(req, ipHash)))
