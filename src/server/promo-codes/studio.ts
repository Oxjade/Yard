import "server-only"
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm"
import type { CurrencyCode } from "@/config/markets"
import { PROMO_FIELD_MESSAGES, PROMO_MAX_PER_BRAND, promotionProblems, type PromotionCreateBody, type PromotionDto, type PromotionsResponse, type PromotionUpdateBody } from "@/lib/api/contracts/promotions"
import { dateIn } from "@/lib/data/zones"
import { convert } from "@/lib/money"
import { promoStatus } from "@/lib/promos"
import { writeAudit } from "../audit"
import type { BrandActor } from "../auth/dal"
import { db, withTx, type Executor, type Tx } from "../db"
import { brands } from "../db/schema/brands"
import { catalogCollections, catalogProducts } from "../db/schema/catalog"
import { orderRefs } from "../db/schema/orders"
import { promoCodes, promoUses } from "../db/schema/promo-codes"
import { badRequest, conflict, forbidden, HttpError, notFound, rule } from "../http/errors"
import { newId } from "../ids"

/**
 * Studio › Promotions: a shop's own codes (docs/APP.md › Promo codes). Every member may read them;
 * the shop's owners and admins make, change, pause and delete them, because the shop pays for the
 * discount. Every write is audited. Yard setup never gets here (YARD_SETUP_PATHS in http/route.ts).
 */

type Row = typeof promoCodes.$inferSelect

const mayEdit = (actor: BrandActor) => actor.role === "owner" || actor.role === "admin"
function assertMayEdit(actor: BrandActor) {
  if (!mayEdit(actor)) throw forbidden("Only the shop's owners and admins can change promo codes.")
}

const isUniqueViolation = (e: unknown): boolean => {
  const err = e as { code?: string; cause?: unknown } | null
  return !!err && (err.code === "23505" || isUniqueViolation(err.cause))
}
const codeTaken = () => new HttpError(409, "conflict", PROMO_FIELD_MESSAGES.codeTaken, { code: PROMO_FIELD_MESSAGES.codeTaken })

async function brandOf(d: Executor, brandId: string) {
  const [b] = await d.select({ currency: brands.currency, timeZone: brands.timeZone }).from(brands).where(eq(brands.id, brandId)).limit(1)
  if (!b) throw notFound("That brand doesn't exist.")
  return b
}

/** Uses that count (paid or being paid), and what the paid orders saved and sold, in each code's currency. */
async function usage(d: Executor, rows: Pick<Row, "id" | "currency">[]) {
  const out = new Map<string, { used: number; savedMinor: number; salesMinor: number }>()
  if (!rows.length) return out
  const sums = await d
    .select({
      promoId: promoUses.promoId,
      currency: promoUses.currency,
      used: sql<number>`count(*)::int`,
      saved: sql<number>`coalesce(sum(${promoUses.discountMinor}) filter (where ${promoUses.status} = 'confirmed'), 0)::bigint`,
      sales: sql<number>`coalesce(sum(${orderRefs.subtotalMinor}) filter (where ${promoUses.status} = 'confirmed'), 0)::bigint`,
    })
    .from(promoUses)
    .innerJoin(orderRefs, eq(orderRefs.id, promoUses.orderRefId))
    .where(and(inArray(promoUses.promoId, rows.map((r) => r.id)), inArray(promoUses.status, ["pending", "confirmed"])))
    .groupBy(promoUses.promoId, promoUses.currency)
  const currencyOf = new Map(rows.map((r) => [r.id, r.currency]))
  for (const s of sums) {
    const to = currencyOf.get(s.promoId) as CurrencyCode
    const cur = out.get(s.promoId) ?? { used: 0, savedMinor: 0, salesMinor: 0 }
    out.set(s.promoId, {
      used: cur.used + Number(s.used),
      savedMinor: cur.savedMinor + convert(Number(s.saved), s.currency as CurrencyCode, to),
      salesMinor: cur.salesMinor + convert(Number(s.sales), s.currency as CurrencyCode, to),
    })
  }
  return out
}

