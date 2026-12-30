import assert from "node:assert/strict"
import { describe, it } from "node:test"
import nextConfig from "../../../next.config"

/**
 * Retired public pages answer with a permanent redirect, never a 404: search engines had already
 * found them, and a 404 shows up in Search Console as pages that can't be indexed. The comparison
 * pages (/alternatives and /alternatives/<name>) were live on 20 Dec 2026 and removed that day.
 */
describe("retired pages", () => {
  it("/alternatives and every page under it redirect permanently to /sell", async () => {
    const config = nextConfig("phase-production-server")
    const rules = (await config.redirects?.()) ?? []
    for (const source of ["/alternatives", "/alternatives/:path*"]) {
      const rule = rules.find((r) => r.source === source)
      assert.ok(rule, `a redirect for ${source}`)
      assert.equal(rule.destination, "/sell")
      assert.equal(rule.permanent, true)
      assert.equal(rule.has, undefined, "applies on the main address, not only on www.")
    }
  })
})
