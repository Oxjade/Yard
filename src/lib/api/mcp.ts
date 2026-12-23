import { api } from "./client"

/* AI app connector (Admin › AI connections): the consent screen and the admin's own connections. */

export type McpConsentDto = {
  client: { name: string; redirectHost: string }
  admin: { name: string; role: string }
  access: "read"
  /** A demo admin can't connect outside development. */
  demoBlocked: boolean
  expiresAt: string
}

export type McpConnectionDto = { id: string; clientName: string; scope: string; createdAt: string; lastUsedAt: string | null; expiresAt: string }

export const mcpConsentKey = (request: string) => `admin:mcp:consent:${request}`
export function getMcpConsent(request: string) {
  return api<McpConsentDto>("/api/mcp/oauth/consent", { query: { request } })
}
export function decideMcpConsent(body: { request: string; decision: "allow" | "deny" }) {
  return api<{ redirectTo: string }>("/api/mcp/oauth/consent", { method: "POST", body })
}

/** `address`: what an AI app is given to connect (this site's /api/mcp). */
export type McpConnectionsDto = { address: string; connections: McpConnectionDto[] }

export const MCP_CONNECTIONS_KEY = "admin:mcp:connections"
export function getMcpConnections() {
  return api<McpConnectionsDto>("/api/mcp/connections")
}
export function disconnectMcp(id: string) {
  return api<{ ok: true }>(`/api/mcp/connections/${encodeURIComponent(id)}`, { method: "DELETE" })
}