function toDto(r: Row, u: { used: number; savedMinor: number; salesMinor: number } | undefined, today: string): PromotionDto {
  const used = u?.used ?? 0
  return {
    id: r.id,
    code: r.code,
    note: r.note,
    discountType: r.discountType as PromotionDto["discountType"],
    value: r.value,
    scope: r.scope as PromotionDto["scope"],
    collectionIds: r.collectionIds,
    productIds: r.productIds,
    startsOn: r.startsOn,
    endsOn: r.endsOn,
    usageLimit: r.usageLimit,
    oncePerCustomer: r.oncePerCustomer,
    paused: r.paused,
    used,
    savedMinor: u?.savedMinor ?? 0,
    salesMinor: u?.salesMinor ?? 0,
    currency: r.currency,
    status: promoStatus({ ...r, used }, today),
    createdAt: r.createdAt.toISOString(),
  }
}

async function dtoOf(d: Executor, r: Row): Promise<PromotionDto> {
  const { timeZone } = await brandOf(d, r.brandId)
  return toDto(r, (await usage(d, [r])).get(r.id), dateIn(timeZone, Date.now()))
}

export async function listPromotions(actor: BrandActor): Promise<PromotionsResponse> {
  const d = await db()
  const { timeZone } = await brandOf(d, actor.brandId)
  const rows = await d
    .select()
    .from(promoCodes)
    .where(and(eq(promoCodes.brandId, actor.brandId), isNull(promoCodes.deletedAt)))
    .orderBy(desc(promoCodes.createdAt), desc(promoCodes.id))
    .limit(PROMO_MAX_PER_BRAND)
  const u = await usage(d, rows)
  const today = dateIn(timeZone, Date.now())
  return { promotions: rows.map((r) => toDto(r, u.get(r.id), today)), canEdit: mayEdit(actor) }
}

type Scope = Pick<Row, "collectionIds" | "productIds"> & { scope: string }

/** Only the chosen kind keeps its ids, and they must be this shop's. */
async function scopeValues(d: Executor, brandId: string, p: Scope) {
  const collectionIds = p.scope === "collection" ? [...new Set(p.collectionIds)] : []
  const productIds = p.scope === "products" ? [...new Set(p.productIds)] : []
  if (collectionIds.length) {
    const found = await d.select({ id: catalogCollections.id }).from(catalogCollections).where(and(eq(catalogCollections.brandId, brandId), inArray(catalogCollections.id, collectionIds)))
    if (found.length !== collectionIds.length) throw badRequest({ collectionIds: "Choose one of your collections." })
  }
  if (productIds.length) {
    const found = await d.select({ id: catalogProducts.id }).from(catalogProducts).where(and(eq(catalogProducts.brandId, brandId), inArray(catalogProducts.id, productIds)))
    if (found.length !== productIds.length) throw badRequest({ productIds: "Choose products from your shop." })
  }
  return { collectionIds, productIds }
}

const audit = (tx: Tx, actor: BrandActor, action: string, r: Row, ipHash: string | null, meta: Record<string, unknown> = {}) =>
  // Joins the transaction through db().
  writeAudit({ actor: { kind: "brand", id: actor.userId, name: actor.name, role: actor.role }, action, target: r.code, subjectType: "promo_code", subjectId: r.id, brandId: r.brandId, ipHash, meta })

export async function createPromotion(actor: BrandActor, body: PromotionCreateBody, ipHash: string | null): Promise<PromotionDto> {
  assertMayEdit(actor)
  try {
    return await withTx(async (tx) => {
      const { currency } = await brandOf(tx, actor.brandId)
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(promoCodes).where(and(eq(promoCodes.brandId, actor.brandId), isNull(promoCodes.deletedAt)))
      if (Number(n.n) >= PROMO_MAX_PER_BRAND) throw rule(`You have ${PROMO_MAX_PER_BRAND} promo codes. Delete one you don't use to make another.`)
      const [row] = await tx
        .insert(promoCodes)
        .values({ id: newId("pc"), brandId: actor.brandId, ...body, ...(await scopeValues(tx, actor.brandId, body)), currency, createdBy: actor.userId })
        .returning()
      await audit(tx, actor, "promotion.created", row, ipHash, { discountType: row.discountType, value: row.value, currency: row.currency, scope: row.scope, startsOn: row.startsOn, endsOn: row.endsOn, usageLimit: row.usageLimit, oncePerCustomer: row.oncePerCustomer })
      return dtoOf(tx, row)
    })
  } catch (e) {
    if (isUniqueViolation(e)) throw codeTaken()
    throw e
  }
}

