import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { isControlCenter, OTHER_SCREEN, screenNamed, screenOf } from "./screens"

/** Every page.tsx as the address people open: groups like (market) left out, each changing part an example. */
function pages(): string[] {
  const root = path.join(process.cwd(), "src/app")
  const out: string[] = []
  const walk = (dir: string, address: string[]) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(dir, e.name), /^\(.*\)$/.test(e.name) ? address : [...address, e.name.startsWith("[") ? "boxy-tee-41" : e.name])
      else if (e.name === "page.tsx") out.push(`/${address.join("/")}`)
    }
  }
  walk(root, [])
  return out.sort()
}

/** Pages for developers only. They fall under "Another page" on purpose. */
const UNNAMED = ["/charts/dev-rank-badge", "/dev/components"]

describe("screen names", () => {
  it("every page of the site has a name of its own, or shares one on purpose", () => {
    const all = pages()
    assert.ok(all.length > 100, "the pages were found")
    const missing = all.filter((p) => ["other", "studio_other", "admin_other"].includes(screenOf(p).key) !== UNNAMED.includes(p))
    assert.deepEqual(missing, [], "add these to src/lib/screens.ts")
  })

  it("pages share a name only where it was meant", () => {
    const by = new Map<string, string[]>()
    for (const p of pages()) by.set(screenOf(p).key, [...(by.get(screenOf(p).key) ?? []), p])
    const shared = [...by].filter(([, list]) => list.length > 1).map(([key]) => key)
    assert.deepEqual(shared.sort(), [
      "account_link",
      "admin_brands",
      "admin_campaigns",
      "admin_newsletter",
      "admin_suggestions",
      "legal",
      "other",
      "studio_advertising",
      "studio_drop",
      "studio_locations",
      "studio_social",
      "studio_suggestions",
      "support",
    ])
  })

  it("says what the page is and never which one", () => {
    assert.deepEqual(screenOf("/products/boxy-tee"), { key: "product", name: "Product page" })
    assert.deepEqual(screenOf("/products/boxy-tee?size=m#reviews"), { key: "product", name: "Product page" })
    assert.deepEqual(screenOf("/brands/x"), { key: "brand", name: "Shop page" })
    assert.deepEqual(screenOf("/brands/x/"), { key: "brand", name: "Shop page" })
    assert.deepEqual(screenOf("/"), { key: "home", name: "Home" })
    assert.deepEqual(screenOf("/?from=app"), { key: "home", name: "Home" })
    assert.equal(screenOf("/orders/YD-1").key, screenOf("/you/orders/YD-1").key)
    assert.equal(screenOf("/studio/products/new").key, "studio_product_new")
    assert.equal(screenOf("/studio/products/p_1").key, "studio_product")
    assert.equal(screenOf("/studio/something/new").key, "studio_other")
    assert.equal(screenOf("/admin/something").key, "admin_other")
  })

  it("an address nobody knows is another page", () => {
    for (const p of ["/nope", "/products", "/products/a/b", "javascript:alert(1)", "/%00", "//evil.example/x/y"]) assert.deepEqual(screenOf(p), OTHER_SCREEN, p)
  })

  it("a stored key gets its words back", () => {
    for (const p of pages()) assert.deepEqual(screenNamed(screenOf(p).key), screenOf(p))
    assert.deepEqual(screenNamed("gone"), OTHER_SCREEN)
  })

  it("knows the Control Center's own pages", () => {
    assert.equal(isControlCenter("/admin"), true)
    assert.equal(isControlCenter("/admin/likes"), true)
    assert.equal(isControlCenter("/administrator"), false)
    assert.equal(isControlCenter("/studio"), false)
  })
})
