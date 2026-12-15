import { and, asc, eq, inArray } from "drizzle-orm"
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core"
import { catalogImages, catalogOptions, catalogProducts, catalogVariants } from "../db/schema/catalog"

/* The first product of a brand application, kept in step with the application on resubmission.
 * A rejected applicant fixes the product step (name, price, photos, sizes, stock) and submits
 * again: those changes reach the draft product that the first submission created, so Yard reviews,
 * and the brand later publishes, what the applicant last sent. Free of server-only imports (ids
 * and stock moves come in as `deps`) so it runs against an in-memory database in tests. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle Postgres database or transaction (PGlite, node-postgres)
type Db = PgDatabase<PgQueryResultHKT, any>

export type OnboardingProductInput = {
  name: string
  description: string
  priceMinor: number
  images: ({ path: string; alt: string } | { mediaId: string; alt: string })[]
  sizes: { label: string; stock: number }[]
}

export type OnboardingProductDeps = {
  newId: (prefix: string) => string
  /** Changes a variant's on-hand count with a stock movement row (catalog/stock.ts moveStock). */
  moveStock: (tx: Db, input: { variantId: string; brandId: string; delta: number; reason: "adjustment"; note?: string | null; actor?: { kind: string; id?: string | null } }) => Promise<unknown>
  /** A new size's SKU (onboardingSku). */
  skuFor: (size: string) => string
}

/** The product the first submission created: the brand's oldest one. */
export async function onboardingProductOf(tx: Db, brandId: string) {
  const [p] = await tx
    .select({ id: catalogProducts.id, status: catalogProducts.status })
    .from(catalogProducts)
    .where(eq(catalogProducts.brandId, brandId))
    .orderBy(asc(catalogProducts.createdAt), asc(catalogProducts.id))
    .limit(1)
  return p ?? null
}

/**
 * Applies a resubmitted application's product step to the draft product the first submission
 * created. Only a product still in draft is touched: one the brand has since put on sale is its own.
 * Sizes are matched by label (case aside): a kept size keeps its variant (and SKU) with its stock
 * set to the application's count, a new size gets a variant, and a size left out is archived (never
 * deleted: stock history points at it). Photos are replaced by the application's. Returns whether
 * the product was updated.
 */
export async function syncOnboardingProduct(
  tx: Db,
  input: { productId: string; brandId: string; categorySlug: string; currency: string; processingMin: number; processingMax: number; actorId: string; product: OnboardingProductInput; now: Date },
  deps: OnboardingProductDeps,
): Promise<boolean> {
  const { productId, brandId, product, actorId, now } = input
  const [current] = await tx
    .select({ status: catalogProducts.status, version: catalogProducts.version })
    .from(catalogProducts)
    .where(and(eq(catalogProducts.id, productId), eq(catalogProducts.brandId, brandId)))
    .for("update")
    .limit(1)
  if (!current || current.status !== "draft") return false

  await tx
    .update(catalogProducts)
    .set({
      title: product.name.trim(),
      description: product.description,
      categorySlug: input.categorySlug,
      priceMinor: product.priceMinor,
      currency: input.currency,
      processingMin: input.processingMin,
      processingMax: input.processingMax,
      version: current.version + 1,
      updatedAt: now,
      updatedBy: actorId,
    })
    .where(eq(catalogProducts.id, productId))

  // The Size axis lists the application's sizes, in its order.
  const sizeValues = product.sizes.map((s) => ({ value: s.label }))
  const [axis] = await tx.select({ id: catalogOptions.id }).from(catalogOptions).where(and(eq(catalogOptions.productId, productId), eq(catalogOptions.name, "Size"))).limit(1)
  if (axis) await tx.update(catalogOptions).set({ values: sizeValues }).where(eq(catalogOptions.id, axis.id))
  else await tx.insert(catalogOptions).values({ id: deps.newId("po"), productId, name: "Size", values: sizeValues, position: 0 })

  const variants = await tx
    .select({ id: catalogVariants.id, sku: catalogVariants.sku, options: catalogVariants.options, status: catalogVariants.status, onHand: catalogVariants.onHand, trackStock: catalogVariants.trackStock })
    .from(catalogVariants)
    .where(eq(catalogVariants.productId, productId))
  const key = (label: string | undefined) => (label ?? "").trim().toLowerCase()
  const kept = new Set<string>()
  const actor = { kind: "shopper", id: actorId }
  for (const [position, s] of product.sizes.entries()) {
    const match = variants.find((v) => !kept.has(v.id) && key(v.options.Size) === key(s.label))
    if (match) {
      kept.add(match.id)
      await tx
        .update(catalogVariants)
        .set({ options: { ...match.options, Size: s.label }, position, status: "active", updatedAt: now })
        .where(eq(catalogVariants.id, match.id))
      const delta = s.stock - match.onHand
      if (match.trackStock && delta !== 0) await deps.moveStock(tx, { variantId: match.id, brandId, delta, reason: "adjustment", note: "Stock from the resubmitted application", actor })
      continue
    }
    // SKUs are unique per brand: the plain one, or a suffixed one that is checked the same way.
    let sku = deps.skuFor(s.label)
    for (let attempt = 0; ; attempt++) {
      const [taken] = await tx.select({ id: catalogVariants.id }).from(catalogVariants).where(and(eq(catalogVariants.brandId, brandId), eq(catalogVariants.sku, sku))).limit(1)
      if (!taken) break
      if (attempt >= 5) throw new Error(`No free SKU for size ${s.label}`)
      sku = deps.skuFor(`${s.label}-${deps.newId("x").slice(-4)}`)
    }
    const variantId = deps.newId("pv")
    await tx.insert(catalogVariants).values({ id: variantId, productId, brandId, sku, options: { Size: s.label }, position })
    if (s.stock > 0) await deps.moveStock(tx, { variantId, brandId, delta: s.stock, reason: "adjustment", note: "Opening stock (onboarding)", actor })
  }
  const dropped = variants.filter((v) => !kept.has(v.id) && v.status !== "archived").map((v) => v.id)
  if (dropped.length) await tx.update(catalogVariants).set({ status: "archived", updatedAt: now }).where(inArray(catalogVariants.id, dropped))

  // Photos: the application's, in its order.
  await tx.delete(catalogImages).where(eq(catalogImages.productId, productId))
  if (product.images.length)
    await tx.insert(catalogImages).values(
      product.images.map((img, position) => ({ id: deps.newId("pi"), productId, brandId, mediaId: "mediaId" in img ? img.mediaId : null, path: "path" in img ? img.path : null, alt: img.alt || product.name, position })),
    )
  return true
}
