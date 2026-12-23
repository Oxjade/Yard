import assert from "node:assert/strict"
import { test } from "node:test"
import { suggestBrands, type PublicBrandCard, type PublicBrandsParams } from "./api/public-brands"

/** 40 listed brands, b0 the newest: b0 to b9 sell fashion, b10 to b19 sneakers, the rest neither. */
const listed = Array.from({ length: 40 }, (_, i) => ({ id: `b${i}`, categories: i < 10 ? ["fashion"] : i < 20 ? ["sneakers"] : ["beauty"] })) as PublicBrandCard[]
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `b${from + i}`)

async function suggest(categories: string[], skip: string[], count = 4) {
  const asked: PublicBrandsParams[] = []
  const brands = await suggestBrands(categories, skip, count, async (q) => {
    asked.push(q)
    const all = listed.filter((b) => !q.category || b.categories.includes(q.category))
    return { brands: all.slice(0, q.limit), total: all.length, nextOffset: null }
  })
  return { ids: brands.map((b) => b.id), asked }
}

test("following none: the newest in the first category they picked, asked for once", async () => {
  const r = await suggest(["fashion", "sneakers"], [])
  assert.deepEqual(r.ids, range(0, 4))
  assert.deepEqual(r.asked, [{ category: "fashion", sort: "new", limit: 6 }])
})

test("brands they follow make room for others in the category, not for a shorter row", async () => {
  // The six the welcome step suggests.
  assert.deepEqual((await suggest(["fashion", "sneakers"], range(0, 6))).ids, range(6, 10))
  assert.deepEqual((await suggest(["fashion", "sneakers"], range(0, 8))).ids, ["b8", "b9", "b10", "b11"], "then the next category")
})

test("following every brand in their categories, the newest on Yard come next", async () => {
  assert.deepEqual((await suggest(["fashion", "sneakers"], range(0, 20))).ids, range(20, 24))
  assert.deepEqual((await suggest([], range(0, 38))).ids, ["b38", "b39"], "and only what there is")
})

test("no brand twice, and never more than the server gives at once", async () => {
  const r = await suggest(["sneakers", "sneakers"], range(12, 20), 6)
  assert.deepEqual(r.ids, ["b10", "b11", ...range(0, 4)])
  assert.ok((await suggest(["fashion"], Array.from({ length: 200 }, (_, i) => `x${i}`))).asked.every((q) => q.limit! <= 60))
})
