import { protectedResourceMetadata } from "@/lib/mcp/oauth"
import { getEnv } from "@/server/env"
import { route } from "@/server/http/route"

/** GET /.well-known/oauth-protected-resource/api/mcp (RFC 9728, path form): the admin MCP endpoint and who issues its tokens. */
export const GET = route({ auth: "public", cache: { public: 3600 } }, async () => Response.json(protectedResourceMetadata(getEnv().publicUrl)))
