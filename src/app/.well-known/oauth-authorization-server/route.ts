import { authorizationServerMetadata } from "@/lib/mcp/oauth"
import { getEnv } from "@/server/env"
import { route } from "@/server/http/route"

/** GET /.well-known/oauth-authorization-server (RFC 8414): how an MCP client signs in to the admin connector. Public, cached for an hour. */
export const GET = route({ auth: "public", cache: { public: 3600 } }, async () => Response.json(authorizationServerMetadata(getEnv().publicUrl)))
