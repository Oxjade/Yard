import { z } from "zod"
import { metaOf } from "@/server/auth/http"
import { route } from "@/server/http/route"
import { decideRequest, describeRequest } from "@/server/mcp/oauth"

/**
 * The /admin/connect page's API (any signed-in admin; the session must have passed TOTP).
 * GET  ?request=<handle>: who is asking and what for (410 once expired or answered).
 * POST { request, decision: "allow" | "deny" }: Allow needs the authenticator code within the
 * last 5 minutes (403 fields.reauth = "required" otherwise; the page asks for the code and
 * retries). Answers { redirectTo }, the app's callback with the code or error=access_denied.
 * Audited: admin.mcp_connected / admin.mcp_connect_denied.
 */
const handle = z.string().regex(/^[A-Za-z0-9_-]{43}$/, { error: "This link isn't complete. Start again from the app." })

export const GET = route({ auth: "admin", permission: "any_admin", query: z.object({ request: handle }), rate: { key: "admin.mcp_consent", limit: 60, windowSec: 60 } }, async ({ actor, query }) =>
  describeRequest(actor, query.request),
)

export const POST = route(
  { auth: "admin", permission: "any_admin", body: z.strictObject({ request: handle, decision: z.enum(["allow", "deny"]) }), maxBody: 1024, rate: { key: "admin.mcp_consent", limit: 20, windowSec: 600 } },
  async ({ req, actor, body, ipHash }) => decideRequest(actor, body, metaOf(req, ipHash)),
)
