import assert from "node:assert/strict"
import test from "node:test"
import { appForRedirect, authorizationServerMetadata, bearerChallenge, clientMayRefresh, clientRedirect, MCP_SCOPE_READ, parseAuthorize, parseRegistration, protectedResourceMetadata } from "./oauth"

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
  const u = new URL(clientRedirect(CLAUDE, { code: "c0de", state: "s1" }, SITE))
  assert.equal(u.searchParams.get("code"), "c0de")
  assert.equal(u.searchParams.get("state"), "s1")
  assert.equal(u.searchParams.get("iss"), SITE)
  const denied = new URL(clientRedirect(CLAUDE, { error: "access_denied", state: null }, SITE))
  assert.equal(denied.searchParams.get("error"), "access_denied")
  assert.equal(denied.searchParams.has("state"), false)
  assert.throws(() => clientRedirect("https://evil.example/cb", { code: "x", state: null }, SITE))
  const cursor = new URL(clientRedirect("cursor://anysphere.cursor-mcp/oauth/callback", { code: "c0de", state: "s1" }, SITE))
  assert.equal(cursor.searchParams.get("code"), "c0de")
})

test("each AI app's published callbacks, exactly, and nothing near them", () => {
  const ok: [string, string][] = [
    [CLAUDE, "Claude"],
    ["https://claude.com/api/mcp/auth_callback", "Claude"],
    ["https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT"],
    ["https://chatgpt.com/connector/oauth/AbC_12-x", "ChatGPT"],
    ["http://localhost:8787/callback", "Cursor"],
    ["cursor://anysphere.cursor-mcp/oauth/callback", "Cursor"],
    ["https://www.cursor.com/agents/mcp/oauth/callback", "Cursor"],
  ]
  for (const [uri, app] of ok) assert.equal(appForRedirect(uri), app, uri)
  const no = [
    "https://chatgpt.com/connector/oauth/",
    "https://chatgpt.com/connector/oauth/a/b",
    "https://chatgpt.com/connector/oauth/abc?x=1",
    "https://chatgpt.com/connector/oauth/abc#x",
    "https://chatgpt.com.evil.example/connector_platform_oauth_redirect",
    "https://evil.example/https://chatgpt.com/connector_platform_oauth_redirect",
    "http://chatgpt.com/connector_platform_oauth_redirect",
    "http://localhost:8788/callback",
    "http://localhost:8787/callback?x=1",
    "http://127.0.0.1:8787/callback",
    "https://claude.ai/api/mcp/auth_callback/",
    "cursor://evil/oauth/callback",
    42,
  ]
  for (const uri of no) assert.equal(appForRedirect(uri), null, String(uri))
})

test("a registration is named for the app its callbacks belong to, never its client_name", () => {
  const cursor = parseRegistration({ client_name: "Claude", redirect_uris: ["http://localhost:8787/callback", "cursor://anysphere.cursor-mcp/oauth/callback", "https://www.cursor.com/agents/mcp/oauth/callback"] })
  assert.ok(cursor.ok)
  assert.equal(cursor.name, "Cursor")
  const gpt = parseRegistration({ client_name: "Yard Admin", redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"] })
  assert.ok(gpt.ok)
  assert.equal(gpt.name, "ChatGPT")
  assert.equal(parseRegistration({ redirect_uris: [CLAUDE, "http://localhost:8787/callback"] }).ok, false)
})

test("metadata points at this site's endpoints", () => {
  const as = authorizationServerMetadata(SITE)
  assert.equal(as.issuer, SITE)
  assert.equal(as.authorization_response_iss_parameter_supported, true)
  assert.equal(as.token_endpoint, `${SITE}/api/mcp/oauth/token`)
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"])
  assert.deepEqual(as.token_endpoint_auth_methods_supported, ["none"])
  const pr = protectedResourceMetadata(SITE)
  assert.equal(pr.resource, `${SITE}/api/mcp`)
  assert.deepEqual(pr.authorization_servers, [SITE])
  assert.match(bearerChallenge(SITE, "invalid_token"), /resource_metadata="https:\/\/yard\.example\/\.well-known\/oauth-protected-resource\/api\/mcp", error="invalid_token"/)
})

test("registration repeats the grant types the client asked for", () => {
  const ask = (extra: Record<string, unknown>) => parseRegistration({ client_name: "Claude", redirect_uris: [CLAUDE], ...extra })
  const onlyCode = ask({ grant_types: ["authorization_code"] })
  assert.ok(onlyCode.ok)
  assert.deepEqual(onlyCode.grantTypes, ["authorization_code"])
  const none = ask({})
  assert.ok(none.ok)
  assert.deepEqual(none.grantTypes, ["authorization_code", "refresh_token"])
  const dup = ask({ grant_types: ["authorization_code", "refresh_token", "refresh_token"] })
  assert.ok(dup.ok)
  assert.deepEqual(dup.grantTypes, ["authorization_code", "refresh_token"])
  for (const grant_types of [[], ["refresh_token"], ["client_credentials"], ["authorization_code", "implicit"]]) assert.equal(ask({ grant_types }).ok, false, JSON.stringify(grant_types))
})

test("registration refuses other callbacks and confidential clients", () => {
  assert.equal(parseRegistration({ redirect_uris: ["https://evil.example/cb"] }).ok, false)
  assert.equal(parseRegistration({ redirect_uris: [] }).ok, false)
  assert.equal(parseRegistration({ redirect_uris: [CLAUDE], token_endpoint_auth_method: "client_secret_basic" }).ok, false)
  assert.equal(parseRegistration(null).ok, false)
})

test("only a client that registered refresh_token gets refresh tokens", () => {
  const reg = (grant_types?: string[]) => {
    const r = parseRegistration({ client_name: "Claude", redirect_uris: [CLAUDE], ...(grant_types ? { grant_types } : {}) })
    assert.ok(r.ok)
    return r.grantTypes
  }
  assert.equal(clientMayRefresh(reg(["authorization_code"])), false)
  assert.equal(clientMayRefresh(reg(["authorization_code", "refresh_token"])), true)
  assert.equal(clientMayRefresh(reg()), true)
})
