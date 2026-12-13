import { metaOf } from "@/server/auth/http"
import { readCapped, route } from "@/server/http/route"
import { OAuthError, registerClient } from "@/server/mcp/oauth"

/**
 * POST /api/mcp/oauth/register: OAuth dynamic client registration (RFC 7591) for the admin MCP
 * connector. Public clients only (token_endpoint_auth_method none, PKCE), and every redirect URI
 * must be one of Claude's own callbacks (src/lib/mcp/oauth.ts MCP_REDIRECT_ALLOW_LIST), so a
 * registered client can't receive a code anywhere else. 10 per IP an hour. Registering grants
 * nothing: an admin still has to sign in and press Allow.
 */
export const POST = route({ auth: "public", csrf: false }, async ({ req, ipHash }) => {
  try {
    let body: unknown = {}
    try {
      body = JSON.parse(new TextDecoder().decode(await readCapped(req, 8 * 1024)) || "{}")
    } catch {
      throw new OAuthError(400, "invalid_client_metadata", "Send a JSON body.")
    }
    return Response.json(await registerClient(body, metaOf(req, ipHash)), { status: 201 })
  } catch (e) {
    if (e instanceof OAuthError) return Response.json({ error: e.error, error_description: e.description }, { status: e.status })
    throw e
  }
})
