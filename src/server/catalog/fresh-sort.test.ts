import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { PGlite } from "@electric-sql/pglite"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/pglite"
import { migrate } from "drizzle-orm/pglite/migrator"
import { brands } from "../db/schema/brands"
import { catalogCategories, catalogProducts } from "../db/schema/catalog"
import { FRESH_SEED_MAX, publicProductsQuery } from "./contracts"
import { FRESH_DECAY_DAYS, FRESH_HASH_WEIGHT, FRESH_RECENCY_WEIGHT, freshHashSql, freshOrder, freshScoreSql, freshSort } from "./fresh-sql"

/*
 * sort=fresh on GET /api/catalog/products (catalog/fresh-sql.ts): the apps' For You feed, newest
 * pieces near the top and reshuffled by `seed` on every refresh. Covers the query contract, the
 * order on a real in-memory database with every migration (one seed is one fixed order that pages
 * without duplicates or gaps, another seed is another order, recent pieces rank high and older ones
 * still reach page 1), and listPublicProducts and the route itself through the real "server-only"
 * modules, in a child under the react-server condition on a throwaway database (filters, in stock
 * first, and that seeded pages never pile up in the in-process memo).
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.FRESH_SORT_CHILD
const DAY = 86_400_000
/** "Now" for the database tests: mid-afternoon UTC, so today's start is 15 hours back. */
const NOW = new Date("2026-11-20T15:00:00Z")

type ChildResult = {
  today: number
  pages: string[]
  whole: string[]
  again: string[]
  other: string[]
  total: number
  nextOffsets: (number | null)[]
  inStock: Record<string, boolean>
  categories: string[]
  cheap: { ids: string[]; maxPriceMinor: number }
  plain: string[]
  todaySeeded: string[]
  ignoredSeed: { newPlain: string[]; newSeeded: string[][] }
  memo: { before: number; afterSeeded: number; afterPlainFresh: number; afterNewWithSeeds: number }
  http: { ok: number; okIds: string[]; badSeed: number; badSeedField: string | null; newWithSeed: number; cacheControl: string | null }
}

