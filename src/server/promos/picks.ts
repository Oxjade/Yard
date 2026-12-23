import "server-only"
import { and, eq, gt, inArray, lte, or, sql } from "drizzle-orm"
import { cities, fold, type City } from "@/lib/around/gazetteer"
import { likesOf } from "../activity/feed"
import { likedBrands, likedCategories } from "../activity/likes"
import { db } from "../db"
import { brands, users } from "../db/schema"
import { catalogProducts } from "../db/schema/catalog"
import { productPublicWhere } from "../catalog/sellable"

/**
 * Weekly picks (Offers & picks kind 5): how many pieces published this week a shopper would care
 * about, and the shopper's city when Yard knows it.
 *
 * THE SEAM: picksFor() is the only thing weekly picks asks (user ids, window, now → count and
 * city); the push, its rules and its re-check don't know how a pick is chosen.
 *
 * A piece counts once when any of these holds: its brand is one the shopper follows; its category
 * is one of a piece they saved; its category is one of a piece they looked at in the last 30 days;
 * its category or brand is one their likes point to; its brand is in their city. A piece they marked
 * "Not for me" never counts. What they looked at and liked is read from their activity
 * (src/server/activity, what leads their For You feed) and never from the charts' rows, so "Clear my
 * activity" clears it here too. With Personal picks off, what they looked at, saved and liked is
 * left out: follows and city only.
 */
export type Picks = { count: number; city: { slug: string; name: string } | null }

const VIEWED_DAYS = 30

/** A gazetteer city for free text ("Lagos", "lekki phase 1", "Eko"): exact names and aliases only, never a guess. */
export function cityFromText(text: string | null | undefined): City | null {
  const q = fold(text ?? "")
  if (!q) return null
  for (const c of cities) {
    if ([c.name, ...c.aliases].some((n) => fold(n) === q)) return c
    if (c.neighbourhoods.some((h) => [h.name, ...h.aliases].some((n) => fold(n) === q))) return c
  }
  return null
}

/** Where the shopper last shipped to (newest order or checkout), else the city on the account. */
export async function userCities(userIds: string[]): Promise<Map<string, City | null>> {
  const out = new Map<string, City | null>()
  if (!userIds.length) return out
  const d = await db()
  // Spelled out: drizzle leaves columns unqualified in a one-table select, and a bare "id" inside
  // these subqueries would name the subquery's own table.
  const uid = sql.raw('"users"."id"')
  const rows = await d
    .select({
      id: users.id,
      city: sql<string | null>`coalesce(
        (select o.ship_to_city from order_refs o where o.customer_id = ${uid} and coalesce(o.ship_to_city, '') <> '' order by o.placed_at desc limit 1),
        (select ck.ship_to->>'city' from checkouts ck where ck.customer_id = ${uid} and coalesce(ck.ship_to->>'city', '') <> '' order by ck.created_at desc limit 1),
        "users"."city")`,
    })
    .from(users)
    .where(inArray(users.id, userIds))
  for (const r of rows) out.set(r.id, cityFromText(r.city))
  return out
}

/** New pieces in (since, now] matching each shopper (see above). One bounded query per shopper. */
export async function picksFor(userIds: string[], since: Date, now: Date): Promise<Map<string, Picks>> {
  const out = new Map<string, Picks>()
  const d = await db()
  const cityOf = await userCities(userIds)
  const likes = await likesOf(userIds, now)
  const viewedFrom = new Date(now.getTime() - VIEWED_DAYS * 86_400_000).toISOString()
  for (const userId of userIds) {
    const city = cityOf.get(userId) ?? null
    const mine = likes.get(userId)
    const personal = !mine?.off
    const categories = likedCategories(mine?.likes ?? null)
    const brandIds = likedBrands(mine?.likes ?? null)
    const [row] = await d
      .select({ n: sql<number>`count(distinct ${catalogProducts.id})::int` })
      .from(catalogProducts)
      .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
      .where(
        and(
          productPublicWhere(now),
          gt(catalogProducts.publishedAt, since),
          lte(catalogProducts.publishedAt, now),
          personal ? sql`not exists (select 1 from hidden_pieces h where h.person_id = ${userId} and h.product_id = ${catalogProducts.id})` : undefined,
          or(
            sql`${catalogProducts.brandId} in (select f.brand_id from shopper_follows f where f.user_id = ${userId})`,
            personal ? sql`${catalogProducts.categorySlug} in (select sp.category_slug from shopper_wishlist w join catalog_products sp on sp.id = w.product_id where w.user_id = ${userId})` : undefined,
            personal ? sql`${catalogProducts.categorySlug} in (select e.category_slug from activity_events e where e.person_id = ${userId} and e.kind = 'product_view' and e.at >= ${viewedFrom}::timestamptz)` : undefined,
            categories.length ? inArray(catalogProducts.categorySlug, categories) : undefined,
            brandIds.length ? inArray(catalogProducts.brandId, brandIds) : undefined,
            city ? eq(brands.citySlug, city.slug) : undefined,
          ),
        ),
      )
    out.set(userId, { count: Number(row?.n ?? 0), city: city ? { slug: city.slug, name: city.name } : null })
  }
  return out
}
