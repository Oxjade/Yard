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
import { categories } from "../../lib/data/catalog"
import { FOR_YOU_INTERESTS, FOR_YOU_LOOKS, FOR_YOU_MAX_INTERESTS, FOR_YOU_MAX_LOOKS, FRESH_SEED_MAX, publicProductsQuery } from "./contracts"
import {
  FOR_YOU_EXTRA_MATCH_WEIGHT,
  FOR_YOU_MATCH_SHARE,
  FRESH_DECAY_DAYS,
  FRESH_HASH_WEIGHT,
  FRESH_RECENCY_WEIGHT,
  forYouOrder,
  forYouSlotHashSql,
  freshHashSql,
  freshOrder,
  freshScoreSql,
  freshSort,
  type ForYouPicks,
} from "./fresh-sql"

/*
 * sort=fresh on GET /api/catalog/products (catalog/fresh-sql.ts): the apps' For You feed, newest
 * pieces near the top and reshuffled by `seed` on every refresh. Covers the query contract, the
 * order on a real in-memory database with every migration (one seed is one fixed order that pages
 * without duplicates or gaps, another seed is another order, recent pieces rank high and older ones
 * still reach page 1), and listPublicProducts and the route itself through the real "server-only"
 * modules, in a child under the react-server condition on a throwaway database (filters, in stock
 * first, and that seeded pages never pile up in the in-process memo).
 *
 * For You: the `interests` / `looks` contract (unknown slugs dropped, never a 400), the personalised
 * order on a live-shaped catalogue (exactly the plain order without picks, the placement formula,
 * 3 of every 4 places to the picks with fresh discovery in the 4th, today's picked piece near the
 * top, follows, double matches, paging), and on the real modules: in stock first, the memo, and the
 * route with a real shopper session cookie (follows added, private caching, Vary: Cookie).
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
  forYou: ForYouChild
}

/** The For You half of the child's run (catalogue tagged foryou-test, seed 7 unless stated). */
type ForYouChild = {
  pieces: Record<string, { category: string; brandId: string; inStock: boolean; ageDays: number }>
  plain: string[]
  jewelry: { whole: string[]; paged: string[]; total: number; nextOffsets: (number | null)[]; pages: string[][] }
  emptyPicks: string[]
  looksOnly: string[]
  memo: { before: number; afterPersonal: number; afterPlain: number; afterPersonalAgain: number; afterLooksOnly: number }
  noSeed: { personal: string[]; plain: string[]; personalAgain: string[]; personalToday: string[]; plainToday: string[] }
  follows: { pages: string[][]; withJewelry: string[]; noFollows: string[] }
  http: {
    picks: { status: number; ids: string[]; cacheControl: string | null; vary: string | null }
    junk: { status: number; ids: string[] }
    newSort: { status: number; ids: string[]; vary: string | null; plainNew: string[] }
    signedIn: { status: number; ids: string[]; cacheControl: string | null; vary: string | null; expected: string[]; cookieName: string }
    signedInNew: { status: number; ids: string[]; cacheControl: string | null }
    forged: { status: number; ids: string[]; cacheControl: string | null }
  }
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

  describe("For You: interests and looks in the query contract", () => {
    // The route hands an array field every value sent (readQuery), so a single `interests=a,b` arrives as ["a,b"].
    const parse = (q: Record<string, string | string[]>) => publicProductsQuery.safeParse(q)

    it("takes a comma list of category slugs and of looks", () => {
      const r = parse({ sort: "fresh", seed: "4", interests: ["fashion,art-design"], looks: ["streetwear,vintage"] })
      assert.ok(r.success)
      assert.deepEqual(r.data.interests, ["fashion", "art-design"])
      assert.deepEqual(r.data.looks, ["streetwear", "vintage"])
      const none = parse({ sort: "fresh" })
      assert.ok(none.success)
      assert.equal(none.data.interests, undefined)
      assert.equal(none.data.looks, undefined)
    })

    it("drops unknown and malformed slugs (never a 400), trims, lower-cases, de-duplicates and merges a repeated key", () => {
      const r = parse({ sort: "fresh", interests: [" Fashion , fashion,ART-DESIGN,shoes,,%%,drop table;,art_design,jewelry", "beauty"], looks: ["goth,LUXURY, minimalist ,minimalist,", "x".repeat(5000)] })
      assert.ok(r.success)
      assert.deepEqual(r.data.interests, ["fashion", "art-design", "jewelry", "beauty"])
      assert.deepEqual(r.data.looks, ["luxury", "minimalist"])
      for (const junk of [[""], [","], ["unknown"], [Array.from({ length: 2000 }, (_, i) => `c${i}`).join(",")]]) {
        const j = parse({ sort: "fresh", interests: junk, looks: junk })
        assert.ok(j.success, String(junk).slice(0, 40))
        assert.deepEqual(j.data.interests, [])
        assert.deepEqual(j.data.looks, [])
      }
    })

    it("knows every marketplace category and the seven looks, at most 12 and 7", () => {
      assert.deepEqual([...FOR_YOU_INTERESTS].sort(), categories.map((c) => c.slug).sort())
      assert.deepEqual([...FOR_YOU_LOOKS].sort(), ["avant-garde", "contemporary", "experimental", "luxury", "minimalist", "streetwear", "vintage"])
      assert.equal(FOR_YOU_MAX_INTERESTS, 12)
      assert.equal(FOR_YOU_MAX_LOOKS, 7)
      const all = parse({ sort: "fresh", interests: [[...FOR_YOU_INTERESTS, ...FOR_YOU_INTERESTS].join(",")], looks: [[...FOR_YOU_LOOKS].reverse().join(",")] })
      assert.ok(all.success)
      assert.deepEqual(all.data.interests, FOR_YOU_INTERESTS)
      assert.deepEqual(all.data.looks, [...FOR_YOU_LOOKS].reverse())
    })

    it("accepts (and the listing ignores) them with the other sorts", () => {
      for (const sort of ["new", "price_asc", "price_desc", "title"]) assert.ok(parse({ sort, interests: ["fashion"], looks: ["vintage"] }).success, sort)
    })
  })

  describe("For You: the personalised order on a real database", () => {
    let pg: PGlite
    let d: ReturnType<typeof drizzle>
    type Piece = { id: string; category: string; brandId: string; age: number }
    const pieces = new Map<string, Piece>()
    const none = { interests: [], brandIds: [] }

    before(async () => {
      pg = new PGlite()
      d = drizzle(pg)
      await migrate(d, { migrationsFolder: "drizzle" })
      for (const slug of ["fashion", "streetwear", "jewelry", "accessories", "art-design"]) await d.insert(catalogCategories).values({ slug, name: slug })
      for (const id of ["b_big", "b_jw", "b_art", "b_new"]) await d.insert(brands).values({ id, handle: id.slice(2), name: id, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["fashion"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
      const product = async (id: string, category: string, brandId: string, age: number) => {
        const at = new Date(NOW.getTime() - age * DAY)
        await d.insert(catalogProducts).values({ id, brandId, slug: id, title: id, categorySlug: category, priceMinor: 100_000, currency: "NGN", status: "published", publishedAt: at, createdAt: at })
        pieces.set(id, { id, category, brandId, age })
      }
      // Shaped like the live catalogue: a big brand's bulk import 10–40 days old, a jewelry brand,
      // two art prints, and a few pieces from the last days, two of them today.
      const old = (i: number) => 10 + ((i * 7) % 31)
      for (let i = 0; i < 60; i++) await product(`q_fa_${String(i).padStart(2, "0")}`, "fashion", "b_big", old(i))
      for (let i = 0; i < 50; i++) await product(`q_st_${String(i).padStart(2, "0")}`, "streetwear", "b_big", old(i + 3))
      for (let i = 0; i < 24; i++) await product(`q_jw_${String(i).padStart(2, "0")}`, "jewelry", "b_jw", old(i + 5))
      for (let i = 0; i < 8; i++) await product(`q_ac_${i}`, "accessories", "b_jw", old(i + 11))
      await product("q_jw_recent_a", "jewelry", "b_jw", 2)
      await product("q_jw_recent_b", "jewelry", "b_jw", 3)
      await product("q_jw_today", "jewelry", "b_jw", 2 / 24)
      for (const [i, age] of [20, 26].entries()) await product(`q_art_${i}`, "art-design", "b_art", age)
      for (const [i, age] of [0.5, 1, 2, 3.5, 5].entries()) await product(`q_new_${i}`, i % 2 ? "streetwear" : "fashion", "b_new", age)
      await product("q_fa_today", "fashion", "b_new", 3 / 24)
    })
    after(async () => pg.close())

    const order = async (seed: number, picks: ForYouPicks, page?: { limit: number; offset: number }) => {
      const q = d.select({ id: catalogProducts.id }).from(catalogProducts).orderBy(...forYouOrder(freshSort(seed, NOW), picks, sql`true`))
      return (await (page ? q.limit(page.limit).offset(page.offset) : q)).map((r) => r.id)
    }
    const plain = async (seed: number) => (await d.select({ id: catalogProducts.id }).from(catalogProducts).orderBy(...freshOrder(freshSort(seed, NOW)))).map((r) => r.id)
    const seeds = Array.from({ length: 200 }, (_, i) => i * 7919 + 1)
    const jewelry = { interests: ["jewelry"], brandIds: [] }
    const isJewelry = (id: string) => pieces.get(id)!.category === "jewelry"

    it("without picks, or with picks nothing here matches, is exactly the plain fresh order", async () => {
      assert.equal(FOR_YOU_MATCH_SHARE, 0.75)
      assert.equal(FOR_YOU_EXTRA_MATCH_WEIGHT, 0.2)
      for (const seed of seeds.slice(0, 20)) {
        const base = await plain(seed)
        assert.deepEqual(await order(seed, none), base)
        assert.deepEqual(await order(seed, { interests: ["beauty", "technology"], brandIds: ["b_nobody"] }), base)
      }
    })

    it("places each piece by the formula: rank on its side, r / 0.75 if it matches, else (j + u) / 0.25", async () => {
      const picks = { interests: ["jewelry", "art-design"], brandIds: ["b_jw", "b_new"] }
      for (const seed of seeds.slice(0, 25)) {
        const f = freshSort(seed, NOW)
        const rows = await d.select({ id: catalogProducts.id, score: freshScoreSql(f), u: forYouSlotHashSql(f.seed) }).from(catalogProducts)
        const m = (id: string) => Number(picks.interests.includes(pieces.get(id)!.category)) + Number(picks.brandIds.includes(pieces.get(id)!.brandId))
        const side = (matched: boolean) =>
          rows
            .filter((r) => m(r.id) > 0 === matched)
            .map((r) => ({ id: r.id, matched, key: Number(r.score) + 0.2 * Math.max(m(r.id) - 1, 0), u: Number(r.u) }))
            .sort((a, b) => b.key - a.key || (a.id < b.id ? -1 : 1))
            .map((r, rank) => ({ ...r, place: matched ? rank / 0.75 : (rank + r.u) / 0.25 }))
        const expected = [...side(true), ...side(false)].sort((a, b) => a.place - b.place || Number(b.matched) - Number(a.matched) || (a.id < b.id ? -1 : 1)).map((r) => r.id)
        assert.deepEqual(await order(seed, picks), expected, `seed ${seed}`)
        assert.ok(rows.every((r) => Number(r.u) >= 0 && Number(r.u) < 1))
      }
    })

    it("gives the picks 3 of every 4 places while they last, the 4th to a piece outside them at a seeded spot (never a block's 1st)", async () => {
      const spots = new Set<number>()
      for (const seed of seeds) {
        const list = await order(seed, jewelry)
        // 27 jewelry pieces: blocks 1–9 (places 1–36) hold 3 each, everything after is the rest.
        for (let b = 0; b < 9; b++) {
          const block = list.slice(b * 4, b * 4 + 4)
          assert.equal(block.filter(isJewelry).length, 3, `seed ${seed}, block ${b + 1}: ${block.join(" ")}`)
          spots.add(block.findIndex((id) => !isJewelry(id)))
        }
        assert.equal(list.slice(36).filter(isJewelry).length, 0)
        assert.equal(list.slice(0, 24).filter(isJewelry).length, 18)
      }
      assert.deepEqual([...spots].sort(), [1, 2, 3], "the piece outside the picks moves around its block, after a pick")
    })

    it("puts a piece listed today in a picked category within the first 4 places on every refresh, usually first", async () => {
      const places: number[] = []
      for (const seed of seeds) places.push((await order(seed, jewelry)).indexOf("q_jw_today"))
      assert.ok(Math.max(...places) <= 3, `worst place ${Math.max(...places) + 1}`)
      assert.ok(places.filter((p) => p <= 1).length / seeds.length >= 0.8, `in the first two places for ${places.filter((p) => p <= 1).length} of ${seeds.length} seeds`)
    })

    it("keeps fresh pieces outside the picks on page 1 (discovery), today's always", async () => {
      let recent = 0
      for (const seed of seeds) {
        const page = await order(seed, jewelry, { limit: 24, offset: 0 })
        const others = page.filter((id) => !isJewelry(id))
        assert.equal(others.length, 6)
        assert.ok(others.includes("q_fa_today"), `seed ${seed}`)
        recent += others.filter((id) => pieces.get(id)!.age < 7).length
      }
      assert.ok(recent / seeds.length >= 4, `${(recent / seeds.length).toFixed(1)} of the 6 under a week old on average`)
    })

    it("does the same for a followed brand's pieces, and ranks a piece matching twice ahead", async () => {
      for (const seed of seeds.slice(0, 50)) {
        const page = await order(seed, { interests: [], brandIds: ["b_jw"] }, { limit: 24, offset: 0 })
        assert.equal(page.filter((id) => pieces.get(id)!.brandId === "b_jw").length, 18, `seed ${seed}`)
      }
      // Following b_jw and picking accessories: its 8 accessories match twice, its old jewelry once (same ages).
      const both = { interests: ["accessories"], brandIds: ["b_jw"] }
      const twice: number[] = []
      const once: number[] = []
      for (const seed of seeds) {
        const list = await order(seed, both)
        list.forEach((id, i) => {
          const p = pieces.get(id)!
          if (p.brandId === "b_jw" && p.age >= 10) (p.category === "accessories" ? twice : once).push(i)
        })
      }
      const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
      assert.ok(mean(twice) < 0.6 * mean(once), `matching twice: mean place ${mean(twice).toFixed(1)}; once: ${mean(once).toFixed(1)}`)
    })

    it("pages a personalised order with no duplicates or gaps", async () => {
      const picks = { interests: ["jewelry"], brandIds: ["b_new"] }
      for (const seed of [42, 0, FRESH_SEED_MAX]) {
        const whole = await order(seed, picks)
        assert.deepEqual(whole, await order(seed, picks))
        for (const limit of [7, 24]) {
          const paged: string[] = []
          for (let offset = 0; offset < whole.length + limit; offset += limit) paged.push(...(await order(seed, picks, { limit, offset })))
          assert.deepEqual(paged, whole, `seed ${seed}, limit ${limit}`)
          assert.equal(new Set(paged).size, pieces.size)
        }
      }
      // Another seed, another order.
      const [a, b] = [await order(41, picks), await order(42, picks)]
      assert.ok(a.slice(0, 24).filter((id, k) => b[k] !== id).length >= 16)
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

    describe("For You", () => {
      const f = () => r.forYou
      const meta = (id: string) => f().pieces[id]
      const isJewelry = (id: string) => meta(id).category === "jewelry"
      const followed = (id: string) => meta(id).brandId === "b_fy_f"

      it("gives the picked category 18 of the first 24 places (in stock first), with fresh pieces outside it", () => {
        for (const page of f().jewelry.pages) {
          assert.equal(page.length, 24)
          assert.ok(page.every((id) => meta(id).inStock), "a sold-out piece on page 1")
          assert.equal(page.filter(isJewelry).length, 18, page.join(" "))
          assert.ok(page.includes("fy_fa_today"), "today's piece outside the picks is on page 1")
          assert.ok(page.indexOf("fy_jw_today") >= 0 && page.indexOf("fy_jw_today") < 4, `today's jewelry at ${page.indexOf("fy_jw_today") + 1}`)
        }
      })

      it("keeps sold-out pieces last, each group interleaved on its own", () => {
        const flags = f().jewelry.whole.map((id) => meta(id).inStock)
        const firstOut = flags.indexOf(false)
        assert.ok(firstOut > 0 && flags.slice(firstOut).every((x) => !x))
        const soldOut = f().jewelry.whole.slice(firstOut)
        assert.ok(isJewelry(soldOut[0]), "the sold-out group starts with a pick too")
      })

      it("pages one seed and picks with no duplicates or gaps", () => {
        const n = Object.keys(f().pieces).length
        assert.equal(f().jewelry.total, n)
        assert.equal(f().jewelry.whole.length, n)
        assert.deepEqual(f().jewelry.paged, f().jewelry.whole)
        assert.equal(new Set(f().jewelry.paged).size, n)
        assert.deepEqual(f().jewelry.nextOffsets.at(-1), null)
        assert.notDeepEqual(f().jewelry.whole, f().plain)
      })

      it("without effective picks (none, unknown slugs dropped, or only looks) is exactly the plain order", () => {
        assert.deepEqual(f().emptyPicks, f().plain)
        assert.deepEqual(f().looksOnly, f().plain)
      })

      it("never memoises a personalised page, nor lets it share an entry with the plain one", () => {
        const m = f().memo
        assert.equal(m.afterPersonal, m.before, "a personalised page without a seed was memoised")
        assert.equal(m.afterPlain, m.before + 1, "plain sort=fresh is memoised once")
        assert.equal(m.afterPersonalAgain, m.afterPlain)
        assert.equal(m.afterLooksOnly, m.afterPlain, "looks alone change nothing, so they share the plain entry")
        assert.deepEqual(f().noSeed.plain, f().noSeed.plainToday)
        assert.deepEqual(f().noSeed.personal, f().noSeed.personalToday)
        assert.deepEqual(f().noSeed.personalAgain, f().noSeed.personalToday)
        assert.notDeepEqual(f().noSeed.personal, f().noSeed.plain)
      })

      it("boosts the brands a signed-in shopper follows the same way, alone or with picks", () => {
        for (const page of f().follows.pages) assert.equal(page.filter(followed).length, 18, page.join(" "))
        assert.equal(f().follows.withJewelry.slice(0, 24).filter((id) => followed(id) || isJewelry(id)).length, 18)
        assert.deepEqual(f().follows.noFollows, f().plain)
      })

      it("on the route: picks from the query, unknown slugs ignored (200), other sorts untouched", () => {
        const h = f().http
        assert.equal(h.picks.status, 200)
        assert.deepEqual(h.picks.ids, f().jewelry.whole.slice(0, 24))
        assert.match(h.picks.cacheControl ?? "", /^public, max-age=30, stale-while-revalidate=60$/)
        assert.equal(h.picks.vary, "Cookie")
        assert.equal(h.junk.status, 200)
        assert.deepEqual(h.junk.ids, f().plain.slice(0, 24))
        assert.equal(h.newSort.status, 200)
        assert.deepEqual(h.newSort.ids, h.newSort.plainNew)
        assert.equal(h.newSort.vary, null)
      })

      it("on the route: a shopper session adds their follows and makes the answer private", () => {
        const h = f().http
        assert.equal(h.signedIn.status, 200)
        assert.ok(h.signedIn.cookieName.endsWith("yard_s"))
        assert.deepEqual(h.signedIn.ids, h.signedIn.expected)
        assert.equal(h.signedIn.ids.filter(followed).length, 18)
        assert.match(h.signedIn.cacheControl ?? "", /^private, max-age=30/)
        assert.equal(h.signedIn.vary, "Cookie")
        // Other sorts never read the session.
        assert.equal(h.signedInNew.status, 200)
        assert.deepEqual(h.signedInNew.ids, f().http.newSort.plainNew)
        assert.match(h.signedInNew.cacheControl ?? "", /^public/)
        // A cookie that fails its signature is no session: the plain order, shared caching.
        assert.equal(h.forged.status, 200)
        assert.deepEqual(h.forged.ids, f().plain.slice(0, 24))
        assert.match(h.forged.cacheControl ?? "", /^public/)
      })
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

    const forYou = await forYouRun({ d, list: listPublicProducts, GET, memoCount, today })

    return {
      forYou,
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
  /** For You on the real modules: a catalogue tagged foryou-test across three brands, a shopper who follows one. */
  async function forYouRun(ctx: { d: Awaited<ReturnType<typeof import("../db").db>>; list: typeof import("./public").listPublicProducts; GET: typeof import("../../app/api/catalog/products/route").GET; memoCount: () => number; today: number }): Promise<ForYouChild> {
    const { d, list, GET, memoCount, today } = ctx
    const { brands: B } = await import("../db/schema/brands")
    const { catalogCategories: C, catalogProducts: P, catalogVariants: V } = await import("../db/schema/catalog")
    const { users, shopperFollows } = await import("../db/schema")
    const { createSession } = await import("../auth/session")
    const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external")
    const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external")
    const { createRequestStoreForAPI } = await import("next/dist/server/async-storage/request-store")

    for (const slug of ["jewelry", "fashion", "streetwear"]) await d.insert(C).values({ slug, name: slug }).onConflictDoNothing()
    for (const id of ["b_fy_a", "b_fy_b", "b_fy_f"]) await d.insert(B).values({ id, handle: id.replaceAll("_", ""), name: id, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["fashion"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    const pieces: ForYouChild["pieces"] = {}
    const now = Date.now()
    const piece = async (id: string, category: string, brandId: string, ageDays: number, inStock: boolean) => {
      await d.insert(P).values({ id, brandId, slug: id, title: id, categorySlug: category, tags: ["foryou-test"], priceMinor: 1_500_000, currency: "NGN", status: "published", publishedAt: new Date(now - ageDays * DAY) })
      await d.insert(V).values({ id: `${id}_v`, productId: id, brandId, sku: `${id}-v`, options: { Size: "M" }, onHand: inStock ? 3 : 0 })
      pieces[id] = { category, brandId, inStock, ageDays }
    }
    // 24 jewelry pieces (b_fy_a), 29 fashion (b_fy_b), 24 streetwear from the followed brand (b_fy_f),
    // 8–50 days old, every 7th sold out; and one jewelry and one fashion piece listed today.
    for (let i = 0; i < 24; i++) await piece(`fy_jw_${String(i).padStart(2, "0")}`, "jewelry", "b_fy_a", 8 + ((i * 7) % 43), i % 7 !== 6)
    for (let i = 0; i < 29; i++) await piece(`fy_fa_${String(i).padStart(2, "0")}`, "fashion", "b_fy_b", 8 + ((i * 5) % 43), i % 7 !== 6)
    for (let i = 0; i < 24; i++) await piece(`fy_st_${String(i).padStart(2, "0")}`, "streetwear", "b_fy_f", 2 + ((i * 3) % 49), i % 7 !== 6)
    await piece("fy_jw_today", "jewelry", "b_fy_a", 0.02, true)
    await piece("fy_fa_today", "fashion", "b_fy_b", 0.03, true)
    await d.insert(users).values({ id: "u_fy", kind: "shopper", name: "For You", email: "foryou-test@example.com", status: "active" })
    await d.insert(users).values({ id: "u_fy_none", kind: "shopper", name: "No follows", email: "foryou-none@example.com", status: "active" })
    await d.insert(shopperFollows).values({ userId: "u_fy", brandId: "b_fy_f" })

    type Q = Parameters<typeof list>[0]
    const ids = async (q: Partial<Q>, shopperId?: string) => (await list({ sort: "fresh", limit: 100, offset: 0, tag: "foryou-test", ...q } as Q, { shopperId })).products.map((p) => p.id)
    const jewelry: Partial<Q> = { interests: ["jewelry"] }
    const seeds = Array.from({ length: 12 }, (_, i) => 1000 + i * 7919)

    const plain = await ids({ seed: 7 })
    const whole = await ids({ seed: 7, ...jewelry })
    const paged: string[] = []
    const nextOffsets: (number | null)[] = []
    let total = 0
    for (let offset = 0; offset < 90; offset += 9) {
      const page = await list({ sort: "fresh", seed: 7, limit: 9, offset, tag: "foryou-test", ...jewelry } as Q)
      paged.push(...page.products.map((p) => p.id))
      nextOffsets.push(page.nextOffset)
      total = page.total
    }
    const pages: string[][] = []
    for (const seed of seeds) pages.push(await ids({ seed, limit: 24, ...jewelry }))
    const emptyPicks = await ids({ seed: 7, interests: [] })
    const looksOnly = await ids({ seed: 7, looks: ["vintage", "luxury"] })

    // The memo: personalised pages (no seed) are never kept; the plain page is, once.
    const before = memoCount()
    const personal = await ids(jewelry)
    await ids({}, "u_fy")
    const afterPersonal = memoCount()
    const plainNoSeed = await ids({})
    const afterPlain = memoCount()
    const personalAgain = await ids(jewelry)
    const afterPersonalAgain = memoCount()
    await ids({ looks: ["vintage"] })
    const afterLooksOnly = memoCount()
    const personalToday = await ids({ seed: today, ...jewelry })
    const plainToday = await ids({ seed: today })

    const followPages: string[][] = []
    for (const seed of seeds.slice(0, 6)) followPages.push(await ids({ seed, limit: 24 }, "u_fy"))
    const withJewelry = await ids({ seed: 7, ...jewelry }, "u_fy")
    const noFollows = await ids({ seed: 7 }, "u_fy_none")

    // The route, inside a real request scope so cookies() reads the request's own cookies.
    const inRequest = <T,>(req: Request, fn: () => Promise<T>, onCookies?: (c: string[]) => void) =>
      workAsyncStorage.run({ route: "/api/catalog/products" } as never, () =>
        workUnitAsyncStorage.run(createRequestStoreForAPI(req as never, new URL(req.url) as never, undefined as never, onCookies as never, undefined as never, undefined) as never, fn),
      )
    const call = async (qs: string, cookie?: string) => {
      const req = new Request(`http://localhost:3000/api/catalog/products?${qs}`, { headers: { "x-forwarded-for": "203.0.113.77", ...(cookie ? { cookie } : {}) } })
      const res = await inRequest(req, () => GET(req as never))
      const body = (await res.json()) as { products?: { id: string }[] }
      return { status: res.status, ids: body.products?.map((p) => p.id) ?? [], cacheControl: res.headers.get("cache-control"), vary: res.headers.get("vary") }
    }
    // A real sign-in's session cookie (createSession sets it on the request scope).
    let setCookies: string[] = []
    await inRequest(new Request("http://localhost:3000/api/auth/demo", { method: "POST" }), () => createSession("shopper", "u_fy", null, {}), (c) => (setCookies = c))
    const pair = (setCookies.find((c) => /yard_s=/.test(c)) ?? "").split(";")[0]
    const cookieName = pair.split("=")[0]
    const picks = await call("sort=fresh&seed=7&tag=foryou-test&limit=24&interests=jewelry,shoes&looks=goth,vintage")
    const junk = await call("sort=fresh&seed=7&tag=foryou-test&limit=24&interests=shoes,,%25%25,DROP%20TABLE&looks=goth")
    const newSort = await call("sort=new&tag=foryou-test&limit=24&interests=jewelry&looks=vintage")
    const plainNew = (await list({ sort: "new", limit: 24, offset: 0, tag: "foryou-test" } as Q)).products.map((p) => p.id)
    const signedIn = await call("sort=fresh&seed=7&tag=foryou-test&limit=24", pair)
    const expected = await ids({ seed: 7, limit: 24 }, "u_fy")
    const signedInNew = await call("sort=new&tag=foryou-test&limit=24", pair)
    const forged = await call("sort=fresh&seed=7&tag=foryou-test&limit=24", `${cookieName}=${"A".repeat(43)}.${"B".repeat(43)}`)

    return {
      pieces,
      plain,
      jewelry: { whole, paged, total, nextOffsets, pages },
      emptyPicks,
      looksOnly,
      memo: { before, afterPersonal, afterPlain, afterPersonalAgain, afterLooksOnly },
      noSeed: { personal, plain: plainNoSeed, personalAgain, personalToday, plainToday },
      follows: { pages: followPages, withJewelry, noFollows },
      http: { picks, junk: { status: junk.status, ids: junk.ids }, newSort: { status: newSort.status, ids: newSort.ids, vary: newSort.vary, plainNew }, signedIn: { ...signedIn, expected, cookieName }, signedInNew, forged },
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
