/**
 * What a person likes, and the order their picks come in. Pure (no server-only, no database): the
 * server hands in rows and gets numbers and ids back, and the tests check it directly.
 *
 * LIKES. Each thing a person did is worth points for the piece's category, brand and price band:
 *
 *   purchase 10 · loved it after delivery 8 · bag 6 · follow 6 (brand) · more like this 6 · save 5 · share 4
 *   view of 8 s or more 2 · shorter view 1 · search naming a category or brand 2
 *   taken off the saved list −4
 *   not for me −8 · seen three times or more and never opened −0.3 a time
 *
 * and every point halves in 21 days. So that no habit or single tap runs away with the feed:
 *  - one piece counts once for each thing done to it (its newest save, bag, share, …), and its
 *    views at most once a day and 4 points in all;
 *  - "not for me" and "seen, never opened" are about the piece: the piece itself steps back (or, for
 *    "not for me", never comes back), its brand takes a quarter of the points and its category an
 *    eighth, and all of them together never take a category below −3 or a brand below −6;
 *  - taking a piece off the saved list after buying it counts for nothing;
 *  - "Not for me" on a delivered order takes the purchase's points away and counts as "not for me".
 *
 * ORDER (rankForYou). The same shape as the plain For You order (catalog/fresh-sql.ts): in stock
 * first, three places in every four to the picks and one to the freshest pieces outside them. A
 * piece is on the picks' side when its category is one they picked or their likes point to it, or
 * its brand is one they follow or like. That side goes by
 *
 *   fresh score + 1.5 · affinity
 *   affinity = 0.5 · s(category) + 0.35 · s(brand) + 0.15 · s(price band) + 0.1 · tired
 *
 * with s(x) = x / (|x| + 8), so a little evidence moves a piece a little and a lot never more than a
 * bounded amount, and the seed still reshuffles pieces they'd like equally. A brand takes at most 3
 * of any 12 places while another brand has a piece left, and pieces they bought come after the
 * rest. It is a pure function of (pieces, likes, picks, seed): one seed is one order.
 *
 * With no likes nothing here runs: the feed is exactly the plain one.
 */
import type { ActivityKind } from "../../lib/activity"

const DAY_MS = 86_400_000

/** Days for a point to be worth half. */
export const LIKES_HALF_LIFE_DAYS = 21
export const LIKES_WEIGHTS = { purchase: 10, loved: 8, bag_add: 6, follow: 6, more_like_this: 6, save: 5, share: 4, view_long: 2, view: 1, search: 2, unsave: -4, not_for_me: -8, seen: -0.3 } as const
/** A view this long counts as a proper look. */
export const LONG_VIEW_SECONDS = 8
const VIEW_CAP = 4
/** Seen this often and never opened: the piece starts to step back. */
export const SEEN_MIN = 3
const SEEN_CAP = -3
const BRAND_SHARE = 0.25
const CATEGORY_SHARE = 0.125
const CATEGORY_FLOOR = -3
const BRAND_FLOOR = -6

/** How many rows a person's likes are worked out from (their newest). */
export const LIKES_MAX_ROWS = 2000
const MAX_BRANDS = 100
const MAX_TIRED = 200
const MAX_BOUGHT = 300

export type ActivityRow = {
  kind: ActivityKind
  at: Date
  productId: string | null
  brandId: string | null
  categorySlug: string | null
  priceBand: number | null
  query: string | null
  seconds: number | null
  count: number
}

export type Likes = {
  v: 1
  /** When the points were counted (ms): they fade from here. */
  at: number
  categories: Record<string, number>
  brands: Record<string, number>
  bands: Record<string, number>
  /** Pieces seen often and never opened, with their (negative) points. */
  tired: Record<string, number>
  bought: string[]
}

