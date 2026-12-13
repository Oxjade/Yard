import { metaOf } from "@/server/auth/http"
import { route } from "@/server/http/route"
import { OAuthError, startAuthorization } from "@/server/mcp/oauth"

/**
 * GET /api/mcp/oauth/authorize?response_type=code&client_id&redirect_uri&code_challenge&code_challenge_method=S256&state&scope&resource
 * Remembers the request (10 minutes) and sends the browser to /admin/connect?request=<handle>,
 * where an admin signs in (if needed) and answers. Parameter errors go back to the client's
 * redirect URI once that URI is known good; an unknown client or redirect URI is a plain 400 page
 * and never a redirect. src/lib/mcp/oauth.ts has the whole flow.
 */
const page = (status: number, text: string) => new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } })

export const GET = route({ auth: "public" }, async ({ req, ipHash }) => {
  try {
    const out = await startAuthorization(req.nextUrl.searchParams, metaOf(req, ipHash))
    if ("refusal" in out) return page(400, `Yard can't start this connection: ${out.refusal.description}`)
    return new Response(null, { status: 302, headers: { Location: out.redirect, "Cache-Control": "no-store" } })
  } catch (e) {
    if (e instanceof OAuthError) return page(e.status, e.description)
    throw e
  }
})
