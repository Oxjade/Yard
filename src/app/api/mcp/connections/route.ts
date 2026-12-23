import { route } from "@/server/http/route"
import { listConnections } from "@/server/mcp/oauth"

/** GET /api/mcp/connections: the signed-in admin's own live AI app connections (newest first), and the address an AI app is given to connect. */
export const GET = route({ auth: "admin", permission: "any_admin", rate: { key: "admin.mcp_connections", limit: 120, windowSec: 60 } }, async ({ actor }) => listConnections(actor))
