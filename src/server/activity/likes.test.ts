import assert from "node:assert/strict"
import test from "node:test"
import { activityBatches, activitySourceOf, ACTIVITY_MAX_BODY, type ActivityEvent, type ActivityKind } from "../../lib/activity"
import { cleanQuery, priceBand, readBatch, searchIndex, searchNames } from "./core"
import { affinity, BRAND_MAX, BRAND_WINDOW, likedBrands, likedCategories, likesAt, likesFrom, rankForYou, type ActivityRow, type Likes, type RankPiece } from "./likes"

const NOW = new Date("2026-12-20T12:00:00Z")
const DAY = 86_400_000
const ago = (days: number) => new Date(NOW.getTime() - days * DAY)

let n = 0
const row = (kind: ActivityKind, over: Partial<ActivityRow> = {}): ActivityRow => ({ kind, at: NOW, productId: `p${++n}`, brandId: "b1", categorySlug: "bags", priceBand: 2, query: null, seconds: null, count: 1, ...over })
const near = (a: number | undefined, b: number, message?: string) => assert.ok(Math.abs((a ?? 0) - b) < 0.01, `${message ?? "value"}: ${a} is not ${b}`)

test("likes: each thing is worth its points, for the category, the brand and the price band", () => {
  const worth = (...rows: ActivityRow[]) => likesFrom(rows, NOW)?.categories.bags
  near(worth(row("purchase")), 10)
  near(worth(row("bag_add")), 6)
  near(worth(row("save")), 5)
  near(worth(row("share")), 4)
  near(worth(row("more_like_this")), 6)
  near(worth(row("product_view", { seconds: 8 })), 2, "a view of 8 s")
  near(worth(row("product_view", { seconds: 7 })), 1, "a shorter view")
  near(worth(row("search", { productId: null, brandId: null, query: "bags" })), 2)
  const l = likesFrom([row("purchase", { brandId: "b9", priceBand: 4 })], NOW)!
  assert.deepEqual([l.brands, l.bands], [{ b9: 10 }, { 4: 10 }])
  // A checkout says nothing the bag and the purchase don't.
  assert.equal(likesFrom([row("checkout")], NOW), null)
  assert.equal(likesFrom([], NOW), null)
})

test("likes: follows are for the brand, and only the last word counts", () => {
  const f = (kind: "follow" | "unfollow", at: Date) => row(kind, { productId: null, categorySlug: null, priceBand: null, brandId: "b2", at })
  near(likesFrom([f("follow", ago(1)), f("unfollow", ago(2))], NOW)!.brands.b2, 6 * 0.5 ** (1 / 21))
  assert.equal(likesFrom([f("follow", ago(2)), f("unfollow", ago(1))], NOW), null)
  // Following again and again is one follow.
  near(likesFrom([f("follow", NOW), f("follow", NOW), f("follow", ago(3))], NOW)!.brands.b2, 6)
})

test("likes: a saved piece taken off again counts against, unless it was bought", () => {
  const save = row("save", { productId: "x", at: ago(1) })
  const off = row("unsave", { productId: "x" })
  near(likesFrom([save, off], NOW)!.categories.bags, 5 * 0.5 ** (1 / 21) - 4)
  // Saved again since: only the save.
  near(likesFrom([row("save", { productId: "x" }), { ...off, at: ago(1) }], NOW)!.categories.bags, 5)
  near(likesFrom([row("purchase", { productId: "x" }), off], NOW)!.categories.bags, 10)
})

test("likes: every point halves in 21 days, and stored likes go on fading", () => {
  near(likesFrom([row("purchase", { at: ago(21) })], NOW)!.categories.bags, 5)
  near(likesFrom([row("purchase", { at: ago(42) })], NOW)!.categories.bags, 2.5)
  const stored = JSON.parse(JSON.stringify(likesFrom([row("purchase")], NOW))) as Likes
  near(likesAt(stored, new Date(NOW.getTime() + 21 * DAY))!.categories.bags, 5)
  assert.deepEqual(likesAt(stored, NOW)!.bought, stored.bought)
  // Anything that isn't likes this version wrote reads as none.
  for (const bad of [null, undefined, {}, { v: 2, at: 0 }, "x"]) assert.equal(likesAt(bad, NOW), null)
})