const fade = (from: number, to: number) => 0.5 ** (Math.max(0, to - from) / DAY_MS / LIKES_HALF_LIFE_DAYS)
const round = (n: number) => Math.round(n * 1000) / 1000
const add = (m: Map<string, number>, key: string | number | null, n: number) => {
  if (key !== null && key !== "" && n) m.set(String(key), (m.get(String(key)) ?? 0) + n)
}
/** The `max` entries furthest from zero, rounded, without the ones that no longer matter. */
const top = (m: Map<string, number>, max: number) =>
  Object.fromEntries(
    [...m]
      .map(([k, n]) => [k, round(n)] as const)
      .filter(([, n]) => Math.abs(n) >= 0.05)
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]) || (a[0] < b[0] ? -1 : 1))
      .slice(0, max),
  )

/** A person's likes from their activity rows (any order), or null when the rows say nothing. */
export function likesFrom(rows: readonly ActivityRow[], now: Date): Likes | null {
  const t = now.getTime()
  const categories = new Map<string, number>()
  const brands = new Map<string, number>()
  const bands = new Map<string, number>()
  const softCategories = new Map<string, number>()
  const softBrands = new Map<string, number>()
  const tired = new Map<string, number>()
  const bought: { id: string; at: number }[] = []

  type Piece = { row: ActivityRow; newest: Map<string, number>; views: Map<string, number>; seen: number; seenTimes: number }
  const pieces = new Map<string, Piece>()
  const follows = new Map<string, { at: number; on: boolean }>()
  const searches = new Map<string, ActivityRow>()
  const brandShares = new Map<string, number>()

  for (const r of rows) {
    const at = r.at.getTime()
    if (r.kind === "follow" || r.kind === "unfollow") {
      const cur = r.brandId ? follows.get(r.brandId) : undefined
      if (r.brandId && (!cur || at >= cur.at)) follows.set(r.brandId, { at, on: r.kind === "follow" })
      continue
    }
    if (r.kind === "search") {
      const cur = r.query ? searches.get(r.query) : undefined
      if (r.query && (!cur || r.at > cur.at)) searches.set(r.query, r)
      continue
    }
    if (!r.productId) {
      // Sharing a brand's page.
      if (r.kind === "share" && r.brandId) brandShares.set(r.brandId, Math.max(brandShares.get(r.brandId) ?? 0, at))
      continue
    }
    let p = pieces.get(r.productId)
    if (!p) pieces.set(r.productId, (p = { row: r, newest: new Map(), views: new Map(), seen: 0, seenTimes: 0 }))
    if (r.at > p.row.at) p.row = r
    if (r.kind === "product_view") {
      const day = String(Math.floor(at / DAY_MS))
      const points = ((r.seconds ?? 0) >= LONG_VIEW_SECONDS ? LIKES_WEIGHTS.view_long : LIKES_WEIGHTS.view) * fade(at, t)
      p.views.set(day, Math.max(p.views.get(day) ?? 0, points))
    } else if (r.kind === "seen") {
      p.seen += r.count * fade(at, t)
      p.seenTimes += r.count
    } else p.newest.set(r.kind, Math.max(p.newest.get(r.kind) ?? 0, at))
  }

  for (const [id, p] of pieces) {
    let points = Math.min(VIEW_CAP, [...p.views.values()].reduce((a, b) => a + b, 0))
    // Bought, delivered, and not for them after all.
    const disliked = p.newest.get("disliked")
    for (const kind of ["purchase", "loved", "bag_add", "more_like_this", "save", "share"] as const) {
      const at = p.newest.get(kind)
      if (at !== undefined && !(kind === "purchase" && disliked !== undefined)) points += LIKES_WEIGHTS[kind] * fade(at, t)
    }
    const unsaved = p.newest.get("unsave")
    if (unsaved !== undefined && !p.newest.has("purchase") && unsaved >= (p.newest.get("save") ?? 0)) points += LIKES_WEIGHTS.unsave * fade(unsaved, t)
    add(categories, p.row.categorySlug, points)
    add(brands, p.row.brandId, points)
    add(bands, p.row.priceBand, points)
    if (p.newest.has("purchase")) bought.push({ id, at: p.newest.get("purchase")! })

    let soft = 0
    const no = disliked === undefined ? p.newest.get("not_for_me") : Math.max(disliked, p.newest.get("not_for_me") ?? 0)
    if (no !== undefined) soft += LIKES_WEIGHTS.not_for_me * fade(no, t)
    const opened = p.views.size > 0 || p.newest.size > 0
    if (!opened && p.seenTimes >= SEEN_MIN) {
      const n = Math.max(SEEN_CAP, LIKES_WEIGHTS.seen * p.seen)
      add(tired, id, n)
      soft += n
    }
    add(softCategories, p.row.categorySlug, soft * CATEGORY_SHARE)
    add(softBrands, p.row.brandId, soft * BRAND_SHARE)
  }
  for (const [brandId, f] of follows) if (f.on) add(brands, brandId, LIKES_WEIGHTS.follow * fade(f.at, t))
  for (const [brandId, at] of brandShares) add(brands, brandId, LIKES_WEIGHTS.share * fade(at, t))
  for (const r of searches.values()) {
    const n = LIKES_WEIGHTS.search * fade(r.at.getTime(), t)
    add(categories, r.categorySlug, n)
    add(brands, r.brandId, n)
  }
  for (const [k, n] of softCategories) add(categories, k, Math.max(CATEGORY_FLOOR, n))
  for (const [k, n] of softBrands) add(brands, k, Math.max(BRAND_FLOOR, n))

  const likes: Likes = {
    v: 1,
    at: t,
    categories: top(categories, 50),
    brands: top(brands, MAX_BRANDS),
    bands: top(bands, 10),
    tired: top(tired, MAX_TIRED),
    bought: bought.sort((a, b) => b.at - a.at).slice(0, MAX_BOUGHT).map((b) => b.id),
  }
  return isEmpty(likes) ? null : likes
}

