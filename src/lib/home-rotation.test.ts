import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { rotatePicks } from "./home-rotation"

const seq = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
const pool = Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, brandId: `b${i % 8}`, stock: i % 5 === 0 ? 0 : 3 }))
const inStock = (p: { stock: number }) => p.stock > 0

describe("home grid rotation", () => {
  it("changes between visits", () => {
    const a = rotatePicks(pool, 16, inStock, seq(1)).map((p) => p.id)
    const b = rotatePicks(pool, 16, inStock, seq(2)).map((p) => p.id)
    assert.equal(a.length, 16)
    assert.notDeepEqual(a, b)
  })
  it("puts in-stock first and caps each brand at 3", () => {
    const r = rotatePicks(pool, 16, inStock, seq(3))
    assert.ok(r.every(inStock))
    const per = new Map<string, number>()
    for (const p of r) per.set(p.brandId, (per.get(p.brandId) ?? 0) + 1)
    assert.ok([...per.values()].every((n) => n <= 3))
  })
  it("still fills the grid when one brand has everything", () => {
    const one = pool.map((p) => ({ ...p, brandId: "solo" }))
    assert.equal(rotatePicks(one, 16, inStock, seq(4)).length, 16)
  })
})