/** This shop's code, locked: a checkout taking a use waits, and so does this while one does. */
async function lockOwn(tx: Tx, brandId: string, id: string): Promise<Row> {
  const [row] = await tx
    .select()
    .from(promoCodes)
    .where(and(eq(promoCodes.id, id), eq(promoCodes.brandId, brandId), isNull(promoCodes.deletedAt)))
    .for("update")
  if (!row) throw notFound("That promo code doesn't exist any more.")
  return row
}

/** What can't change once someone has used the code: past orders say what it was. */
const FIXED_ONCE_USED = ["code", "discountType", "value", "scope", "collectionIds", "productIds"] as const
const same = (a: unknown, b: unknown) => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((v) => b.includes(v)) : a === b)

export async function updatePromotion(actor: BrandActor, id: string, body: PromotionUpdateBody, ipHash: string | null): Promise<PromotionDto> {
  assertMayEdit(actor)
  try {
    return await withTx(async (tx) => {
      const before = await lockOwn(tx, actor.brandId, id)
      const patch = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as PromotionUpdateBody
      const next = { ...before, ...patch } as Row
      const problems = promotionProblems(next as Parameters<typeof promotionProblems>[0])
      if (Object.keys(problems).length) throw badRequest(problems)
      const used = (await usage(tx, [before])).get(before.id)?.used ?? 0
      if (next.usageLimit !== null && next.usageLimit < used) throw badRequest({ usageLimit: `It's been used ${used} ${used === 1 ? "time" : "times"} already, so the limit can't go below that.` })
      // Ids that don't belong to the chosen kind are dropped; the shop's own ids are checked only when they change.
      const kept = { collectionIds: next.scope === "collection" ? next.collectionIds : [], productIds: next.scope === "products" ? next.productIds : [] }
      const scopeChanged = !same(kept.collectionIds, before.collectionIds) || !same(kept.productIds, before.productIds)
      Object.assign(next, scopeChanged ? await scopeValues(tx, actor.brandId, next) : kept)
      const changed = (Object.keys(fieldsOf(next)) as (keyof ReturnType<typeof fieldsOf>)[]).filter((k) => !same(next[k], before[k]))
      if (!changed.length) return dtoOf(tx, before)
      if (used > 0) {
        const locked = FIXED_ONCE_USED.filter((k) => (changed as string[]).includes(k))
        if (locked.length) {
          const message = "This code has been used, so its code, discount and products can't change. Delete it and make a new one."
          throw new HttpError(409, "conflict", message, Object.fromEntries(locked.map((k) => [k, message])))
        }
      }
      const [row] = await tx.update(promoCodes).set({ ...fieldsOf(next), updatedAt: new Date() }).where(eq(promoCodes.id, id)).returning()
      const action = changed.length === 1 && changed[0] === "paused" ? (row.paused ? "promotion.paused" : "promotion.resumed") : "promotion.updated"
      await audit(tx, actor, action, row, ipHash, { changed, from: Object.fromEntries(changed.map((k) => [k, before[k]])), to: Object.fromEntries(changed.map((k) => [k, row[k]])) })
      return dtoOf(tx, row)
    })
  } catch (e) {
    if (isUniqueViolation(e)) throw codeTaken()
    throw e
  }
}

const fieldsOf = (r: Row) => ({
  code: r.code,
  note: r.note,
  discountType: r.discountType,
  value: r.value,
  scope: r.scope,
  collectionIds: r.collectionIds,
  productIds: r.productIds,
  startsOn: r.startsOn,
  endsOn: r.endsOn,
  usageLimit: r.usageLimit,
  oncePerCustomer: r.oncePerCustomer,
  paused: r.paused,
})

/** Deleting stops new uses at once; past orders, and a payment already under way, keep the discount they were given. */
export async function deletePromotion(actor: BrandActor, id: string, ipHash: string | null): Promise<{ ok: true }> {
  assertMayEdit(actor)
  return withTx(async (tx) => {
    const row = await lockOwn(tx, actor.brandId, id)
    const now = new Date()
    await tx.update(promoCodes).set({ deletedAt: now, updatedAt: now }).where(eq(promoCodes.id, id))
    await audit(tx, actor, "promotion.deleted", row, ipHash)
    return { ok: true as const }
  })
}
