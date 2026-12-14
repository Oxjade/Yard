/**
 * The admin MCP connector's OAuth rules: the pure parts (no "server-only", no node:crypto), so
 * `tsx --test` checks them (oauth.test.ts). The flow:
 *
 *  1. POST /api/mcp/oauth/register     RFC 7591 dynamic registration. Public clients only (no
 *     secret, PKCE instead); every redirect URI must be one known AI app's callback (MCP_APPS).
 *  2. GET  /api/mcp/oauth/authorize    checks client_id, redirect_uri, response_type=code,
 *     code_challenge (S256 only), scope and resource, remembers the request (10 minutes) and sends
 *     the browser to /admin/connect?request=<handle>. A bad client or redirect URI never redirects.
 *  3. /admin/connect                   the Control Center page: signed out, the usual admin
 *     sign-in (password + authenticator) comes first. "Allow" needs the authenticator code again
 *     (step-up, 5 minutes), like refunds and payouts. It mints a single-use code (2 minutes).
 *  4. POST /api/mcp/oauth/token        authorization_code (+ code_verifier) or refresh_token.
 *     Access tokens last 1 hour; refresh tokens rotate on every use, a reused one revokes the whole
 *     grant, and no token outlives the grant (30 days).
 *  5. POST /api/mcp                    Authorization: Bearer <access token>. Every tool call
 *     re-reads the admin (still an admin, not suspended, not demo) and checks the role's
 *     permission for that tool, exactly like the matching Control Center API route.
 */

/** The one scope: read-only Control Center data. Write tools would get their own scope. */
export const MCP_SCOPE_READ = "yard.admin.read"
export const MCP_SCOPES = [MCP_SCOPE_READ] as const

export const MCP_PATH = "/api/mcp"
export const MCP_CONNECT_PAGE = "/admin/connect"

export const MCP_REQUEST_TTL_MS = 10 * 60_000
export const MCP_CODE_TTL_MS = 2 * 60_000
export const MCP_ACCESS_TTL_MS = 60 * 60_000
export const MCP_GRANT_TTL_MS = 30 * 24 * 60 * 60_000

/**
 * Where an authorization may send its code: the published OAuth callbacks of the AI apps Yard
 * accepts, exactly (ChatGPT's per-connector callback by a strict pattern). A client can't register
 * anything else, so a code is never handed to another site even with a forged request, and the app
 * the consent page names comes from this list, never from the name a client registers.
 *
 * Sources (checked 14 Dec 2026): Claude's custom connector docs; OpenAI Apps SDK, Build › Auth
 * (connector_platform_oauth_redirect with RFC 9207 `iss`, else connector/oauth/{callback_id});
 * Cursor staff on forum.cursor.com (localhost:8787 for the desktop app, cursor:// as its fallback,
 * cursor.com/agents for web and background agents).
 */
