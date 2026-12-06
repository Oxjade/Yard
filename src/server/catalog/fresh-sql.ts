import { asc, desc, inArray, sql, type SQL } from "drizzle-orm"
import { catalogProducts } from "../db/schema/catalog"

/**
 * `sort=fresh` (the apps' For You feed): newest pieces near the top, reshuffled on every refresh,
 * and led by the shopper's picks when the request carries any (For You, below). No server-only, so
 * the tests run it on a real database.
 *
 *   score = 0.55 · exp(−ageDays / 4) + 0.45 · h(id, seed)        (highest first, ties by id)
 *
 * h is the product id hashed with the seed (Postgres hashtext), spread evenly over [0, 1). The
 * order is a pure function of (seed, UTC day, catalogue), so one seed pages through `offset` with
 * no duplicates or gaps, and another seed gives another order.
 *
 * Tuning (simulated on the live catalogue and on faster-growing ones): a piece listed today scores
 * at least 0.55 and every piece over 6.8 days old scores below that, so today's pieces always rank
 * above everything older than a week and usually within the first few places; a piece 3 days old
 * makes a 24-piece first page most of the time. The short decay (4 days rather than 10) stops
 * 1–3-week-old pieces crowding page 1, leaving room for older pieces with a lucky hash, a different
 * few each refresh, as long as fewer than about a page of pieces were listed in the last few days.
 *
 * For You (forYouOrder). The picks are the `interests` param (category slugs) and, for a signed-in
 * shopper, the brands they follow (shopper_follows). `looks` is accepted but not used: no product or
 * brand column records a look. A piece matches when its category is picked or its brand followed
 * (category_slug only: subcategories are names within a category, none maps to another category's
 * slug); m (1 or 2) is how many of the two it matches. Pieces are split into matching and the rest,
 * each side in its own fresh order, then placed:
 *
 *   matching:  score + 0.2 · (m − 1)    the r-th (from 0) at place  r / 0.75
 *   the rest:  score                    the j-th (from 0) at place  (j + u(id, seed)) / 0.25
 *
 * and listed by place (after in-stock first, as every sort; ties: matching first, then id), where u
 * is a second hash of id and seed, salted apart from h, uniform over [0, 1). So each block of four
 * places [4k, 4k + 4) holds matching pieces 3k to 3k + 2 and the k-th other piece, which lands 2nd,
 * 3rd or 4th in its block as u falls (the 1st place of every block, so of the feed, is a pick):
 * while both sides last, 3 of every 4 places go to the picks (exactly 18 of a 24-piece page) and the
 * 4th to the freshest pieces outside them (discovery), not lined up in one column of a grid; when one
 * side runs out, the other carries on in its own order. Without picks it is exactly the plain order.
 *
 * Why places rather than a bonus added to the score: simulated with a flat bonus B for a match, the
 * share of page 1 that matches is set by how many pieces match and how fast the catalogue grows, not
 * by B. On the live catalogue (215 pieces, 205 of them listed 2–4 weeks ago, so h decides) B = 0.3
 * gave 65% for jewelry (22 pieces) and 100% for fashion (99); on one listing 15 a day, 57% and 77%;
 * on 60 a day, 54% and 98%. No B gives about 3 in 4 for both a rare and a common pick, and one large
 * enough for rare picks leaves no room for discovery with common ones. Placing by rank gave exactly
 * 18 of 24 in every case simulated where at least 18 pieces matched (215–5,000 pieces, 3–60 listed a
 * day, picks matching 6–93% of the catalogue, following the biggest brand included); the other 6 went
 * to the freshest pieces outside the picks in their plain fresh order (all 6 under a week old once
 * the catalogue lists 15 a day). Within each side the fresh score still decides, so a piece
 * listed today in a picked category leads its side: on the live catalogue plus four pieces listed
 * today it came 1st to 5th for every seed; listing 15 a day (one or three a day in the pick), mean
 * place 1.7 (jewelry) and 5.8 (fashion). When fewer than 18 pieces match, all of them make page 1,
 * 3 of every 4 of its first places until they run out.
 *
 * The 0.2 for a second match (a followed brand's piece in a picked category) is what being listed
 * about 1.8 days later is worth at the top: such a piece beats a single match of the same age 85% of
 * the time, while a single match listed today still beats a double one a week old 9 times in 10.
 *
 * Paging stays exact: ranks are counted over everything the filters match, not the page, so the
 * order is a pure function of (seed, UTC day, picks, catalogue).
 */
export const FRESH_RECENCY_WEIGHT = 0.55
export const FRESH_HASH_WEIGHT = 0.45
/** Days for the recency boost to fall to 1/e (half-life about 2.8 days). */
export const FRESH_DECAY_DAYS = 4

const DAY_MS = 86_400_000