test("likes: repeats don't run away with it", () => {
  // Forty views of one piece in a day are one view; over many days, at most four points.
  const same = Array.from({ length: 40 }, () => row("product_view", { productId: "x", seconds: 30 }))
  near(likesFrom(same, NOW)!.categories.bags, 2)
  const daily = Array.from({ length: 10 }, (_, i) => row("product_view", { productId: "x", seconds: 30, at: ago(i) }))
  near(likesFrom(daily, NOW)!.categories.bags, 4)
  // Saved twice is saved once.
  near(likesFrom([row("save", { productId: "x" }), row("save", { productId: "x" })], NOW)!.categories.bags, 5)
})

test("likes: one 'not for me' can't bury a category, nor can many", () => {
  const one = likesFrom([row("not_for_me", { productId: "x" })], NOW)!
  near(one.categories.bags, -1)
  near(one.brands.b1, -2)
  const many = likesFrom(Array.from({ length: 50 }, () => row("not_for_me")), NOW)!
  near(many.categories.bags, -3)
  near(many.brands.b1, -6)
  // Someone who likes bags still does after turning one down.
  assert.deepEqual(likedCategories(likesFrom([row("save"), row("bag_add"), row("not_for_me", { brandId: "b2" })], NOW)), ["bags"])
})

test("likes: seen again and again and never opened, a piece steps back; opened, it doesn't", () => {
  const seen = (count: number) => row("seen", { productId: "x", count })
  assert.equal(likesFrom([seen(2)], NOW), null, "twice says nothing")
  near(likesFrom([seen(4)], NOW)!.tired.x, -1.2)
  near(likesFrom([seen(500)], NOW)!.tired.x, -3, "capped")
  assert.deepEqual(likesFrom([seen(9), row("product_view", { productId: "x", seconds: 2 })], NOW)!.tired, {})
})

test("likes: what they say about a delivered piece counts, for it or against it", () => {
  const bought = row("purchase", { productId: "x" })
  near(likesFrom([bought, row("loved", { productId: "x" })], NOW)!.categories.bags, 18)
  // Not for them after all: the purchase no longer speaks for it, and it counts as "not for me".
  const no = likesFrom([bought, row("disliked", { productId: "x" })], NOW)!
  near(no.categories.bags, -1)
  near(no.brands.b1, -2)
  assert.deepEqual(no.bought, ["x"], "and it stays among the pieces they own")
  // Said twice, on the piece and on the order, it counts once.
  near(likesFrom([bought, row("disliked", { productId: "x" }), row("not_for_me", { productId: "x" })], NOW)!.categories.bags, -1)
})

/* ---------- The order ---------- */

const CATS = ["bags", "shoes", "rings", "tees"]
/** 80 pieces of 10 brands in 4 categories, newest first, as listPublicProducts hands them over. */
const pieces: RankPiece[] = Array.from({ length: 80 }, (_, i) => ({ id: `q${String(i).padStart(2, "0")}`, brandId: `b${i % 10}`, category: CATS[i % 4], band: 1 + (i % 5), fresh: 1 - i / 100, buyable: i % 8 !== 7 }))
const likes = (over: Partial<Likes>): Likes => ({ v: 1, at: NOW.getTime(), categories: {}, brands: {}, bands: {}, tired: {}, bought: [], ...over })
const rank = (l: Partial<Likes>, seed = 7, from = pieces) => rankForYou(from, { interests: [], follows: [], likes: likes(l) }, seed)
const at = new Map(pieces.map((p) => [p.id, p]))

test("order: every piece exactly once, the same for the same seed, whatever order they arrive in", () => {
  const l = { categories: { bags: 12 }, brands: { b3: 8 } }
  const a = rank(l)
  assert.deepEqual([...a].sort(), pieces.map((p) => p.id).sort())
  assert.deepEqual(rank(l), a)
  assert.deepEqual(rank(l, 7, [...pieces].reverse()), a)
  assert.notDeepEqual(rank(l, 8), a, "another seed moves the places kept for discovery")
})

