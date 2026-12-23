import assert from "node:assert/strict"
import { test } from "node:test"
import { claudeAddLink, cursorAddLink, MCP_ADD_NAME } from "./add-links"
import { mcpResourceUrl } from "./oauth"

const ADDRESS = mcpResourceUrl("https://yardstore.space")

test("Claude's add link opens its custom connector form with Yard's name and address", () => {
  const url = new URL(claudeAddLink(ADDRESS))
  assert.equal(url.origin + url.pathname, "https://claude.ai/customize/connectors")
  assert.deepEqual(Object.fromEntries(url.searchParams), { modal: "add-custom-connector", connectorName: MCP_ADD_NAME, connectorUrl: "https://yardstore.space/api/mcp" })
  assert.ok(claudeAddLink(ADDRESS).includes("connectorUrl=https%3A%2F%2Fyardstore.space%2Fapi%2Fmcp"))
})

test("Cursor's add link carries the address as its base64 config", () => {
  const url = new URL(cursorAddLink(ADDRESS))
  assert.equal(url.origin + url.pathname, "https://cursor.com/install-mcp")
  assert.equal(url.searchParams.get("name"), MCP_ADD_NAME)
  assert.deepEqual(JSON.parse(atob(url.searchParams.get("config") ?? "")), { url: "https://yardstore.space/api/mcp" })
})
