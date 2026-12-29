import "server-only"
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"
import type { CurrencyCode } from "@/config/markets"
import { dateIn } from "@/lib/data/zones"
import { choosePromos, PROMO_CODE_PATTERN, type AppliedPromo, type PromoCandidate, type RefusedPromo } from "@/lib/promos"
import { inTransaction, type Executor, type Tx } from "../db"
import { brands } from "../db/schema/brands"
import { catalogCollectionProducts } from "../db/schema/catalog"
import { checkouts } from "../db/schema/payments"
import { promoCodes, promoUses } from "../db/schema/promo-codes"
import { newId } from "../ids"

/**
 * Promo codes at checkout: what the typed codes take off a bag, and one order's use of a code
 * (docs/APP.md › Promo codes). The rules are pure (src/lib/promos.ts); this reads the codes and
 * keeps the uses. No imports from payments or orders: both call this.
 */

export type PromoBagLine = { variantId: string; productId: string; brandId: string; lineMinor: number }
export type PromoPricing = { applied: AppliedPromo[]; refused: RefusedPromo[]; discountMinor: number }

/**
 * Prices the codes on the bag. `lock` (inside the checkout's transaction) locks the codes' rows
 * first, in id order, so the counts read after it are final: the last use can't be taken twice.
 * The shopper's own use in a checkout they haven't paid yet doesn't count against them: starting a
 * new one replaces it and gives the use back. One whose payment is in (held for review) stays, so it counts.
 */
export async function pricePromoCodes(d: Executor, input: { customerId: string; codes: readonly string[]; currency: CurrencyCode; lines: readonly PromoBagLine[]; at?: number; lock?: boolean }): Promise<PromoPricing> {
  if (!input.codes.length) return { applied: [], refused: [], discountMinor: 0 }
  if (input.lock && !inTransaction()) throw new Error("pricePromoCodes: lock needs a transaction")
  const at = input.at ?? Date.now()
  const words = input.codes.filter((c) => PROMO_CODE_PATTERN.test(c))
  const brandIds = [...new Set(input.lines.map((l) => l.brandId))]
  const candidates: PromoCandidate[] = []
  const collectionsOf = new Map<string, string[]>()
  if (words.length && brandIds.length) {
    const query = d
      .select()
      .from(promoCodes)
      .where(and(inArray(promoCodes.code, words), inArray(promoCodes.brandId, brandIds), isNull(promoCodes.deletedAt)))
      .orderBy(asc(promoCodes.id))
    const rows = input.lock ? await query.for("update") : await query
    if (rows.length) {
      const stays = sql`(${promoUses.status} = 'confirmed' or ${checkouts.status} <> 'pending_payment')`
      const uses = await d
        .select({
          promoId: promoUses.promoId,
          used: sql<number>`count(*) filter (where ${stays} or ${promoUses.userId} <> ${input.customerId})::int`,
          mine: sql<number>`count(*) filter (where ${stays} and ${promoUses.userId} = ${input.customerId})::int`,
        })
        .from(promoUses)
        .leftJoin(checkouts, eq(checkouts.id, promoUses.checkoutId))
        .where(and(inArray(promoUses.promoId, rows.map((r) => r.id)), inArray(promoUses.status, ["pending", "confirmed"])))
        .groupBy(promoUses.promoId)
      const zones = new Map((await d.select({ id: brands.id, timeZone: brands.timeZone }).from(brands).where(inArray(brands.id, [...new Set(rows.map((r) => r.brandId))]))).map((b) => [b.id, b.timeZone]))
      for (const r of rows) {
        const u = uses.find((x) => x.promoId === r.id)
        candidates.push({
          id: r.id,
          brandId: r.brandId,
          code: r.code,
          discountType: r.discountType as PromoCandidate["discountType"],
          value: r.value,
          currency: r.currency as CurrencyCode,
          scope: r.scope as PromoCandidate["scope"],
          collectionIds: r.collectionIds,
          productIds: r.productIds,
          startsOn: r.startsOn,
          endsOn: r.endsOn,
          usageLimit: r.usageLimit,
          paused: r.paused,
          oncePerCustomer: r.oncePerCustomer,
          used: Number(u?.used ?? 0),
          usedByCustomer: Number(u?.mine ?? 0) > 0,
          today: dateIn(zones.get(r.brandId) ?? "UTC", at),
        })
      }
      const collectionIds = [...new Set(rows.filter((r) => r.scope === "collection").flatMap((r) => r.collectionIds))]
      if (collectionIds.length) {
        const inside = await d
          .select()
          .from(catalogCollectionProducts)
          .where(and(inArray(catalogCollectionProducts.collectionId, collectionIds), inArray(catalogCollectionProducts.productId, [...new Set(input.lines.map((l) => l.productId))])))
        for (const c of inside) collectionsOf.set(c.productId, [...(collectionsOf.get(c.productId) ?? []), c.collectionId])
      }
    }
  }
  return choosePromos({ codes: input.codes, candidates, lines: input.lines.map((l) => ({ ...l, collectionIds: collectionsOf.get(l.productId) })), currency: input.currency })
}

/** Takes one use per applied code, for the order of its shop. Same transaction as the locked pricePromoCodes. */
export async function takePromoUses(tx: Tx, input: { customerId: string; checkoutId: string; currency: string; applied: readonly AppliedPromo[]; orderIdByBrand: ReadonlyMap<string, string> }): Promise<void> {
  if (!input.applied.length) return
  await tx.insert(promoUses).values(
    input.applied.map((a) => {
      const orderRefId = input.orderIdByBrand.get(a.brandId)
      if (!orderRefId) throw new Error("promo codes: no order for the code's shop")
      return { id: newId("pu"), promoId: a.promoId, brandId: a.brandId, userId: input.customerId, checkoutId: input.checkoutId, orderRefId, code: a.code, discountMinor: a.discountMinor, currency: input.currency }
    }),
  )
}

/** The order was paid: its use counts for good. A use already given back stays given back. */
export async function confirmPromoUse(tx: Tx, orderRefId: string): Promise<void> {
  await tx.update(promoUses).set({ status: "confirmed" }).where(and(eq(promoUses.orderRefId, orderRefId), eq(promoUses.status, "pending")))
}

/** The checkout failed, expired or was replaced: the uses it took are free again. */
export async function releaseCheckoutPromoUses(tx: Tx, checkoutId: string): Promise<void> {
  await tx.update(promoUses).set({ status: "released" }).where(and(eq(promoUses.checkoutId, checkoutId), eq(promoUses.status, "pending")))
}

/** The whole order was cancelled, paid or not: its use is free again. */
export async function releaseOrderPromoUse(tx: Tx, orderRefId: string): Promise<void> {
  await tx.update(promoUses).set({ status: "released" }).where(and(eq(promoUses.orderRefId, orderRefId), inArray(promoUses.status, ["pending", "confirmed"])))
}
