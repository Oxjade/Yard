import { index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { oneOf, raw, tz } from "./columns"
import { users } from "./people"

/**
 * The admin MCP connector (src/server/mcp, src/lib/mcp/oauth.ts): Claude (or another MCP client
 * on the allow-listed callbacks) signs in to Yard with OAuth 2.1 + PKCE as one Control Center
 * admin. Plain Node (no server-only): drizzle-kit loads it.
 *
 * Every secret is stored as sha256 only: the request handle, the authorization code and the
 * access / refresh tokens. A grant is one admin's "Allow" for one client; revoking it (or the
 * admin losing their seat, being suspended or deleted) ends every token under it at once.
 */

export const MCP_TOKEN_KINDS = ["access", "refresh"] as const

/** A registered client (RFC 7591 dynamic registration, public clients only: no secret). */
export const mcpClients = pgTable("mcp_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** Exact redirect URIs, each one on the allow-list when registered (src/lib/mcp/oauth.ts). */
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull().default(raw("'[]'::jsonb")),
  /** The grant types it registered: refresh tokens only for a client that asked for refresh_token. */
  grantTypes: jsonb("grant_types").$type<string[]>().notNull().default(raw(`'["authorization_code","refresh_token"]'::jsonb`)),
  createdAt: tz("created_at").notNull().defaultNow(),
  lastUsedAt: tz("last_used_at"),
})

/**
 * One /authorize visit, then its code. The browser carries `handle` (sha256 here) to the consent
 * page; "Allow" stores the code's hash and the grant on the same row. Single use, short lived.
 */
export const mcpAuthRequests = pgTable(
  "mcp_auth_requests",
  {
    id: text("id").primaryKey(),
    handleHash: text("handle_hash").notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => mcpClients.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    challenge: text("challenge").notNull(),
    state: text("state"),
    scope: text("scope").notNull(),
    resource: text("resource"),
    createdAt: tz("created_at").notNull().defaultNow(),
    expiresAt: tz("expires_at").notNull(),
    /** Set when the admin answered (Allow or Deny): the request can't be answered twice. */
    decidedAt: tz("decided_at"),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    grantId: text("grant_id").references(() => mcpGrants.id, { onDelete: "cascade" }),
    codeHash: text("code_hash"),
    codeExpiresAt: tz("code_expires_at"),
    codeUsedAt: tz("code_used_at"),
  },
  (t) => [uniqueIndex("mcp_auth_requests_handle_ux").on(t.handleHash), uniqueIndex("mcp_auth_requests_code_ux").on(t.codeHash), index("mcp_auth_requests_expires_ix").on(t.expiresAt)],
)

/** One admin's consent for one client. */
export const mcpGrants = pgTable(
  "mcp_grants",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => mcpClients.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
    /** Refresh tokens never outlive this, however often they rotate. */
    expiresAt: tz("expires_at").notNull(),
    lastUsedAt: tz("last_used_at"),
    revokedAt: tz("revoked_at"),
    revokeReason: text("revoke_reason"),
  },
  (t) => [index("mcp_grants_user_ix").on(t.userId)],
)

/** Access tokens (1 hour) and refresh tokens (rotated on every use; a reused one revokes the grant). */
export const mcpTokens = pgTable(
  "mcp_tokens",
  {
    id: text("id").primaryKey(),
    grantId: text("grant_id")
      .notNull()
      .references(() => mcpGrants.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    tokenHash: text("token_hash").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
    expiresAt: tz("expires_at").notNull(),
    /** Refresh tokens only: set when it was exchanged. Presented again afterwards = reuse. */
    usedAt: tz("used_at"),
  },
  (t) => [uniqueIndex("mcp_tokens_hash_ux").on(t.tokenHash), index("mcp_tokens_grant_ix").on(t.grantId), index("mcp_tokens_expires_ix").on(t.expiresAt), oneOf("mcp_tokens_kind_ck", "kind", MCP_TOKEN_KINDS)],
)
