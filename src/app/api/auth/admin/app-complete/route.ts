import { completeAdminAppSignIn } from "@/server/auth/admin-app"
import { metaOf } from "@/server/auth/http"
import { route } from "@/server/http/route"

/**
 * GET /api/auth/admin/app-complete
 *
 * Where the Control Center sign-in hands a native app its admin sign-in. The sign-in page links
 * here only after the person signed in on that page (password and authenticator, during this
 * flow) and then tapped "Open the Yard app": the tap is the consent, and the user gesture the
 * browser needs before it hands the https callback to the app. Needs what app-start remembered for
 * this browser and a live web admin session (not demo, not an app session) whose authenticator
 * code was passed at or after that start and at most 10 minutes ago. Always a 302, and only ever to
 * the site's own https callback (never yard://, and no parameter can choose another target), which
 * only the verified Yard app receives (ASWebAuthenticationSession's https callback on iOS, a
 * verified App Link on Android; see /.well-known/*):
 *  - https://<site>/app/admin/complete?code=<43 chars>&result=signed_in: a single-use code
 *    (2 minutes) bound to the app's challenge and to the approving session; the app redeems it at
 *    POST /api/auth/admin/app-exchange;
 *  - https://<site>/app/admin/complete?result=<expired|not_signed_in|reauth_required|not_allowed|error>
 *    (no code), each refusal logged, and audited (admin.app_handoff_refused) when it follows a real start.
 * Opened in a browser instead of the app, that address is a page saying to open it on the phone
 * where the Yard app is installed; it never shows the code. The remembered start is used up either
 * way; audit records admin.app_handoff_issued with the hand-off id and the approving session id.
 */
const redirect = (to: string) => new Response(null, { status: 302, headers: { Location: to, "Cache-Control": "no-store" } })

export const GET = route({ auth: "public" }, async ({ req, ipHash }) => redirect(await completeAdminAppSignIn(metaOf(req, ipHash), req.headers.get("sec-fetch-site"))))
