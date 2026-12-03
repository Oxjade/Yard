import { completeAdminAppSignIn } from "@/server/auth/admin-app"
import { metaOf } from "@/server/auth/http"
import { route } from "@/server/http/route"

/**
 * GET /api/auth/admin/app-complete
 *
 * Where the Control Center sign-in comes back to for a native app (the sign-in page's only
 * accepted return path outside /admin). Needs what app-start remembered for this browser and a
 * live admin session whose authenticator code is at most 10 minutes old. Always a 302, never to
 * anything but the app:
 *  - yard://admin/complete?code=<43 chars>&result=signed_in: a single-use code (2 minutes) bound
 *    to the app's challenge; the app redeems it at POST /api/auth/admin/app-exchange;
 *  - yard://admin/complete?result=<expired|not_signed_in|reauth_required|not_allowed|error>&message=…
 *    (no code), each refusal logged once.
 * The remembered start is used up either way, and audit records admin.app_handoff_issued.
 */
const redirect = (to: string) => new Response(null, { status: 302, headers: { Location: to } })

export const GET = route({ auth: "public" }, async ({ req, ipHash }) => redirect(await completeAdminAppSignIn(metaOf(req, ipHash))))
