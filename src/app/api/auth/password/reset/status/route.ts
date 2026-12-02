import { tokenBody } from "@/server/auth/contracts"
import { metaOf } from "@/server/auth/http"
import { resetLinkStatus } from "@/server/auth/identity"
import { route } from "@/server/http/route"

/**
 * POST /api/auth/password/reset/status { token } → { state: "ok" | "expired" | "used" | "invalid",
 * email (masked) | null, ttlMinutes, expiresAt? }. The /auth/reset page asks first, so an expired
 * link opens on "Send me a new link" instead of a form that can't work. A POST, so the token stays
 * out of URLs and logs.
 */
export const POST = route({ auth: "public", body: tokenBody, maxBody: 1024 }, async ({ req, body, ipHash }) => resetLinkStatus(body.token, metaOf(req, ipHash)))