test("order: in stock first, then what they like, with one place in four for something else", () => {
  const a = rank({ categories: { bags: 12 } }).map((id) => at.get(id)!)
  const firstOut = a.findIndex((p) => !p.buyable)
  assert.ok(a.slice(firstOut).every((p) => !p.buyable))
  // Twenty bags in all: the first four blocks hold three each and one other piece.
  for (let b = 0; b < 4; b++) {
    const block = a.slice(b * 4, b * 4 + 4)
    assert.equal(block.filter((p) => p.category === "bags").length, 3, `block ${b}`)
    assert.equal(block[0].category, "bags", "the first place of a block is theirs")
  }
})

test("order: the more they like it, the earlier it comes", () => {
  const a = rank({ categories: { bags: 12, shoes: 12 }, brands: { b4: 20 } }).map((id) => at.get(id)!)
  assert.equal(a[0].brandId, "b4")
  const more = affinity(pieces[0], { interests: [], follows: [], likes: likes({ categories: { bags: 20 } }) })
  const less = affinity(pieces[0], { interests: [], follows: [], likes: likes({ categories: { bags: 5 } }) })
  assert.ok(more > less && less > 0 && more < 1)
})

test("order: no brand takes more than 3 of any 12 places while another has a piece left", () => {
  const crowd: RankPiece[] = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: `big${i}`, brandId: "big", category: "bags", band: 2, fresh: 0.9, buyable: true })),
    ...Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, brandId: `s${i % 8}`, category: "bags", band: 2, fresh: 0.5, buyable: true })),
  ]
  const a = rank({ brands: { big: 40 }, categories: { bags: 10 } }, 3, crowd)
  const brandOf = new Map(crowd.map((p) => [p.id, p.brandId]))
  const lastOther = a.findLastIndex((id) => brandOf.get(id) !== "big")
  for (let i = 0; i + BRAND_WINDOW <= lastOther + 1; i++) {
    const w = a.slice(i, i + BRAND_WINDOW).filter((id) => brandOf.get(id) === "big").length
    assert.ok(w <= BRAND_MAX, `${w} of places ${i} to ${i + BRAND_WINDOW}`)
  }
  assert.equal(a.length, crowd.length, "and none is lost")
})

test("order: bought pieces come after the rest; a tired one steps back", () => {
  const a = rank({ categories: { bags: 12 }, bought: ["q00", "q04"] })
  const inStock = pieces.filter((p) => p.buyable).length
  assert.deepEqual(a.slice(inStock - 2, inStock).sort(), ["q00", "q04"])
  const fresh = rank({ categories: { bags: 12 } })
  const tired = rank({ categories: { bags: 12 }, tired: { q00: -3 } })
  assert.ok(tired.indexOf("q00") > fresh.indexOf("q00"))
})

test("order: when everything matches, a quarter is still something else", () => {
  const l = { categories: { bags: 20, shoes: 5, rings: 5, tees: 5 } }
  assert.equal(likedCategories(likes(l)).length, 4)
  assert.deepEqual([...rank(l)].sort(), pieces.map((p) => p.id).sort())
  assert.equal(at.get(rank(l)[0])!.category, "bags")
})

test("liked: a passing look leads nothing, and a strong like leaves the weak ones out", () => {
  assert.deepEqual(likedCategories(likes({ categories: { bags: 1, shoes: 2 } })), [])
  assert.deepEqual(likedBrands(likes({ brands: { a: 40, b: 12, c: 5 } })), ["a", "b"])
  assert.deepEqual(likedCategories(null), [])
})

/* ---------- Reading a batch ---------- */

test("batch: what can't be used is skipped, the rest is kept", () => {
  const got = readBatch(
    [
      { kind: "product_view", productId: "p1", seconds: 9999, source: "home" },
      { kind: "from_the_future", productId: "p1" },
      { kind: "product_view" },
      { kind: "seen", productId: "p 2; drop table" },
      { kind: "seen", productId: "p2", source: "somewhere_new", extra: { deep: true } },
      { kind: "purchase", productId: "p3" },
      { kind: "save", productId: "p3" },
      { kind: "search", query: "  Red   BAGS\n" },
      { kind: "search", query: "   " },
      { kind: "share", brandId: "b1" },
      null,
      "x",
      [],
      7,
    ],
    NOW,
  )
  assert.deepEqual(
    got.map((e) => [e.kind, e.productId ?? e.brandId ?? e.query, e.seconds, e.source]),
    [
      ["product_view", "p1", 600, "home"],
      ["seen", "p2", null, null],
      ["search", "red bags", null, null],
      ["share", "b1", null, null],
    ],
    "saves and purchases sent by a client are never taken",
  )
  assert.equal(readBatch(Array.from({ length: 80 }, () => ({ kind: "seen", productId: "p1" })), NOW).length, 50)
})

