import assert from "node:assert/strict"
import { describe, it } from "node:test"
import nextConfig from "../../../next.config"
import { publicOrigin } from "./url"

/**
 * One address for search engines: Google indexed yardstore.space and www.yardstore.space as two
 * sites (Search Console, Nov 2026), splitting their rankings. The bare domain is the main one
 * (YARD_PUBLIC_URL; sign-in and every write trust only it, src/server/http/csrf.ts), so www. must
 * keep answering with a permanent redirect to it, path included. Caddy does the same in front
 * (server-scripts/yard-quickstart.sh); this keeps the app's own redirect from being dropped.
 */
describe("one address", () => {
  it("www.<domain> redirects permanently to the bare domain, keeping the path", async () => {
    const config = nextConfig("phase-production-server")
    const rules = (await config.redirects?.()) ?? []
    const www = rules.find((r) => r.has?.some((h) => h.type === "host" && typeof h.value === "string" && new RegExp(`^${h.value}$`).test("www.yardstore.space")))
    assert.ok(www, "a redirect for www. hosts")
    assert.equal(www.source, "/:path*")
    assert.equal(www.destination, "https://:domain/:path*")
    assert.equal(www.permanent, true)
    const host = www.has!.find((h) => h.type === "host")!
    const named = new RegExp(`^${host.value}$`).exec("www.yardstore.space")
    assert.equal(named?.groups?.domain, "yardstore.space")
    assert.equal(new RegExp(`^${host.value}$`).test("yardstore.space"), false, "the bare domain itself is never redirected")
  })

  it("canonical, sitemap and structured data URLs are built from YARD_PUBLIC_URL as set", () => {
    assert.equal(publicOrigin({ YARD_PUBLIC_URL: "https://yardstore.space/" }), "https://yardstore.space")
  })
})