if (!CHILD) {
  describe("sort=fresh: the query contract", () => {
    const parse = (q: Record<string, string>) => publicProductsQuery.safeParse(q)

    it("takes sort=fresh with or without a seed", () => {
      const seeded = parse({ sort: "fresh", seed: "42" })
      assert.ok(seeded.success)
      assert.equal(seeded.data.sort, "fresh")
      assert.equal(seeded.data.seed, 42)
      const plain = parse({ sort: "fresh" })
      assert.ok(plain.success)
      assert.equal(plain.data.seed, undefined)
      for (const seed of ["0", "7", String(FRESH_SEED_MAX), "007"]) assert.ok(parse({ sort: "fresh", seed }).success, seed)
      assert.equal(FRESH_SEED_MAX, 2_147_483_647)
    })

    it("refuses a seed that isn't a whole number from 0 to 2147483647", () => {
      for (const seed of ["-1", "1.5", "abc", "", "1e3", "0x10", String(FRESH_SEED_MAX + 1), "99999999999"]) {
        const r = parse({ sort: "fresh", seed })
        assert.equal(r.success, false, seed)
        assert.deepEqual(r.error?.issues.map((i) => i.path.join(".")), ["seed"], seed)
      }
    })

    it("accepts (and the listing ignores) a seed with the other sorts, as before", () => {
      for (const sort of ["new", "price_asc", "price_desc", "title"]) assert.ok(parse({ sort, seed: "5" }).success, sort)
      assert.equal(parse({ sort: "shuffle" }).success, false)
    })

    it("works alongside the other filters", () => {
      const r = parse({ sort: "fresh", seed: "9", category: "streetwear", brand: "b_x", maxPrice: "25000", inStock: "1", limit: "24", offset: "48" })
      assert.ok(r.success)
      assert.equal(r.data.offset, 48)
    })
  })

  describe("sort=fresh: the seed and the day", () => {
    it("defaults the seed to the UTC day number, the same all day, and measures ages from that day's start", () => {
      const start = freshSort(undefined, new Date("2026-11-20T00:00:00Z"))
      const end = freshSort(undefined, new Date("2026-11-20T23:59:59.999Z"))
      const next = freshSort(undefined, new Date("2026-11-21T00:00:00Z"))
      assert.equal(start.seed, Math.floor(Date.parse("2026-11-20T00:00:00Z") / DAY))
      assert.equal(end.seed, start.seed)
      assert.equal(next.seed, start.seed + 1)
      assert.equal(end.anchor.toISOString(), "2026-11-20T00:00:00.000Z")
    })

    it("keeps a client's seed (0 included)", () => {
      assert.equal(freshSort(0, NOW).seed, 0)
      assert.equal(freshSort(123, NOW).seed, 123)
      assert.equal(freshSort(123, NOW).anchor.toISOString(), "2026-11-20T00:00:00.000Z")
    })
  })

  describe("sort=fresh: the order on a real database", () => {
    let pg: PGlite
    let d: ReturnType<typeof drizzle>
    /** Product id → age in days at NOW. */
    const ages = new Map<string, number>()
    const ids: string[] = []

    before(async () => {
      pg = new PGlite()
      d = drizzle(pg)
      await migrate(d, { migrationsFolder: "drizzle" })
      await d.insert(catalogCategories).values({ slug: "streetwear", name: "Streetwear" })
      await d.insert(brands).values({ id: "b_f", handle: "fresh", name: "Fresh", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
      const product = async (id: string, ageDays: number, opts: { noPublishedAt?: boolean } = {}) => {
        const at = new Date(NOW.getTime() - ageDays * DAY)
        await d.insert(catalogProducts).values({ id, brandId: "b_f", slug: id, title: id, categorySlug: "streetwear", priceMinor: 100_000, currency: "NGN", status: "published", publishedAt: opts.noPublishedAt ? null : at, createdAt: at })
        ages.set(id, ageDays)
        ids.push(id)
      }
      // 14 pieces from the last week (two of them listed today), 15 from 1–4 weeks ago, 50 older.
      await product("p_new", 2 / 24)
      await product("p_today_early", 14 / 24)
      for (let i = 0; i < 12; i++) await product(`p_recent_${String(i).padStart(2, "0")}`, 1 + i * 0.5, { noPublishedAt: i === 3 })
      for (let i = 0; i < 15; i++) await product(`p_mid_${String(i).padStart(2, "0")}`, 8 + i * 1.3)
      for (let i = 0; i < 50; i++) await product(`p_old_${String(i).padStart(2, "0")}`, 30 + i * 3.4)
      // Edge cases: listed decades ago (exp() would underflow) and stamped in the future (clock skew).
      await product("p_ancient", 9_000)
      await product("p_future", -1)
    })
    after(async () => pg.close())

    const order = async (seed: number, page?: { limit: number; offset: number }) => {
      const q = d.select({ id: catalogProducts.id }).from(catalogProducts).orderBy(...freshOrder(freshSort(seed, NOW)))
      return (await (page ? q.limit(page.limit).offset(page.offset) : q)).map((r) => r.id)
    }
    const rankOf = (list: string[], id: string) => list.indexOf(id)
    const seeds = Array.from({ length: 200 }, (_, i) => i * 7919 + 1)

    it("scores each piece 0.55·exp(−ageDays/4) + 0.45·h, ages from the start of the UTC day, clamped at 0", async () => {
      assert.equal(FRESH_RECENCY_WEIGHT, 0.55)
      assert.equal(FRESH_HASH_WEIGHT, 0.45)
      assert.equal(FRESH_DECAY_DAYS, 4)
      const f = freshSort(31, NOW)
      const rows = await d.select({ id: catalogProducts.id, score: freshScoreSql(f), h: freshHashSql(f.seed) }).from(catalogProducts)
      assert.equal(rows.length, ids.length)
      const sinceAnchor = (NOW.getTime() - f.anchor.getTime()) / DAY
      for (const r of rows) {
        const age = Math.max(0, ages.get(r.id)! - sinceAnchor)
        const expected = 0.55 * Math.exp(-Math.min(age / 4, 60)) + 0.45 * Number(r.h)
        assert.ok(Math.abs(Number(r.score) - expected) < 1e-9, `${r.id}: ${r.score} vs ${expected}`)
      }
      // Listed today (or "in the future") counts as brand new.
      const byId = new Map(rows.map((r) => [r.id, r]))
      for (const id of ["p_new", "p_today_early", "p_future"]) assert.ok(Math.abs(Number(byId.get(id)!.score) - (0.55 + 0.45 * Number(byId.get(id)!.h))) < 1e-9, id)
    })

    it("hashes evenly over [0, 1)", async () => {
      const hs: number[] = []
      for (const seed of seeds.slice(0, 25)) hs.push(...(await d.select({ h: freshHashSql(seed) }).from(catalogProducts)).map((r) => Number(r.h)))
      assert.ok(hs.every((h) => h >= 0 && h < 1))
      const mean = hs.reduce((a, b) => a + b, 0) / hs.length
      assert.ok(Math.abs(mean - 0.5) < 0.03, `mean ${mean}`)
      for (let b = 0; b < 4; b++) {
        const share = hs.filter((h) => h >= b / 4 && h < (b + 1) / 4).length / hs.length
        assert.ok(Math.abs(share - 0.25) < 0.04, `quarter ${b}: ${share}`)
      }
    })

    it("gives one seed one fixed order over the whole catalogue, ties broken by id", async () => {
      const a = await order(42)
      const b = await order(42)
      assert.deepEqual(a, b)
      assert.deepEqual([...a].sort(), [...ids].sort())
    })

    it("pages through one seed's order with no duplicates or gaps", async () => {
      for (const seed of [42, 0, FRESH_SEED_MAX]) {
        const whole = await order(seed)
        for (const limit of [7, 24]) {
          const paged: string[] = []
          for (let offset = 0; offset < whole.length + limit; offset += limit) paged.push(...(await order(seed, { limit, offset })))
          assert.deepEqual(paged, whole, `seed ${seed}, limit ${limit}`)
          assert.equal(new Set(paged).size, ids.length)
        }
      }
    })

    it("gives another seed a visibly different order", async () => {
      const lists = await Promise.all(seeds.slice(0, 12).map((s) => order(s)))
      for (let i = 0; i < lists.length; i++)
        for (let j = i + 1; j < lists.length; j++) {
          const moved = lists[i].slice(0, 24).filter((id, k) => lists[j][k] !== id).length
          assert.ok(moved >= 16, `seeds ${seeds[i]} and ${seeds[j]}: only ${moved} of the first 24 places differ`)
        }
      // Neighbouring seeds are as different as any two.
      const [s41, s42] = [await order(41), await order(42)]
      assert.ok(s41.slice(0, 24).filter((id, k) => s42[k] !== id).length >= 16)
    })

    it("ranks a brand-new piece near the top for nearly every seed, and always above everything over a week old", async () => {
      const ranks: number[] = []
      const midRanks: number[] = []
      for (const seed of seeds) {
        const list = await order(seed)
        const rank = rankOf(list, "p_new")
        ranks.push(rank)
        midRanks.push(rankOf(list, "p_mid_05"))
        for (const [id, age] of ages) if (age > 7) assert.ok(rankOf(list, id) > rank, `seed ${seed}: ${id} (${age.toFixed(1)} days) above p_new`)
      }
      const topTenth = ranks.filter((r) => r < Math.ceil(ids.length / 10)).length / seeds.length
      assert.ok(topTenth >= 0.9, `brand-new piece in the top 10% for ${(topTenth * 100).toFixed(0)}% of seeds`)
      assert.ok(ranks.filter((r) => r < 24).length === seeds.length, "brand-new piece always on page 1")
      const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
      assert.ok(mean(ranks) < 5, `mean rank ${mean(ranks)}`)
      assert.ok(mean(midRanks) > 4 * mean(ranks), `a 2-week-old piece ranks ${mean(midRanks)} on average`)
    })

    it("still puts older pieces on page 1, a different few each refresh", async () => {
      const seen = new Set<string>()
      let withOld = 0
      let recentOnPage = 0
      for (const seed of seeds) {
        const page = await order(seed, { limit: 24, offset: 0 })
        const old = page.filter((id) => ages.get(id)! >= 30)
        if (old.length) withOld++
        for (const id of old) seen.add(id)
        recentOnPage += page.filter((id) => ages.get(id)! < 7).length
      }
      assert.ok(withOld / seeds.length >= 0.95, `page 1 had a piece over 30 days old for ${withOld} of ${seeds.length} seeds`)
      assert.ok(seen.size >= 45, `${seen.size} of 51 older pieces reached page 1`)
      // ...while most of last week's pieces are on it.
      assert.ok(recentOnPage / seeds.length >= 10, `${recentOnPage / seeds.length} of last week's pieces on page 1 on average`)
    })

    it("doesn't fail on a piece listed decades ago or stamped in the future", async () => {
      const list = await order(5)
      assert.ok(list.includes("p_ancient") && list.includes("p_future"))
      const [{ n }] = await d.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(catalogProducts).where(sql`${freshScoreSql(freshSort(5, NOW))} between 0 and 1`)
      assert.equal(n, ids.length)
    })
  })

  describe("sort=fresh: listPublicProducts and GET /api/catalog/products on the real server modules", () => {
    let r: ChildResult
    before(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-fresh-sort-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, FRESH_SORT_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
          encoding: "utf8",
          timeout: 240_000,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("{")).pop()
        r = JSON.parse(line!) as ChildResult
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it("pages one seed with no duplicates or gaps, total and nextOffset as for any sort", () => {
      assert.equal(r.total, 40)
      assert.equal(r.whole.length, 40)
      assert.deepEqual(r.pages, r.whole)
      assert.equal(new Set(r.pages).size, 40)
      assert.deepEqual(r.nextOffsets, [9, 18, 27, 36, null])
      assert.deepEqual(r.again, r.whole)
    })

    it("gives another seed another order", () => {
      assert.deepEqual([...r.other].sort(), [...r.whole].sort())
      assert.ok(r.other.filter((id, i) => r.whole[i] !== id).length >= 20)
    })

    it("lists pieces a shopper can buy first, as every sort does", () => {
      const flags = r.whole.map((id) => r.inStock[id])
      const firstOut = flags.indexOf(false)
      assert.ok(firstOut > 0)
      assert.ok(flags.slice(firstOut).every((f) => !f), "a sold-out piece above one in stock")
    })

    it("applies the filters (category, price) and keeps the seed's order within them", () => {
      assert.deepEqual(r.categories, ["fresh-test"])
      assert.ok(r.cheap.ids.length > 0 && r.cheap.ids.length < 40)
      assert.ok(r.cheap.maxPriceMinor <= 2_000_000)
      assert.deepEqual(r.cheap.ids, r.whole.filter((id) => r.cheap.ids.includes(id)))
    })

    it("without a seed uses today's (UTC) seed", () => {
      assert.ok(r.today > 20_000)
      assert.deepEqual(r.plain, r.todaySeeded)
    })

    it("ignores a seed with sort=new", () => {
      assert.equal(r.ignoredSeed.newPlain.length, 40)
      for (const seeded of r.ignoredSeed.newSeeded) assert.deepEqual(seeded, r.ignoredSeed.newPlain)
    })

    it("never memoises a client's seed, so refreshes can't grow the in-process memo", () => {
      assert.equal(r.memo.afterSeeded, r.memo.before, "seeded pages added memo entries")
      assert.equal(r.memo.afterPlainFresh, r.memo.afterSeeded + 1, "plain sort=fresh is memoised once")
      assert.equal(r.memo.afterNewWithSeeds, r.memo.afterPlainFresh + 1, "sort=new with different seeds shares one entry")
    })

    it("answers sort=fresh&seed=N on the route (cacheable as before), and 400 for a bad seed", () => {
      assert.equal(r.http.ok, 200)
      assert.deepEqual(r.http.okIds, r.whole.slice(0, 9))
      assert.match(r.http.cacheControl ?? "", /public, max-age=30, stale-while-revalidate=60/)
      assert.equal(r.http.badSeed, 400)
      assert.equal(r.http.badSeedField, "seed")
      assert.equal(r.http.newWithSeed, 200)
    })
  })
} else {
  async function run(): Promise<ChildResult> {
    const { db } = await import("../db")
    const { brands: B } = await import("../db/schema/brands")
    const { catalogCategories: C, catalogProducts: P, catalogVariants: V } = await import("../db/schema/catalog")
    const { listPublicProducts } = await import("./public")
    const { yard } = await import("../state")
    const { GET } = await import("../../app/api/catalog/products/route")
    const d = await db()

    await d.insert(C).values({ slug: "fresh-test", name: "Fresh test" }).onConflictDoNothing()
    await d.insert(C).values({ slug: "fresh-other", name: "Fresh other" }).onConflictDoNothing()
    await d.insert(B).values({ id: "b_fresh", handle: "freshbrand", name: "Fresh brand", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    const now = Date.now()
    const inStock: Record<string, boolean> = {}
    const product = async (id: string, category: string, ageDays: number, priceMinor: number, onHand: number) => {
      await d.insert(P).values({ id, brandId: "b_fresh", slug: id, title: id, categorySlug: category, priceMinor, currency: "NGN", status: "published", publishedAt: new Date(now - ageDays * DAY) })
      await d.insert(V).values({ id: `${id}_v`, productId: id, brandId: "b_fresh", sku: `${id}-v`, options: { Size: "M" }, onHand })
      inStock[id] = onHand > 0
    }
    // 40 pieces in the test category: ages 0–78 days, prices ₦10k–₦49k, every fifth sold out.
    for (let i = 0; i < 40; i++) await product(`pf_${String(i).padStart(2, "0")}`, "fresh-test", i * 2, 1_000_000 + ((i * 7) % 40) * 100_000, i % 5 === 4 ? 0 : 3)
    await product("pf_elsewhere", "fresh-other", 0, 1_000_000, 3)

    type Q = Parameters<typeof listPublicProducts>[0]
    const list = (q: Partial<Q>) => listPublicProducts({ sort: "fresh", limit: 24, offset: 0, category: "fresh-test", ...q } as Q)
    const listIds = async (q: Partial<Q>) => (await list(q)).products.map((p) => p.id)

    const pages: string[] = []
    const nextOffsets: (number | null)[] = []
    let total = 0
    for (let offset = 0; offset < 45; offset += 9) {
      const page = await list({ seed: 7, limit: 9, offset })
      pages.push(...page.products.map((p) => p.id))
      nextOffsets.push(page.nextOffset)
      total = page.total
    }
    const whole = await listIds({ seed: 7, limit: 60 })
    const again = await listIds({ seed: 7, limit: 60 })
    const other = await listIds({ seed: 8, limit: 60 })
    const categories = [...new Set((await list({ seed: 7, limit: 60 })).products.map((p) => p.category))]
    const cheapPage = await list({ seed: 7, limit: 60, maxPrice: 20_000 })

    const memoCount = () => [...(yard.memo?.keys() ?? [])].filter((k) => k.startsWith("catalog:list:")).length
    const before = memoCount()
    for (let s = 100; s < 130; s++) await list({ seed: s, limit: 24 })
    const afterSeeded = memoCount()
    const plain = await listIds({ limit: 60 })
    const afterPlainFresh = memoCount()
    const today = Math.floor(Date.now() / DAY)
    const todaySeeded = await listIds({ seed: today, limit: 60 })
    const newPlain = await listIds({ sort: "new", limit: 60 })
    const newSeeded: string[][] = []
    for (const seed of [1, 2, 3]) newSeeded.push(await listIds({ sort: "new", seed, limit: 60 }))
    const afterNewWithSeeds = memoCount()

    // The route itself: query parsing (one value per key), the contract, cache headers.
    const get = (qs: string) => GET(new Request(`http://localhost:3000/api/catalog/products?${qs}`, { headers: { "x-forwarded-for": "203.0.113.9" } }) as never)
    const ok = await get("sort=fresh&seed=7&category=fresh-test&limit=9")
    const okBody = (await ok.json()) as { products: { id: string }[] }
    const bad = await get("sort=fresh&seed=abc&category=fresh-test")
    const badBody = (await bad.json()) as { error?: { fields?: Record<string, string> } }
    const newWithSeed = await get("sort=new&seed=3&category=fresh-test")

    return {
      today,
      pages,
      whole,
      again,
      other,
      total,
      nextOffsets,
      inStock,
      categories,
      cheap: { ids: cheapPage.products.map((p) => p.id), maxPriceMinor: Math.max(...cheapPage.products.map((p) => p.priceMinor)) },
      plain,
      todaySeeded,
      ignoredSeed: { newPlain, newSeeded },
      memo: { before, afterSeeded, afterPlainFresh, afterNewWithSeeds },
      http: {
        ok: ok.status,
        okIds: okBody.products?.map((p) => p.id) ?? [],
        badSeed: bad.status,
        badSeedField: Object.keys(badBody.error?.fields ?? {})[0] ?? null,
        newWithSeed: newWithSeed.status,
        cacheControl: ok.headers.get("cache-control"),
      },
    }
  }
  // listPublicProducts and the route start with connection() (requestScope, §1.6 rule 1), which
  // needs a request scope: a static work store stands in for one, so it resolves at once. As Next's
  // server does at boot, AsyncLocalStorage goes on globalThis before any Next module loads.
  ;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage
  import("next/dist/server/app-render/work-async-storage.external")
    .then(({ workAsyncStorage }) => workAsyncStorage.run({ route: "/api/catalog/products", forceStatic: true } as never, run))
    .then(
    (r) => {
      process.stdout.write(`${JSON.stringify(r)}\n`)
      process.exit(0)
    },
    (e) => {
      process.stderr.write(`${String(e?.stack ?? e)}\n${e?.cause ? String(e.cause) : ""}`)
      process.exit(1)
    },
  )
}
