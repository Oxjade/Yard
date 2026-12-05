import { asc, desc, sql, type SQL } from "drizzle-orm"
import { catalogProducts } from "../db/schema/catalog"

/**
 * `sort=fresh` (the apps' For You feed): newest pieces near the top, reshuffled on every refresh.
 * No server-only, so the tests run it on a real database.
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