export const MCP_APPS = [
  { app: "Claude", exact: ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"] },
  { app: "ChatGPT", exact: ["https://chatgpt.com/connector_platform_oauth_redirect"], pattern: /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/ },
  { app: "Cursor", exact: ["http://localhost:8787/callback", "cursor://anysphere.cursor-mcp/oauth/callback", "https://www.cursor.com/agents/mcp/oauth/callback"] },
] as const satisfies readonly { app: string; exact: readonly string[]; pattern?: RegExp }[]

export type McpApp = (typeof MCP_APPS)[number]["app"]
export const MCP_APP_NAMES: readonly McpApp[] = MCP_APPS.map((a) => a.app)

/** The AI app a redirect URI belongs to, or null when it isn't one of their callbacks. */
export function appForRedirect(uri: unknown): McpApp | null {
  if (typeof uri !== "string") return null
  for (const a of MCP_APPS) {
    if ((a.exact as readonly string[]).includes(uri)) return a.app
    if ("pattern" in a && a.pattern.test(uri)) return a.app
  }
  return null
}

export const isAllowedRedirect = (uri: unknown): uri is string => appForRedirect(uri) !== null

/** RFC 7636: 43 to 128 unreserved characters. */
export const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/
/** base64url(sha256(verifier)), no padding. */
export const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/
/** Our own handles, codes and tokens: 32 random bytes, base64url. */
export const MCP_SECRET_RE = /^[A-Za-z0-9_-]{43}$/
/** Client ids are ours (newId("mcc")). */
export const MCP_CLIENT_ID_RE = /^mcc_[A-Za-z0-9_-]{8,40}$/

export type AuthorizeParams = {
  clientId: string
  redirectUri: string
  challenge: string
  state: string | null
  scope: string
  resource: string | null
}

/** Why /authorize can't go on. `redirect`: the error may go back to the client's (checked) redirect URI. */
export type AuthorizeRefusal = { error: string; description: string; redirect: boolean }

/** The MCP endpoint's absolute URL on this site, the only `resource` an authorization may name. */
export function mcpResourceUrl(publicUrl: string) {
  return new URL(MCP_PATH, publicUrl).toString()
}

const one = (q: URLSearchParams, key: string) => {
  const all = q.getAll(key)
  return all.length === 1 ? all[0] : all.length === 0 ? null : undefined
}

/**
 * Reads /authorize's query. Client and redirect URI first: until both are known good nothing is
 * sent anywhere (RFC 6749 §4.1.2.1). `registered` is the client's stored redirect URIs, or null
 * for an unknown client.
 */
export function parseAuthorize(q: URLSearchParams, registered: string[] | null, publicUrl: string): { ok: true; params: AuthorizeParams } | { ok: false; refusal: AuthorizeRefusal } {
  const clientId = one(q, "client_id")
  const redirectUri = one(q, "redirect_uri")
  if (!clientId || !MCP_CLIENT_ID_RE.test(clientId) || !registered) return { ok: false, refusal: { error: "invalid_client", description: "Unknown client.", redirect: false } }
  if (!redirectUri || !registered.includes(redirectUri) || !isAllowedRedirect(redirectUri)) return { ok: false, refusal: { error: "invalid_request", description: "redirect_uri isn't registered for this client.", redirect: false } }
  const bad = (error: string, description: string) => ({ ok: false as const, refusal: { error, description, redirect: true } })
  for (const key of ["response_type", "code_challenge", "code_challenge_method", "state", "scope", "resource"]) if (one(q, key) === undefined) return bad("invalid_request", `Send ${key} once.`)
  if (one(q, "response_type") !== "code") return bad("unsupported_response_type", "Only response_type=code is supported.")
  const challenge = one(q, "code_challenge")
  if (!challenge || !PKCE_CHALLENGE_RE.test(challenge)) return bad("invalid_request", "A PKCE code_challenge is required.")
  if (one(q, "code_challenge_method") !== "S256") return bad("invalid_request", "code_challenge_method must be S256.")
  const state = one(q, "state")
  if (state && state.length > 512) return bad("invalid_request", "state is too long.")
  const asked = (one(q, "scope") ?? "").split(" ").filter(Boolean)
  if (asked.some((s) => !(MCP_SCOPES as readonly string[]).includes(s))) return bad("invalid_scope", `Only ${MCP_SCOPES.join(" ")} is offered.`)
  const resource = one(q, "resource")
  if (resource && resource.replace(/\/$/, "") !== mcpResourceUrl(publicUrl).replace(/\/$/, "")) return bad("invalid_target", "resource must be this site's MCP endpoint.")
  return { ok: true, params: { clientId, redirectUri, challenge, state: state || null, scope: MCP_SCOPE_READ, resource: resource || null } }
}

/**
 * The redirect back to the client: `code` (and `state`), or an error, with `iss` (RFC 9207) so the
 * app can tell which server answered. Only ever to a checked, allow-listed URI.
 */
export function clientRedirect(redirectUri: string, p: { code: string; state: string | null } | { error: string; description?: string; state: string | null }, issuer: string) {
  if (!isAllowedRedirect(redirectUri)) throw new Error("[yard] mcp: refusing to redirect to a URI that isn't allow-listed")
  const u = new URL(redirectUri)
  if ("code" in p) u.searchParams.set("code", p.code)
  else {
    u.searchParams.set("error", p.error)
    if (p.description) u.searchParams.set("error_description", p.description)
  }
  if (p.state) u.searchParams.set("state", p.state)
  u.searchParams.set("iss", issuer)
  return u.toString()
}

export type Registration = { name: McpApp; redirectUris: string[]; grantTypes: ("authorization_code" | "refresh_token")[] }

/** A client gets and may use refresh tokens only if it registered refresh_token (RFC 7591 grant_types). */
export const clientMayRefresh = (grantTypes: readonly string[]) => grantTypes.includes("refresh_token")

/**
 * Checks an RFC 7591 registration body: public clients only, every redirect URI a callback of one
 * and the same AI app (which becomes the client's name, whatever client_name says), and grant types from the two offered, authorization_code always among them. The
 * response repeats the grant types the client asked for (both when it named none).
 */
export function parseRegistration(input: unknown): ({ ok: true } & Registration) | { ok: false; error: string; description: string } {
  const body = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const fail = (error: string, description: string) => ({ ok: false as const, error, description })
  const uris = body.redirect_uris
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 5) return fail("invalid_redirect_uri", "Send redirect_uris (1 to 5).")
  const apps = new Set(uris.map(appForRedirect))
  if (apps.has(null)) return fail("invalid_redirect_uri", `This server only issues codes to the OAuth callbacks of ${MCP_APP_NAMES.join(", ")}.`)
  if (apps.size > 1) return fail("invalid_redirect_uri", "All redirect_uris must belong to one app.")
  if ((body.token_endpoint_auth_method ?? "none") !== "none") return fail("invalid_client_metadata", "Only public clients (token_endpoint_auth_method none, with PKCE) are supported.")
  const asked: unknown[] = Array.isArray(body.grant_types) ? [...new Set(body.grant_types)] : ["authorization_code", "refresh_token"]
  if (!asked.every((g) => g === "authorization_code" || g === "refresh_token")) return fail("invalid_client_metadata", "Only authorization_code and refresh_token are supported.")
  if (!asked.includes("authorization_code")) return fail("invalid_client_metadata", "grant_types must include authorization_code.")
  return { ok: true, name: [...apps][0]!, redirectUris: [...new Set(uris)], grantTypes: asked as Registration["grantTypes"] }
}

/** RFC 8414 authorization server metadata for this site. */
export function authorizationServerMetadata(publicUrl: string) {
  const at = (p: string) => new URL(p, publicUrl).toString()
  return {
    issuer: new URL(publicUrl).origin,
    authorization_response_iss_parameter_supported: true,
    authorization_endpoint: at("/api/mcp/oauth/authorize"),
    token_endpoint: at("/api/mcp/oauth/token"),
    registration_endpoint: at("/api/mcp/oauth/register"),
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...MCP_SCOPES],
  }
}

/** RFC 9728 protected resource metadata for the MCP endpoint. */
export function protectedResourceMetadata(publicUrl: string) {
  return {
    resource: mcpResourceUrl(publicUrl),
    authorization_servers: [new URL(publicUrl).origin],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Yard Control Center",
  }
}

/** The WWW-Authenticate header on a 401 from the MCP endpoint (MCP authorization spec). */
export function bearerChallenge(publicUrl: string, error?: "invalid_token" | "insufficient_scope") {
  const meta = new URL("/.well-known/oauth-protected-resource/api/mcp", publicUrl).toString()
  return `Bearer resource_metadata="${meta}"${error ? `, error="${error}"` : ""}`
}
