import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * GET /api/admin/overview's figures (overview-stats.ts overviewStats) on a real database: salesDaily
 * buckets paid sales by UTC day and currency over the same 30 days as `daily`, by the same rule as
 * sales30 (paid, partially refunded or refunded; pending and failed left out). overviewStats is
 * "server-only" and reads the app's database (db()), so it runs in a child under the react-server
 * condition, on a throwaway PGlite data directory with every migration applied. The orders use
 * test currencies (XTS, XXX) so the demo seed's own orders don't touch the figures checked here.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.OVERVIEW_STATS_CHILD
const CURRENCIES = ["XTS", "XXX"]

type Result = {
  today: string
  yesterday: string
  first: string
  days: string[]
  salesDaily: { day: string; currency: string; minor: number }[]
  sales30: { currency: string; minor: number }[]
}

if (!CHILD) {
  describe("admin overview salesDaily", () => {
    it("buckets paid sales by UTC day and currency over the 30 days of daily, adding up to sales30", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-overview-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, OVERVIEW_STATS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
          encoding: "utf8",
          timeout: 180_000,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("{")).pop()
        const r = JSON.parse(line!) as Result

        // The same 30 UTC days as daily, oldest first, today last.
        assert.equal(r.days.length, 30)
        assert.equal(r.days[0], r.first)
        assert.equal(r.days[29], r.today)

        // Midnight UTC belongs to the day it starts; a millisecond before it to the day before. The
        // window's first midnight is in, the millisecond before it out. Pending and failed are out.
        const mine = r.salesDaily.filter((e) => CURRENCIES.includes(e.currency))
        assert.deepEqual(mine, [
          { day: r.first, currency: "XTS", minor: 300 },
          { day: r.yesterday, currency: "XTS", minor: 400 },
          { day: r.today, currency: "XTS", minor: 1250 },
          { day: r.today, currency: "XXX", minor: 700 },
        ])

        // Per currency, the days add up to sales30.
        for (const c of CURRENCIES) {
          const total = mine.filter((e) => e.currency === c).reduce((s, e) => s + e.minor, 0)
          assert.equal(total, r.sales30.find((x) => x.currency === c)?.minor, c)
        }

        // Every entry (the seed's too) is one of daily's days, once per day and currency, in order.
        const keys = r.salesDaily.map((e) => `${e.day} ${e.currency}`)
        assert.equal(new Set(keys).size, keys.length)
        assert.deepEqual(keys, [...keys].sort())
        for (const e of r.salesDaily) {
          assert.ok(r.days.includes(e.day), e.day)
          assert.equal(typeof e.minor, "number")
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
} else {
  async function run(): Promise<Result> {
    const { db } = await import("../db")
    const { brands } = await import("../db/schema/brands")
    const { orderGroups, orderRefs } = await import("../db/schema/orders")
    const { orderStates } = await import("../db/schema/orders-v3")
    const { users } = await import("../db/schema/people")
    const { overviewStats } = await import("./overview-stats")
    const d = await db()
    const DAY = 86_400_000
    await d.insert(users).values({ id: "u_ov_shopper", kind: "shopper", name: "Overview Shopper", email: "u_ov_shopper@example.test", demo: false })
    await d.insert(brands).values({ id: "b_ov", handle: "ov-brand", name: "OV Brand", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    let n = 0
    const order = async (currency: string, totalMinor: number, paymentStatus: string, at: Date) => {
      const id = `or_ov_${++n}`
      await d.insert(orderGroups).values({ id: `og_ov_${n}`, customerId: "u_ov_shopper", reference: `YD-OV-${n}` })
      await d.insert(orderRefs).values({ id, groupId: `og_ov_${n}`, reference: `YD-OV-${n}-1`, brandId: "b_ov", customerId: "u_ov_shopper", placedAt: at, status: "paid", paid: paymentStatus !== "pending", currency, subtotalMinor: totalMinor, shippingMinor: 0, totalMinor, items: [], shipToCountry: "NG", source: "browser" })
      await d.insert(orderStates).values({ orderRefId: id, brandId: "b_ov", customerId: "u_ov_shopper", currency, totalMinor, paymentStatus, createdAt: at, updatedAt: at })
    }
    const key = (t: number) => new Date(t).toISOString().slice(0, 10)

    // Orders are placed against today's UTC midnight; too close to the next one, wait it out so the
    // window can't move between placing them and reading the figures.
    const toMidnight = Date.parse(`${key(Date.now())}T00:00:00Z`) + DAY - Date.now()
    if (toMidnight < 15_000) await new Promise((r) => setTimeout(r, toMidnight + 100))
    const startToday = Date.parse(`${key(Date.now())}T00:00:00Z`)
    const since30 = startToday - 29 * DAY
    await order("XTS", 1000, "paid", new Date(startToday))
    await order("XTS", 250, "partially_refunded", new Date(startToday + 1))
    await order("XXX", 700, "paid", new Date(startToday + 2))
    await order("XTS", 999, "pending", new Date(startToday + 3))
    await order("XTS", 400, "refunded", new Date(startToday - 1))
    await order("XTS", 888, "failed", new Date(startToday - 2))
    await order("XTS", 300, "paid", new Date(since30))
    await order("XTS", 5000, "paid", new Date(since30 - 1))
    const s = await overviewStats()
    return { today: key(startToday), yesterday: key(startToday - DAY), first: key(since30), days: s.daily.map((x) => x.day), salesDaily: s.salesDaily, sales30: s.sales30 }
  }
  run().then(
    (r) => {
      process.stdout.write(`${JSON.stringify(r)}\n`)
      process.exit(0)
    },
    (e) => {
      process.stderr.write(String(e?.stack ?? e))
      process.exit(1)
    },
  )
}