const isEmpty = (l: Likes) => !l.bought.length && [l.categories, l.brands, l.bands, l.tired].every((m) => Object.keys(m).length === 0)

/** Stored likes as they are worth at `now`: every point has gone on fading. Null for anything that isn't likes. */
export function likesAt(stored: unknown, now: Date): Likes | null {
  const l = stored as Likes | null
  if (!l || typeof l !== "object" || l.v !== 1) return null
  const f = fade(l.at, now.getTime())
  const faded = (m: Record<string, number>) => Object.fromEntries(Object.entries(m ?? {}).map(([k, n]) => [k, n * f]))
  const out: Likes = { v: 1, at: now.getTime(), categories: faded(l.categories), brands: faded(l.brands), bands: faded(l.bands), tired: faded(l.tired), bought: l.bought ?? [] }
  return isEmpty(out) ? null : out
}

/** The least a category or brand must be worth to lead the feed, and the share of their best one it must reach. */
export const LIKED_MIN = 4
const LIKED_SHARE = 0.25
const liked = (m: Record<string, number>) => {
  const best = Math.max(0, ...Object.values(m))
  return Object.keys(m).filter((k) => m[k] >= Math.max(LIKED_MIN, best * LIKED_SHARE))
}
/** Categories a person's likes point to. */
export const likedCategories = (l: Likes | null) => (l ? liked(l.categories) : [])
/** Brands a person's likes point to. */
export const likedBrands = (l: Likes | null) => (l ? liked(l.brands) : [])

/* ---------- The order ---------- */

export type RankPiece = {
  id: string
  brandId: string
  category: string
  band: number | null
  /** The plain For You score for this seed (0 to 1). */
  fresh: number
  /** In stock, of a brand that is selling: always before the rest. */
  buyable: boolean
}
export type RankPicks = { interests: readonly string[]; follows: readonly string[]; likes: Likes }

export const LIKES_WEIGHT = 1.5
const S_HALF = 8
/** What a picked category or a followed brand is worth before any activity says more. */
const INTEREST_POINTS = 4
const FOLLOW_POINTS = 6
/** Places per block, and how many of them are for discovery. */
const BLOCK = 4
/** A brand takes at most BRAND_MAX of any BRAND_WINDOW places while others remain. */
export const BRAND_MAX = 3
export const BRAND_WINDOW = 12

const s = (x: number) => x / (Math.abs(x) + S_HALF)

