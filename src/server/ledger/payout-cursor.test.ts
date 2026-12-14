import assert from "node:assert/strict"
import { after, before, describe, it } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/pglite"
import { migrate } from "drizzle-orm/pglite/migrator"
import { brands } from "../db/schema/brands"
import { payouts } from "../db/schema/ledger"
import { payoutCursorWhere, payoutOrder } from "./payout-cursor"

/*
 * Paging payouts with the (requestedAt, id) cursor (payout-cursor.ts), on a real in-memory database
 * with every migration: payouts that share one millisecond, and ones a few microseconds apart, are
 * all reached across page edges, each once.
 */
describe("payout paging cursor", () => {
  let pg: PGlite
  let d: ReturnType<typeof drizzle>
  const all: string[] = []

  before(async () => {
    pg = new PGlite()
    d = drizzle(pg)
    await migrate(d, { migrationsFolder: "drizzle" })
    await d.insert(brands).values({ id: "b_p", handle: "pay", name: "Pay", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: [], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    // 5 in one exact millisecond, 4 microseconds apart inside another millisecond, 3 on their own.
    const stamps = [
      ...Array.from({ length: 5 }, () => "2026-12-01T10:00:00.123000Z"),
      "2026-12-01T09:00:00.456001Z", "2026-12-01T09:00:00.456002Z", "2026-12-01T09:00:00.456500Z", "2026-12-01T09:00:00.456999Z",
      "2026-12-01T08:00:00Z", "2026-12-01T07:00:00Z", "2026-12-01T11:00:00Z",
    ]
    for (const [i, at] of stamps.entries()) {
      const id = `po_${String(i).padStart(2, "0")}`
      await d.insert(payouts).values({ id, brandId: "b_p", currency: "NGN", amountMinor: 100, requestedBy: "u_1", idempotencyKey: id })
      await d.execute(sql`update payouts set requested_at = ${at}::timestamptz where id = ${id}`)
      all.push(id)
    }
  })
  after(async () => pg.close())

  const page = async (size: number, cursor?: { before: Date; beforeId?: string }) =>
    d.select({ id: payouts.id, at: payouts.requestedAt }).from(payouts).where(cursor ? payoutCursorWhere(cursor.before, cursor.beforeId) : undefined).orderBy(...payoutOrder()).limit(size)

  for (const size of [1, 2, 3, 4, 5]) {
    it(`reaches every payout once in pages of ${size}`, async () => {
      const seen: string[] = []
      let cursor: { before: Date; beforeId: string } | undefined
      for (let guard = 0; guard < 50; guard++) {
        const rows = await page(size, cursor)
        if (!rows.length) break
        seen.push(...rows.map((r) => r.id))
        const last = rows.at(-1)!
        // What a client gets back: requestedAt as a millisecond ISO string, then sent again.
        cursor = { before: new Date(last.at.toISOString()), beforeId: last.id }
      }
      assert.deepEqual([...seen].sort(), [...all].sort())
      assert.equal(new Set(seen).size, seen.length)
    })
  }

  it("keeps newest first", async () => {
    const rows = await page(20)
    assert.equal(rows[0].id, "po_11")
    assert.deepEqual(rows.slice(1, 6).map((r) => r.id), ["po_04", "po_03", "po_02", "po_01", "po_00"])
  })
})
