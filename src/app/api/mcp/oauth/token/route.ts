import { metaOf } from "@/server/auth/http"
import { readCapped, route } from "@/server/http/route"
import { exchangeToken, OAuthError } from "@/server/mcp/oauth"

/**
 * POST /api/mcp/oauth/token (application/x-www-form-urlencoded): grant_type=authorization_code
 * with code, code_verifier, redirect_uri and client_id, or grant_type=refresh_token with
 * refresh_token (rotated on every use; presenting a used one ends the whole connection).
 * Answers RFC 6749's JSON: { access_token, token_type: "Bearer", expires_in, refresh_token, scope }.
 */
const oauthJson = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache" } })

export const POST = route({ auth: "public", csrf: false }, async ({ req, ipHash }) => {
  try {
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) throw new OAuthError(400, "invalid_request", "Send the form as application/x-www-form-urlencoded.")
    const form = new URLSearchParams(new TextDecoder().decode(await readCapped(req, 8 * 1024)))
    return oauthJson(await exchangeToken(form, metaOf(req, ipHash)))
  } catch (e) {
    if (e instanceof OAuthError) return oauthJson({ error: e.error, error_description: e.description }, e.status)
    throw e
  }
})
