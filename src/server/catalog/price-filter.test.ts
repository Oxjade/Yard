import assert from "node:assert/strict"
import { after, before, describe, it } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import { and, asc, eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/pglite"
import { migrate } from "drizzle-orm/pglite/migrator"
import { parsePriceParams, serializeCatalogParams, emptyState, catalogSearchQuery } from "../../components/market/catalog/catalog-state"
import { convert } from "../../lib/money"
import { convertRange, niceRound, parsePriceBound, priceBoundsIn, priceInRange, pricePresets, priceRangeLabel } from "../../lib/price-filter"
import { brands } from "../db/schema/brands"
import { catalogCategories, catalogProducts } from "../db/schema/catalog"
import { publicProductsQuery } from "./contracts"
import { priceRangeFacet, priceRangeSql } from "./price-sql"

/*
 * The shop's price filter (owner: "no filter button for price filter"): the range a shopper sets
 * in one currency, matched against products priced in their own currencies, in the catalogue
 * API's query (minPrice, maxPrice, cur), in the website's URL, and in SQL on a real database.
 */

describe("price filter: conversion", () => {
  it("is exact within one currency", () => {
    assert.deepEqual(priceBoundsIn({ min: 10_000, max: 25_000 }, "NGN", "NGN"), { minMinor: 1_000_000, maxMinor: 2_500_000 })
    assert.deepEqual(priceBoundsIn({ min: 500 }, "JPY", "JPY"), { minMinor: 500, maxMinor: undefined })
  })

  it("converts to each product's currency at the reference rates, rounding inwards", () => {
    // ₦15,200 = $10 at 1520/USD: exactly 1000 cents both ways.
    assert.deepEqual(priceBoundsIn({ min: 15_200, max: 15_200 }, "NGN", "USD"), { minMinor: 1000, maxMinor: 1000 })
    // ₦10,000 = $6.5789…: a $6.57 piece is under it, $6.58 is not.
    const { minMinor, maxMinor } = priceBoundsIn({ min: 10_000, max: 10_000 }, "NGN", "USD")
    assert.equal(minMinor, 658)
    assert.equal(maxMinor, 657)
    assert.equal(priceInRange(657, "USD", { max: 10_000 }, "NGN"), true)
    assert.equal(priceInRange(658, "USD", { max: 10_000 }, "NGN"), false)
    assert.equal(priceInRange(658, "USD", { min: 10_000 }, "NGN"), true)
    // Into a currency without minor units.
    assert.deepEqual(priceBoundsIn({ min: 10, max: 20 }, "USD", "JPY"), { minMinor: 1510, maxMinor: 3020 })
  })

  it("matches what a card's converted price says, up to the cent", () => {
    for (const [amount, currency] of [[4_999, "USD"], [2_500, "GBP"], [12_345, "EUR"], [9_900, "KES"], [3_000, "JPY"]] as const) {
      const ngn = convert(amount, currency, "NGN") / 100
      assert.equal(priceInRange(amount, currency, { min: Math.floor(ngn) - 1, max: Math.ceil(ngn) + 1 }, "NGN"), true, `${amount} ${currency}`)
      assert.equal(priceInRange(amount, currency, { min: Math.ceil(ngn) + 2 }, "NGN"), false, `${amount} ${currency} above`)
    }
  })

  it("converts a range for display outwards to whole units", () => {
    assert.deepEqual(convertRange({ min: 10_000, max: 25_000 }, "NGN", "USD"), { min: 6, max: 17 })
    assert.deepEqual(convertRange({ min: 10 }, "USD", "USD"), { min: 10 })
  })
})

describe("price filter: presets and labels", () => {
  it("offers ₦10k, ₦25k and ₦50k edges in naira, and round converted edges elsewhere", () => {
    assert.deepEqual(pricePresets("NGN"), [{ max: 10_000 }, { min: 10_000, max: 25_000 }, { min: 25_000, max: 50_000 }, { min: 50_000 }])
    assert.deepEqual(pricePresets("USD"), [{ max: 6 }, { min: 6, max: 15 }, { min: 15, max: 30 }, { min: 30 }])
    assert.deepEqual(pricePresets("JPY"), [{ max: 1000 }, { min: 1000, max: 2500 }, { min: 2500, max: 5000 }, { min: 5000 }])
    for (const c of ["GBP", "EUR", "GHS", "KES", "ZAR", "KRW", "MXN"] as const) {
      const edges = pricePresets(c).flatMap((p) => [p.min, p.max]).filter((n): n is number => n !== undefined)
      for (let i = 1; i < edges.length; i++) assert.ok(edges[i] >= edges[i - 1], `${c} edges ascend`)
      assert.equal(pricePresets(c).length, 4, c)
    }
    assert.equal(niceRound(6.58), 6)
    assert.equal(niceRound(993), 1000)
  })

  it("labels presets and typed ranges", () => {
    assert.equal(priceRangeLabel({ max: 10_000 }, "NGN"), "Under ₦10K")
    assert.equal(priceRangeLabel({ min: 10_000, max: 25_000 }, "NGN"), "₦10K–₦25K")
    assert.equal(priceRangeLabel({ min: 50_000 }, "NGN"), "₦50K+")
    assert.equal(priceRangeLabel({ min: 12_000 }, "NGN"), "From ₦12K")
    assert.equal(priceRangeLabel({ max: 8_000 }, "NGN"), "Up to ₦8K")
    assert.equal(priceRangeLabel({ min: 6, max: 15 }, "USD"), "$6–$15")
  })

  it("parses a typed or linked bound", () => {
    assert.equal(parsePriceBound("10,000", "NGN"), 10_000)
    assert.equal(parsePriceBound(" 49.99 ", "USD"), 49.99)
    assert.equal(parsePriceBound("", "NGN"), undefined)
    assert.equal(parsePriceBound(null, "NGN"), undefined)
    for (const bad of ["-5", "1e5", "abc", "1.234", "99999999999"]) assert.equal(parsePriceBound(bad, "USD"), null, bad)
    assert.equal(parsePriceBound("1.5", "JPY"), null)
  })
})

describe("price filter: the website's URL", () => {
  const params = (qs: string) => new URLSearchParams(qs)

  it("reads minPrice, maxPrice and cur (NGN by default)", () => {
    assert.deepEqual(parsePriceParams(params("minPrice=10000&maxPrice=25000")), { min: 10_000, max: 25_000, cur: "NGN" })
    assert.deepEqual(parsePriceParams(params("maxPrice=30&cur=usd")), { min: undefined, max: 30, cur: "USD" })
    assert.deepEqual(parsePriceParams(params("minPrice=25000&maxPrice=10000")), { min: 10_000, max: 25_000, cur: "NGN" })
    assert.deepEqual(parsePriceParams(params("minPrice=abc&maxPrice=5000&cur=XYZ")), { min: undefined, max: 5_000, cur: "NGN" })
    assert.deepEqual(parsePriceParams(params("minPrice=0")), { min: undefined, max: undefined, cur: "NGN" })
  })

  it("still opens links from before (min and max in US dollars)", () => {
    assert.deepEqual(parsePriceParams(params("min=50&max=100")), { min: 50, max: 100, cur: "USD" })
  })

  it("writes the range back, cur only when it isn't naira, alongside the other filters", () => {
    const base = emptyState({})
    assert.equal(serializeCatalogParams({ ...base, min: 10_000, max: 25_000, inStock: true, category: "streetwear", sort: "price-asc" }, {}), "category=streetwear&minPrice=10000&maxPrice=25000&stock=1&sort=price-asc")
    assert.equal(serializeCatalogParams({ ...base, max: 30, cur: "USD" }, {}), "maxPrice=30&cur=USD")
    assert.equal(serializeCatalogParams({ ...base, cur: "USD" }, {}), "")
  })

  it("sends the search API the range in the shopper's currency (minor units)", () => {
    const state = { ...emptyState({}), min: 10_000, max: 25_000 }
    assert.equal(catalogSearchQuery(state, "NGN").min, 1_000_000)
    assert.equal(catalogSearchQuery(state, "NGN").max, 2_500_000)
    assert.equal(catalogSearchQuery(state, "USD").max, convert(2_500_000, "NGN", "USD"))
  })
})

describe("price filter: GET /api/catalog/products query", () => {
  const parse = (q: Record<string, string>) => publicProductsQuery.safeParse(q)

  it("takes minPrice and maxPrice in major units of cur", () => {
    const ok = parse({ minPrice: "10000", maxPrice: "25000" })
    assert.ok(ok.success)
    assert.equal(ok.data.minPrice, 10_000)
    assert.equal(ok.data.maxPrice, 25_000)
    assert.equal(ok.data.cur, undefined)
    const usd = parse({ maxPrice: "49.99", cur: "usd" })
    assert.ok(usd.success)
    assert.equal(usd.data.cur, "USD")
    assert.ok(parse({ minPrice: "0" }).success)
    assert.ok(parse({ minPrice: "10", maxPrice: "10" }).success)
  })

  it("refuses negative, malformed, reversed, oversized and over-precise bounds", () => {
    for (const q of <Record<string, string>[]>[{ minPrice: "-1" }, { minPrice: "abc" }, { maxPrice: "1e9" }, { minPrice: "" }, { minPrice: "25000", maxPrice: "10000" }, { maxPrice: "9999999999" }, { maxPrice: "1.5", cur: "JPY" }, { maxPrice: "1.555" }, { cur: "BTC" }]) {
      assert.equal(parse(q).success, false, JSON.stringify(q))
    }
  })
})

describe("price filter: SQL on a real database", () => {
  let pg: PGlite
  let d: ReturnType<typeof drizzle>
  before(async () => {
    pg = new PGlite()
    d = drizzle(pg)
    await migrate(d, { migrationsFolder: "drizzle" })
    await d.insert(catalogCategories).values({ slug: "streetwear", name: "Streetwear" })
    const brand = (id: string, currency: string, country: string) =>
      d.insert(brands).values({ id, handle: id, name: id, city: "City", citySlug: "city", country, currency, categories: ["streetwear"], followersBase: 0, timeZone: "UTC", reviewStatus: "verified", verified: true })
    await brand("b_ng", "NGN", "NG")
    await brand("b_us", "USD", "US")
    await brand("b_jp", "JPY", "JP")
    const product = (id: string, brandId: string, priceMinor: number, currency: string) =>
      d.insert(catalogProducts).values({ id, brandId, slug: id, title: id, categorySlug: "streetwear", priceMinor, currency, status: "published", publishedAt: new Date() })
    await product("ng_8k", "b_ng", 800_000, "NGN") // ₦8,000
    await product("ng_10k", "b_ng", 1_000_000, "NGN") // ₦10,000
    await product("ng_30k", "b_ng", 3_000_000, "NGN") // ₦30,000
    await product("us_5", "b_us", 500, "USD") // $5 = ₦7,600
    await product("us_10", "b_us", 1000, "USD") // $10 = ₦15,200
    await product("us_40", "b_us", 4000, "USD") // $40 = ₦60,800
    await product("jp_2000", "b_jp", 2000, "JPY") // ¥2000 = ₦20,132
    await product("odd", "b_us", 100, "XXX") // a currency Yard doesn't know
  })
  after(async () => pg.close())

  const ids = async (range: { min?: number; max?: number }, cur: "NGN" | "USD" = "NGN") =>
    (await d.select({ id: catalogProducts.id }).from(catalogProducts).where(priceRangeSql(range, cur)).orderBy(asc(catalogProducts.id))).map((r) => r.id)

  it("filters a mixed-currency catalogue by a naira range", async () => {
    assert.deepEqual(await ids({ max: 10_000 }), ["ng_10k", "ng_8k", "us_5"])
    assert.deepEqual(await ids({ min: 10_000, max: 25_000 }), ["jp_2000", "ng_10k", "us_10"])
    assert.deepEqual(await ids({ min: 50_000 }), ["us_40"])
    assert.deepEqual(await ids({ min: 25_000, max: 50_000 }), ["ng_30k"])
  })

  it("filters by a range in another currency", async () => {
    assert.deepEqual(await ids({ min: 10, max: 20 }, "USD"), ["jp_2000", "ng_30k", "us_10"])
  })

  it("leaves everything in without a range", async () => {
    assert.equal(priceRangeSql({}, "NGN"), undefined)
  })

  it("counts what the filter keeps", async () => {
    const [{ n }] = await d.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(catalogProducts).where(and(eq(catalogProducts.status, "published"), priceRangeSql({ max: 10_000 }, "NGN")))
    assert.equal(n, 3)
  })

  it("folds per-currency lows and highs into the priceRange facet", async () => {
    const rows = await d
      .select({ currency: catalogProducts.currency, lo: sql<number | null>`min(${catalogProducts.priceMinor})`.mapWith(Number), hi: sql<number | null>`max(${catalogProducts.priceMinor})`.mapWith(Number) })
      .from(catalogProducts)
      .groupBy(catalogProducts.currency)
    assert.deepEqual(priceRangeFacet(rows, "NGN"), { currency: "NGN", minMinor: 760_000, maxMinor: 6_080_000, min: 7_600, max: 60_800 })
    assert.deepEqual(priceRangeFacet(rows, "USD"), { currency: "USD", minMinor: 500, maxMinor: 4000, min: 5, max: 40 })
    assert.equal(priceRangeFacet([], "NGN"), null)
  })
})
