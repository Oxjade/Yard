import { z } from "zod"
import { metaOf } from "@/server/auth/http"
import { route } from "@/server/http/route"
import { disconnect } from "@/server/mcp/oauth"

/** DELETE /api/mcp/connections/{id}: ends one of the admin's own connections and every token on it, at once. Audited (admin.mcp_revoked). */
export const DELETE = route({ auth: "admin", permission: "any_admin", rate: { key: "admin.mcp_disconnect", limit: 30, windowSec: 600 } }, async ({ req, actor, params, ipHash }) =>
  disconnect(actor, z.string().min(1).max(80).parse(params.id), metaOf(req, ipHash)),
)