test("batch: times are believed for two days back, and never ahead", () => {
  const when = (at: unknown) => readBatch([{ kind: "seen", productId: "p1", at }], NOW)[0].at.toISOString()
  assert.equal(when(ago(1).toISOString()), ago(1).toISOString())
  assert.equal(when(ago(1).getTime()), ago(1).toISOString())
  for (const bad of [ago(3).toISOString(), new Date(NOW.getTime() + DAY).toISOString(), "yesterday", undefined, {}, NaN]) assert.equal(when(bad), NOW.toISOString())
})

test("search words: 80 characters, one line, lower case; and what they name", () => {
  assert.equal(cleanQuery("A".repeat(300))!.length, 80)
  assert.equal(cleanQuery("\u0000\u200b"), null)
  assert.equal(cleanQuery(12), null)
  const cats = [{ slug: "jewelry", name: "Jewelry" }, { slug: "bags", name: "Bags" }]
  const brands = [{ id: "b1", name: "Lagos Loom", handle: "lagosloom" }, { id: "b2", name: "Loom", handle: "loom" }, { id: "b3", name: "Ẹ̀wà", handle: "ewa" }]
  const names = searchIndex(cats, brands)
  assert.deepEqual(searchNames("lagos loom bags", names), { categorySlug: "bags", brandId: "b1" })
  assert.deepEqual(searchNames("ewa", names), { categorySlug: null, brandId: "b3" })
  assert.deepEqual(searchNames("handbags heirloom", names), { categorySlug: null, brandId: null }, "whole words only")
  assert.deepEqual(searchNames("xo", searchIndex([], [{ id: "b4", name: "XO", handle: "xo" }, { id: "b5", name: "!!", handle: "" }])), { categorySlug: null, brandId: "b4" }, "a two-letter name only as the whole search")
  assert.deepEqual(searchNames("xo bags", searchIndex(cats, [{ id: "b4", name: "XO", handle: "xo" }])), { categorySlug: "bags", brandId: null })
})

test("price bands are the same in every currency", () => {
  assert.equal(priceBand(10_000 * 100, "NGN"), 1)
  assert.equal(priceBand(60_000 * 100, "NGN"), 3)
  assert.equal(priceBand(900_000 * 100, "NGN"), 5)
  assert.equal(priceBand(100, "XXX"), null)
})

/* ---------- Sending ---------- */

test("the website's batches fit the server's limits and lose nothing that fits", () => {
  const events: ActivityEvent[] = Array.from({ length: 120 }, (_, i) => ({ kind: "search", query: `${i} ${"ẹ".repeat(76)}`, at: NOW.toISOString() }))
  const bodies = activityBatches(events)
  assert.ok(bodies.length >= 3)
  for (const b of bodies) {
    assert.ok(Buffer.byteLength(b) <= ACTIVITY_MAX_BODY)
    assert.ok(JSON.parse(b).events.length <= 50)
  }
  assert.deepEqual(bodies.flatMap((b) => JSON.parse(b).events), events)
  assert.deepEqual(activityBatches([]), [])
})

test("where a page is", () => {
  const cases: [string, boolean, string | undefined][] = [["/", false, "home"], ["/shop", false, "shop"], ["/shop", true, "search"], ["/categories/bags", false, "category"], ["/brands/x", false, "brand"], ["/brands", false, undefined], ["/drops/x", false, "drop"], ["/products/x", false, "product"], ["/wishlist", false, "saved"], ["/checkout", false, undefined]]
  for (const [path, searching, want] of cases) assert.equal(activitySourceOf(path, searching), want, path)
})
