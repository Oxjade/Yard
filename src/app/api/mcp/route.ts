import { bearerChallenge } from "@/lib/mcp/oauth"
import { getEnv } from "@/server/env"
import { readCapped, route } from "@/server/http/route"
import { authenticateBearer } from "@/server/mcp/oauth"
import { handleMessage } from "@/server/mcp/protocol"

/**
 * POST /api/mcp: the admin MCP connector (Streamable HTTP, stateless, JSON responses).
 * Authorization: Bearer <access token from /api/mcp/oauth/token>. No token, or one that is expired,
 * revoked or whose admin is no longer eligible: 401 with WWW-Authenticate pointing at
 * /.well-known/oauth-protected-resource/api/mcp, which is how the app finds the sign-in.
 * A browser Origin other than this site's is refused (DNS rebinding); server clients send none.
 * GET (an SSE stream) and DELETE (a session) are 405: this server keeps no stream or session.
 * Tools, permissions and audit: src/server/mcp/tools.ts and protocol.ts.
 */
const MAX_BODY = 64 * 1024

const unauthorized = (error?: "invalid_token") =>
  Response.json({ error: "invalid_token", error_description: "Connect Yard again from the app." }, { status: 401, headers: { "WWW-Authenticate": bearerChallenge(getEnv().publicUrl, error), "Cache-Control": "no-store" } })

export const POST = route({ auth: "public", csrf: false }, async ({ req, requestId, ipHash }) => {
  const origin = req.headers.get("origin")
  if (origin && origin !== new URL(getEnv().publicUrl).origin) return Response.json({ error: "forbidden" }, { status: 403 })
  const header = req.headers.get("authorization")
  if (!header) return unauthorized()
  const caller = await authenticateBearer(header)
  if (!caller) return unauthorized("invalid_token")
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Send Content-Type: application/json." } }, { status: 415 })
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(await readCapped(req, MAX_BODY)))
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } }, { status: 400 })
  }
  const reply = await handleMessage(raw, caller, { requestId, ipHash })
  return reply.status === 202 ? new Response(null, { status: 202 }) : Response.json(reply.body)
})

const notAllowed = () => new Response(null, { status: 405, headers: { Allow: "POST" } })
export const GET = route({ auth: "public" }, async () => notAllowed())
export const DELETE = route({ auth: "public", csrf: false }, async () => notAllowed())