/**
 * The seed and age anchor of one request. Ages are measured from the start of the current UTC
 * day, not the request time, so a seed's order holds all day while a shopper pages through it
 * (anything listed today counts as age 0). Without a seed, the UTC day number is the seed: plain
 * `sort=fresh` is the same for everyone all day.
 */
export function freshSort(seed: number | undefined, now = new Date()) {
  const day = Math.floor(now.getTime() / DAY_MS)
  return { seed: seed ?? day, day, anchor: new Date(day * DAY_MS) }
}
export type FreshSort = ReturnType<typeof freshSort>

/** SQL: h(id, seed), uniform in [0, 1). */
export function freshHashSql(seed: number): SQL<number> {
  return sql<number>`((hashtext(${catalogProducts.id} || ':' || ${String(seed)}::text)::float8 + 2147483648) / 4294967296)`
}

/** SQL: the product's score. The age is clamped to [0, 60 · decay] days: exp() underflowing is an error in Postgres. */
export function freshScoreSql(f: Pick<FreshSort, "seed" | "anchor">): SQL<number> {
  const ageDays = sql`(extract(epoch from (${f.anchor.toISOString()}::timestamptz - coalesce(${catalogProducts.publishedAt}, ${catalogProducts.createdAt})))::float8 / 86400)`
  const recency = sql`exp(-least(greatest(${ageDays}, 0) / ${FRESH_DECAY_DAYS}::float8, 60))`
  return sql<number>`(${FRESH_RECENCY_WEIGHT}::float8 * ${recency} + ${FRESH_HASH_WEIGHT}::float8 * ${freshHashSql(f.seed)})`
}

/** ORDER BY terms for sort=fresh (after the in-stock-first key): score, then id. */
export function freshOrder(f: Pick<FreshSort, "seed" | "anchor">): SQL[] {
  return [desc(freshScoreSql(f)), asc(catalogProducts.id)]
}

/* ---------- For You: the shopper's picks and follows ---------- */

/** What one For You request is personalised by. Empty lists: nothing (the plain fresh order). */
export type ForYouPicks = {
  /** Category slugs from the `interests` param (already checked against the known categories). */
  interests: readonly string[]
  /** Brands the signed-in shopper follows. */
  brandIds: readonly string[]
}

/** The share of places that go to pieces matching the shopper's picks or follows (3 of every 4). */
export const FOR_YOU_MATCH_SHARE = 0.75
/** Added to the fresh score, within the matching pieces, for each match beyond the first (a followed brand's piece in a picked category). */
export const FOR_YOU_EXTRA_MATCH_WEIGHT = 0.2

export const hasForYouPicks = (p: ForYouPicks) => p.interests.length > 0 || p.brandIds.length > 0

/** SQL: how many of the picks the piece matches (0–2). */
function matchCountSql(p: ForYouPicks): SQL<number> {
  const hits: SQL[] = []
  if (p.interests.length) hits.push(sql`(${inArray(catalogProducts.categorySlug, [...p.interests])})::int`)
  if (p.brandIds.length) hits.push(sql`(${inArray(catalogProducts.brandId, [...p.brandIds])})::int`)
  return sql<number>`(${sql.join(hits, sql` + `)})`
}

/** SQL: u(id, seed), a second uniform hash (salted apart from h): where a piece that doesn't match sits within its block of four places. */
export function forYouSlotHashSql(seed: number): SQL<number> {
  return sql<number>`((hashtext(${catalogProducts.id} || ':' || ${String(seed)}::text || ':slot')::float8 + 2147483648) / 4294967296)`
}

/**
 * ORDER BY terms for a personalised sort=fresh, after the in-stock-first key; `group` is that key's
 * predicate (the interleave runs within each group). Without picks, exactly freshOrder.
 */
export function forYouOrder(f: Pick<FreshSort, "seed" | "anchor">, picks: ForYouPicks, group: SQL): SQL[] {
  if (!hasForYouPicks(picks)) return freshOrder(f)
  const n = matchCountSql(picks)
  const matched = sql`(${n} > 0)`
  // Within its side, a piece keeps its fresh score; one matching twice gets the extra weight.
  const score = sql`(${freshScoreSql(f)} + ${FOR_YOU_EXTRA_MATCH_WEIGHT}::float8 * greatest(${n} - 1, 0))`
  const rank = sql`(row_number() over (partition by ${group}, ${matched} order by ${score} desc, ${catalogProducts.id} asc) - 1)::float8`
  // Place: the r-th matching piece (from 0) at r / 0.75, the j-th other piece at (j + u) / 0.25, so each
  // block of four places [4k, 4k + 4) holds matching pieces 3k–3k+2 and other piece k (2nd–4th, by u).
  const place = sql`((${rank} + case when ${matched} then 0 else ${forYouSlotHashSql(f.seed)} end) / case when ${matched} then ${FOR_YOU_MATCH_SHARE}::float8 else ${1 - FOR_YOU_MATCH_SHARE}::float8 end)`
  return [asc(place), desc(matched), asc(catalogProducts.id)]
}