/** How much a piece is like what the person likes, about −0.8 to 0.9. */
export function affinity(p: Pick<RankPiece, "id" | "brandId" | "category" | "band">, picks: RankPicks): number {
  const { likes } = picks
  const category = (likes.categories[p.category] ?? 0) + (picks.interests.includes(p.category) ? INTEREST_POINTS : 0)
  const brand = picks.follows.includes(p.brandId) ? Math.max(likes.brands[p.brandId] ?? 0, FOLLOW_POINTS) : (likes.brands[p.brandId] ?? 0)
  const band = p.band === null ? 0 : (likes.bands[String(p.band)] ?? 0)
  return 0.5 * s(category) + 0.35 * s(brand) + 0.15 * s(band) + 0.1 * (likes.tired[p.id] ?? 0)
}

/** A small repeatable hash of the seed and a block number, 0 to 2: which of its last three places goes to discovery. */
function slotOf(seed: number, block: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(block + 1, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) % (BLOCK - 1)
}

/** The ids of `pieces` in one person's order for one seed: every piece exactly once. */
export function rankForYou(pieces: readonly RankPiece[], picks: RankPicks, seed: number): string[] {
  const categories = new Set([...picks.interests, ...likedCategories(picks.likes)])
  const brands = new Set([...picks.follows, ...likedBrands(picks.likes)])
  const bought = new Set(picks.likes.bought)
  // Set lookups once, not a list scan per piece.
  const fast: RankPicks = { ...picks, follows: [], interests: [] }
  const follows = new Set(picks.follows)
  const interests = new Set(picks.interests)
  const affinityOf = (p: RankPiece) => affinity(p, { ...fast, follows: follows.has(p.brandId) ? [p.brandId] : [], interests: interests.has(p.category) ? [p.category] : [] })

  type Scored = { p: RankPiece; score: number }
  const byScore = (a: Scored, b: Scored) => b.score - a.score || (a.p.id < b.p.id ? -1 : 1)
  const out: string[] = []
  const lately: string[] = []
  const counts = new Map<string, number>()
  const fits = (x: Scored) => (counts.get(x.p.brandId) ?? 0) < BRAND_MAX
  const place = (x: Scored) => {
    out.push(x.p.id)
    lately.push(x.p.brandId)
    counts.set(x.p.brandId, (counts.get(x.p.brandId) ?? 0) + 1)
    // The window the next place sees: the last eleven.
    if (lately.length >= BRAND_WINDOW) {
      const gone = lately.shift()!
      counts.set(gone, counts.get(gone)! - 1)
    }
  }
  /** Takes the first piece whose brand still fits, from the first list that has one; else the first piece there is. */
  const take = (lists: Scored[][]): Scored | undefined => {
    for (const list of lists) {
      const i = list.findIndex(fits)
      if (i !== -1) return list.splice(i, 1)[0]
    }
    return lists.find((list) => list.length)?.shift()
  }

  for (const group of [pieces.filter((p) => p.buyable), pieces.filter((p) => !p.buyable)]) {
    let mine: Scored[] = []
    const rest: Scored[] = []
    const after: Scored[] = []
    for (const p of group) {
      const a = affinityOf(p)
      if (bought.has(p.id)) after.push({ p, score: p.fresh })
      else if (categories.has(p.category) || brands.has(p.brandId)) mine.push({ p, score: p.fresh + LIKES_WEIGHT * a })
      // Outside the picks: the plain order, except that what they turned down steps back.
      else rest.push({ p, score: p.fresh + LIKES_WEIGHT * Math.min(0, a) })
    }
    mine.sort(byScore)
    // When nearly everything matches, the pieces least like the rest of their picks are the discovery.
    const short = Math.ceil((mine.length + rest.length) / BLOCK) - rest.length
    if (mine.length && short > 0) {
      rest.push(...mine.slice(mine.length - short).map((x) => ({ p: x.p, score: x.p.fresh })))
      mine = mine.slice(0, mine.length - short)
    }
    rest.sort(byScore)
    after.sort(byScore)
    for (let i = 0; mine.length || rest.length; i++) {
      const discovery = i % BLOCK === 1 + slotOf(seed, Math.floor(i / BLOCK))
      place(take(discovery ? [rest, mine] : [mine, rest])!)
    }
    while (after.length) place(take([after])!)
  }
  return out
}
