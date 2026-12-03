import { adminAppStartQuery } from "@/server/auth/contracts"
import { startAdminAppSignIn } from "@/server/auth/admin-app"
import { metaOf } from "@/server/auth/http"
import { route } from "@/server/http/route"

/**
 * GET /api/auth/admin/app-start?client=android|ios&challenge=<43>
 *
 * The native app's way into Admin (yard://admin), opened in the in-app browser (Custom Tab /
 * ASWebAuthenticationSession). Remembers the app and its challenge for this browser for 10 minutes
 * (an httpOnly SameSite=Lax cookie, yard_admin_app, __Host- prefixed on https, naming a server
 * row), then 302:
 *  - to /admin/sign-in?next=/api/auth/admin/app-complete, always: the Control Center's own sign-in
 *    in app hand-off mode, which asks for the password and the authenticator code even when this
 *    browser is already signed in to Admin, then asks before opening the app. Nothing is skipped,
 *    and this browser's own admin session is left as it is (a GET signs nobody out);
 *  - https://<site>/app/admin/complete?result=rate_limited after too many starts from one address.
 * Bad parameters (client not android|ios, challenge not /^[A-Za-z0-9_-]{43}$/): 400 JSON.
 * Admin only: shopper and brand app sign-in is /api/auth/oauth/{provider}/app-start.
 */
const redirect = (to: string) => new Response(null, { status: 302, headers: { Location: to } })

export const GET = route({ auth: "public", query: adminAppStartQuery }, async ({ req, query, ipHash }) => redirect(await startAdminAppSignIn({ client: query.client, challenge: query.challenge }, metaOf(req, ipHash))))
