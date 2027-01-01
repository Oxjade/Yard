import "server-only"
import { count, inArray } from "drizzle-orm"
import { invalidateMemo, memo } from "../cache"
import { refusedSampleBrand } from "../catalog/sample-guard"
import { db } from "../db"
import { brands, shopperFollows } from "../db/schema"

/** Public follower counts: the brand's baseline plus real follows. */
export async function followerCounts(brandIds: string[]): Promise<Record<string, number>> {
  const ids = [...new Set(brandIds)].filter((id) => !refusedSampleBrand(id)).slice(0, 100)
  if (!ids.length) return {}
  const d = await db()
  const [base, real] = await Promise.all([
    d.select({ id: brands.id, base: brands.followersBase }).from(brands).where(inArray(brands.id, ids)),
    d.select({ id: shopperFollows.brandId, n: count() }).from(shopperFollows).where(inArray(shopperFollows.brandId, ids)).groupBy(shopperFollows.brandId),
  ])
  const realBy = new Map(real.map((r) => [r.id, r.n]))
  return Object.fromEntries(base.map((b) => [b.id, b.base + (realBy.get(b.id) ?? 0)]))
}

export async function followerCount(brandId: string) {
  return (await followerCounts([brandId]))[brandId] ?? 0
}

/** The count for public pages: memoised 30 s like the catalogue reads, and dropped when someone follows or unfollows. */
export function publicFollowerCount(brandId: string) {
  return memo(`follows:count:${brandId}`, 30_000, () => followerCount(brandId))
}

export function dropFollowerCount(brandId: string) {
  invalidateMemo(`follows:count:${brandId}`)
}
