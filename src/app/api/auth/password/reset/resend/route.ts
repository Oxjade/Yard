import { tokenBody } from "@/server/auth/contracts"
import { metaOf } from "@/server/auth/http"
import { resendResetLink } from "@/server/auth/identity"
import { route } from "@/server/http/route"

/**
 * POST /api/auth/password/reset/resend { token } → { ok, to (masked), ttlMinutes }. "Send me a new
 * link" on an expired or used reset link: Forgot password for the address that link went to, under
 * the same per-IP and per-address limits (429 with Retry-After). 409 while the link still works;
 * 400 `fields.token` when Yard no longer has the link (use Forgot password).
 */
export const POST = route({ auth: "public", body: tokenBody, maxBody: 1024 }, async ({ req, body, ipHash }) => resendResetLink(body.token, metaOf(req, ipHash)))
