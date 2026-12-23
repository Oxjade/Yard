/**
 * Where "Add" on Admin › AI connections goes (/admin/connect): each app's own page for adding a
 * connection, with Yard's address filled in where the app allows it. The app still asks the admin
 * to confirm, then sends them back to /admin/connect to allow it; the address itself is public.
 *
 * Sources (checked 23 Dec 2026): Claude docs, Connectors › Directory vs custom ("Custom connector
 * install link"); Cursor docs, MCP install links (base64 of the mcp.json entry; the web page also
 * shows the manual steps when the app doesn't open); OpenAI docs, Add custom MCP server (from
 * Plugins, with no link that fills it in, so the address is copied first).
 */
export const MCP_ADD_NAME = "Yard Control Center"

export function claudeAddLink(address: string) {
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(MCP_ADD_NAME)}&connectorUrl=${encodeURIComponent(address)}`
}

export function cursorAddLink(address: string) {
  return `https://cursor.com/install-mcp?name=${encodeURIComponent(MCP_ADD_NAME)}&config=${encodeURIComponent(btoa(JSON.stringify({ url: address })))}`
}

export const CHATGPT_PLUGINS_URL = "https://chatgpt.com/plugins"
