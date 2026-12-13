import assert from "node:assert/strict"
import test from "node:test"
import { authorizationServerMetadata, bearerChallenge, clientDisplayName, clientRedirect, MCP_SCOPE_READ, parseAuthorize, protectedResourceMetadata } from "./oauth"

const SITE = "https://yard.example"
const CLAUDE = "https://claude.ai/api/mcp/auth_callback"
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"

const query = (extra: Record<string, string | string[]> = {}) => {
  const q = new URLSearchParams()
  const base: Record<string, string | string[]> = { client_id: "mcc_abcdefgh12", redirect_uri: CLAUDE, response_type: "code", code_challenge: CHALLENGE, code_challenge_method: "S256", state: "s1", scope: MCP_SCOPE_READ, resource: `${SITE}/api/mcp`, ...extra }
  for (const [k, v] of Object.entries(base)) for (const one of [v].flat()) if (one !== "") q.append(k, one)
  return q
}

test("a well-formed request from a registered Claude client is accepted, read scope only", () => {
  const r = parseAuthorize(query(), [CLAUDE], SITE)
  assert.ok(r.ok)
  assert.equal(r.params.scope, MCP_SCOPE_READ)
  assert.equal(r.params.challenge, CHALLENGE)
  assert.equal(r.params.state, "s1")
})

test("an unknown client or unregistered redirect never redirects", () => {
  for (const r of [parseAuthorize(query(), null, SITE), parseAuthorize(query({ client_id: "not-a-client" }), [CLAUDE], SITE), parseAuthorize(query({ redirect_uri: "https://evil.example/cb" }), [CLAUDE, "https://evil.example/cb"], SITE), parseAuthorize(query({ redirect_uri: "https://claude.com/api/mcp/auth_callback" }), [CLAUDE], SITE)]) {
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.refusal.redirect, false)
  }
})

test("PKCE S256, response_type=code and the right resource are required", () => {
  const cases: [Record<string, string | string[]>, string][] = [
    [{ code_challenge: "" }, "invalid_request"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ scope: "yard.admin.write" }, "invalid_scope"],
    [{ resource: "https://other.example/api/mcp" }, "invalid_target"],
    [{ state: ["a", "b"] }, "invalid_request"],
  ]
  for (const [extra, error] of cases) {
    const r = parseAuthorize(query(extra), [CLAUDE], SITE)
    assert.equal(r.ok, false, JSON.stringify(extra))
    if (!r.ok) {
      assert.equal(r.refusal.error, error)
      assert.equal(r.refusal.redirect, true)
    }
  }
})

test("redirects go only to the allow-listed callbacks", () => {
  const u = new URL(clientRedirect(CLAUDE, { code: "c0de", state: "s1" }))
  assert.equal(u.searchParams.get("code"), "c0de")
  assert.equal(u.searchParams.get("state"), "s1")
  const denied = new URL(clientRedirect(CLAUDE, { error: "access_denied", state: null }))
  assert.equal(denied.searchParams.get("error"), "access_denied")
  assert.equal(denied.searchParams.has("state"), false)
  assert.throws(() => clientRedirect("https://evil.example/cb", { code: "x", state: null }))
})

test("client names are cleaned and never empty", () => {
  assert.equal(clientDisplayName("Claude <script>"), "Claude script")
  assert.equal(clientDisplayName(""), "MCP client")
  assert.equal(clientDisplayName(42), "MCP client")
  assert.ok(clientDisplayName("x".repeat(200)).length <= 60)
})

test("metadata points at this site's endpoints", () => {
  const as = authorizationServerMetadata(SITE)
  assert.equal(as.issuer, SITE)
  assert.equal(as.token_endpoint, `${SITE}/api/mcp/oauth/token`)
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"])
  assert.deepEqual(as.token_endpoint_auth_methods_supported, ["none"])
  const pr = protectedResourceMetadata(SITE)
  assert.equal(pr.resource, `${SITE}/api/mcp`)
  assert.deepEqual(pr.authorization_servers, [SITE])
  assert.match(bearerChallenge(SITE, "invalid_token"), /resource_metadata="https:\/\/yard\.example\/\.well-known\/oauth-protected-resource\/api\/mcp", error="invalid_token"/)
})
