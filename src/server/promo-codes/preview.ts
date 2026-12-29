import "server-only"
import { inArray } from "drizzle-orm"
import type { PromoPreviewRequest, PromoPreviewResponse } from "@/lib/api/contracts/promotions"
import { normalizePromoCodes } from "@/lib/promos"
import type { ShopperActor } from "../auth/dal"
import { cartLinesOf } from "../cart"
import { asCurrency, groupByBrand, priceLines, type BrandGroup } from "../cart/pricing"
import { db } from "../db"
import { brands } from "../db/schema/brands"
import { pricePromoCodes, type PromoBagLine } from "./uses"

/** The priced bag as the promo rules read it. */
export const promoBag = (groups: readonly BrandGroup[]): PromoBagLine[] => groups.flatMap((g) => g.lines.map((l) => ({ variantId: l.variantId, productId: l.productId!, brandId: g.brandId, lineMinor: l.lineMinor })))

/**
 * POST /api/checkout/promo: what the typed codes take off the shopper's server cart. Nothing is
 * taken or stored; the same rules run again when the order is placed (payments/checkout.ts).
 */
export async function previewPromoCodes(actor: ShopperActor, body: PromoPreviewRequest): Promise<PromoPreviewResponse> {
  const currency = asCurrency(body.currency)
  const { lines: raw } = await cartLinesOf({ kind: "customer", customerId: actor.userId })
  const groups = groupByBrand(await priceLines(raw, currency))
  const d = await db()
  const r = await pricePromoCodes(d, { customerId: actor.userId, codes: normalizePromoCodes(body.codes), currency, lines: promoBag(groups) })
  const names = r.applied.length ? new Map((await d.select({ id: brands.id, name: brands.name }).from(brands).where(inArray(brands.id, r.applied.map((a) => a.brandId)))).map((b) => [b.id, b.name])) : new Map<string, string>()
  return {
    applied: r.applied.map(({ brandId, code, label, discountMinor, lines }) => ({ brandId, brandName: names.get(brandId) ?? "", code, label, discountMinor, lines })),
    refused: r.refused.map(({ code, message }) => ({ code, message })),
    discountMinor: r.discountMinor,
  }
}
