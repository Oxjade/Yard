import "server-only"
import { and, asc, desc, eq, gt, ilike, inArray, lt, notExists, or, sql, type SQL, type SQLWrapper } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import type { z } from "zod"
import { db, type Executor } from "../db"
import { brands, orderGroups, orderRefs } from "../db/schema"
import type { OrderRefItem } from "../db/schema/orders"
import { orderEvents, orderLines, orderRefunds, orderReturnLines, orderReturns, orderStates } from "../db/schema/orders-v3"
import { catalogImages, catalogVariants } from "../db/schema/catalog"
import { users } from "../db/schema/people"
import { notFound } from "../http/errors"
import { deliveryFor } from "../shipping/orders"
import { mediaSrc } from "../media/dto"
import { brandLogoSrc, publicLogoIdSql } from "../media/brand-logo"
import { variantLabelOf } from "../catalog/dto"
import type { brandOrdersQuery, DisputeDto, OrderDetailDto, OrderLineDto, OrdersPageDto, OrderStatesDto, OrderSummaryDto, RefundDto, ReturnDto } from "./contracts"
import { returnReasonLabels } from "./contracts"
import { committedRefunds, deriveFulfilment, isOrderRefId, shipmentEventsFor, type OrderRefRow, type ShipmentEventLite, type OrderStateRow } from "./core"
import { disputesForOrder, evidenceByBrand, type DisputeRow } from "./disputes"

type Viewer = "shopper" | "brand" | "admin"
const CAPTURED = new Set(["paid", "partially_refunded"])
const CANCELLABLE_MERCHANT = new Set(["pending_payment", "paid", "processing"])

type Row = { order: OrderRefRow; state: OrderStateRow | null; brand: { id: string; name: string; handle: string } | null; brandLogo: string | null; customerName: string | null; groupReference: string | null }

/** Payment state for an order with or without a v3 state row. */
const paymentOf = (o: OrderRefRow, s: OrderStateRow | null) => s?.paymentStatus ?? (o.status === "refunded" ? "refunded" : o.paid ? "paid" : "pending")

/** Fulfilment as the order DTOs show it, with or without a v3 state row (also the iOS Live Activity's input, push/live-activity.ts). */
export function fulfilmentOf(order: OrderRefRow, s: OrderStateRow | null, events: ShipmentEventLite[]) {
  return deriveFulfilment({ fulfilmentStatus: s?.fulfilmentStatus ?? (order.status === "cancelled" ? "cancelled" : "unfulfilled"), deliveredAt: s?.deliveredAt ?? null, cancelledAt: s?.cancelledAt ?? (order.status === "cancelled" ? order.createdAt : null) }, order, events)
}

function statesOf(r: Row, events: ShipmentEventLite[]): OrderStatesDto & { deliveredAt: Date | null; returnWindowEndsAt: Date | null; shipped: boolean } {
  const s = r.state
  const f = fulfilmentOf(r.order, s, events)
  return {
    merchant: r.order.status,
    payment: paymentOf(r.order, s),
    fulfilment: f.fulfilment,
    return: s?.returnStatus ?? (r.order.status === "refund_requested" ? "requested" : "none"),
    dispute: s?.disputeStatus ?? "none",
    deliveredAt: f.deliveredAt ?? s?.deliveredAt ?? null,
    returnWindowEndsAt: f.returnWindowEndsAt ?? s?.returnWindowEndsAt ?? null,
    shipped: f.shipped,
  }
}

function summaryOf(r: Row, states: OrderStatesDto): OrderSummaryDto {
  const items = (r.order.items ?? []) as OrderRefItem[]
  return {
    id: r.order.id,
    reference: r.order.reference,
    groupReference: r.groupReference ?? r.order.reference.replace(/-\d+$/, ""),
    checkoutId: r.state?.checkoutId ?? null,
    // logoSrc: the brand's public logo (media/brand-logo.ts), or null for its initials.
    brand: r.brand ? { ...r.brand, logoSrc: brandLogoSrc(r.brandLogo) } : { id: r.order.brandId, name: "The brand", handle: "", logoSrc: null },
    customerName: r.customerName ?? "Customer",
    shipToPreview: { city: r.order.shipToCity, country: r.order.shipToCountry },
    placedAt: r.order.placedAt.toISOString(),
    currency: r.order.currency,
    subtotalMinor: r.order.subtotalMinor,
    discountMinor: r.order.discountMinor,
    promoCode: r.order.promoCode,
    shippingMinor: r.order.shippingMinor,
    vatMinor: r.order.vatMinor,
    vatRateBps: r.order.vatRateBps,
    serviceFeeMinor: r.order.serviceFeeMinor,
    totalMinor: r.order.totalMinor,
    refundedMinor: r.state?.refundedMinor ?? 0,
    itemCount: items.reduce((s, i) => s + (i.qty || 0), 0),
    previewItems: items.slice(0, 3).map((i) => ({ productId: i.productId, variantId: i.variantId, name: i.name, qty: i.qty, unitMinor: i.unitMinor })),
    states: { merchant: states.merchant, payment: states.payment, fulfilment: states.fulfilment, return: states.return, dispute: states.dispute },
    service: r.order.service,
  }
}

async function selectRows(tx: Executor, where: SQL | undefined, limit: number) {
  const rows = await tx
    .select({ order: orderRefs, state: orderStates, brand: { id: brands.id, name: brands.name, handle: brands.handle }, brandLogo: publicLogoIdSql(brands.logoMediaId), customerName: users.name, groupReference: orderGroups.reference })
    .from(orderRefs)
    .leftJoin(orderStates, eq(orderStates.orderRefId, orderRefs.id))
    .leftJoin(brands, eq(brands.id, orderRefs.brandId))
    .leftJoin(users, eq(users.id, orderRefs.customerId))
    .leftJoin(orderGroups, eq(orderGroups.id, orderRefs.groupId))
    .where(where)
    .orderBy(desc(orderRefs.placedAt), desc(orderRefs.id))
    .limit(limit)
  return rows as Row[]
}

function beforeOrderCursor(cursor: string): SQL {
  const separator = cursor.indexOf("|")
  const placedAt = new Date(separator === -1 ? cursor : cursor.slice(0, separator))
  if (separator === -1) return lt(orderRefs.placedAt, placedAt)
  const id = cursor.slice(separator + 1)
  return or(
    lt(orderRefs.placedAt, placedAt),
    and(eq(orderRefs.placedAt, placedAt), lt(orderRefs.id, id)),
  )!
}

async function page(tx: Executor, where: SQL | undefined, limit: number): Promise<OrdersPageDto<OrderSummaryDto>> {
  const rows = await selectRows(tx, where, limit + 1)
  const more = rows.length > limit
  const slice = rows.slice(0, limit)
  const events = await shipmentEventsFor(tx, slice.map((r) => r.order.id))
  const items = slice.map((r) => summaryOf(r, statesOf(r, events.get(r.order.id) ?? [])))
  const last = slice[slice.length - 1]?.order
  return { items, nextCursor: more && last ? `${last.placedAt.toISOString()}|${last.id}` : null }
}

/**
 * The shopper's own orders, newest first, from any device (server-side, by account). The first
 * page (no `before`) also carries `counts` over all of them: checkouts (grouped the way the
 * client groups summaries: checkout id, else the group's reference) and orders shipped now.
 */
export async function shopperOrders(customerId: string, q: { before?: string; limit: number }) {
  const d = await db()
  const conds = [eq(orderRefs.customerId, customerId)]
  if (q.before) return page(d, and(...conds, beforeOrderCursor(q.before)), q.limit)
  const [result, [counts]] = await Promise.all([
    page(d, and(...conds), q.limit),
    d
      .select({
        checkouts: sql<number>`count(distinct coalesce(${orderStates.checkoutId}, ${orderGroups.reference}, regexp_replace(${orderRefs.reference}, '-[0-9]+$', '')))`.mapWith(Number),
        shipped: sql<number>`count(*) filter (where ${orderRefs.status} = 'shipped')`.mapWith(Number),
      })
      .from(orderRefs)
      .leftJoin(orderStates, eq(orderStates.orderRefId, orderRefs.id))
      .leftJoin(orderGroups, eq(orderGroups.id, orderRefs.groupId))
      .where(and(...conds)),
  ])
  return { ...result, counts: { checkouts: counts?.checkouts ?? 0, shipped: counts?.shipped ?? 0 } }
}

/** Platform order queue, newest first. The admin receives order summaries only; detail is fetched on demand. */
export async function adminOrders(q: { before?: string; limit: number }) {
  return page(await db(), q.before ? beforeOrderCursor(q.before) : undefined, q.limit)
}

/** Full microsecond precision as an ISO string: a JS Date keeps only milliseconds, so a cursor built from one would repeat the boundary row. */
const isoMicros = (at: SQLWrapper) => sql<string>`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
/** Plain byte order for ids, the same as JS `<`, so the SQL page and the merge below agree on ties. */
const byteOrder = (id: SQLWrapper) => sql`${id} collate "C"`
const laterRefunds = alias(orderRefunds, "later_refunds")

/**
 * Oldest unresolved return requests and refunds needing attention, merged into one server-paged
 * queue. A failed refund drops out once a later refund on the same order is under way or went
 * through (an admin re-issue or a cancellation retry), so handled failures don't sit at the top.
 */
export async function adminOrderExceptions(q: { cursor?: string; limit: number }) {
  const d = await db()
  const cursor = q.cursor ? (() => {
    const [at, kind, id] = q.cursor!.split("|")
    return { at, kind: kind as "refund" | "return", id }
  })() : null
  const after = (at: SQLWrapper, kind: "refund" | "return", id: SQLWrapper) => {
    if (!cursor) return undefined
    const atTs = sql`${cursor.at}::timestamptz`
    const later = sql`${at} > ${atTs}`
    const same = sql`${at} = ${atTs}`
    if (kind > cursor.kind) return or(later, same)
    if (kind < cursor.kind) return later
    return or(later, and(same, sql`${byteOrder(id)} > ${cursor.id}`))
  }
  const pageSize = q.limit + 1
  const [returns, refunds] = await Promise.all([
    d.select({
      id: orderReturns.id,
      createdAt: isoMicros(orderReturns.requestedAt),
      status: orderReturns.status,
      reason: orderReturns.reason,
      note: orderReturns.note,
      orderId: orderRefs.id,
      orderReference: orderRefs.reference,
      brandId: brands.id,
      brandName: brands.name,
      currency: orderRefs.currency,
    }).from(orderReturns)
      .innerJoin(orderRefs, eq(orderRefs.id, orderReturns.orderRefId))
      .innerJoin(brands, eq(brands.id, orderReturns.brandId))
      .where(and(eq(orderReturns.status, "requested"), after(orderReturns.requestedAt, "return", orderReturns.id)))
      .orderBy(asc(orderReturns.requestedAt), asc(byteOrder(orderReturns.id)))
      .limit(pageSize),
    d.select({
      id: orderRefunds.id,
      createdAt: isoMicros(orderRefunds.createdAt),
      status: orderRefunds.status,
      reason: orderRefunds.reason,
      failureReason: orderRefunds.failureReason,
      amountMinor: orderRefunds.amountMinor,
      currency: orderRefunds.currency,
      orderId: orderRefs.id,
      orderReference: orderRefs.reference,
      brandId: brands.id,
      brandName: brands.name,
    }).from(orderRefunds)
      .innerJoin(orderRefs, eq(orderRefs.id, orderRefunds.orderRefId))
      .innerJoin(brands, eq(brands.id, orderRefunds.brandId))
      .where(and(
        or(
          eq(orderRefunds.status, "pending"),
          and(
            eq(orderRefunds.status, "failed"),
            notExists(
              d.select({ id: laterRefunds.id }).from(laterRefunds).where(and(
                eq(laterRefunds.orderRefId, orderRefunds.orderRefId),
                eq(laterRefunds.brandId, orderRefunds.brandId),
                inArray(laterRefunds.status, ["pending", "succeeded"]),
                gt(laterRefunds.createdAt, orderRefunds.createdAt),
              )),
            ),
          ),
        ),
        after(orderRefunds.createdAt, "refund", orderRefunds.id),
      ))
      .orderBy(asc(orderRefunds.createdAt), asc(byteOrder(orderRefunds.id)))
      .limit(pageSize),
  ])
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const items = [
    ...returns.map((item) => ({ ...item, kind: "return" as const, amountMinor: null, failureReason: null })),
    ...refunds.map((item) => ({ ...item, kind: "refund" as const, note: null })),
  ].sort((a, b) => cmp(a.createdAt, b.createdAt) || cmp(a.kind, b.kind) || cmp(a.id, b.id))
  const hasMore = items.length > q.limit
  const pageItems = items.slice(0, q.limit)
  const last = pageItems[pageItems.length - 1]
  return { items: pageItems, nextCursor: hasMore && last ? `${last.createdAt}|${last.kind}|${last.id}` : null }
}

/** SQL view of fulfilment for filters (stored state lags shipping's events until the next write or job). */
const fulfilmentSql = sql<string>`case
  when ${orderStates.fulfilmentStatus} = 'cancelled' or ${orderRefs.status} = 'cancelled' then 'cancelled'
  when ${orderStates.fulfilmentStatus} = 'returned_to_sender' then 'returned_to_sender'
  when ${orderRefs.status} = 'delivered' or ${orderStates.deliveredAt} is not null then 'delivered'
  when ${orderRefs.status} = 'shipped' then 'shipped'
  when ${orderRefs.status} = 'processing' then 'processing'
  else coalesce(${orderStates.fulfilmentStatus}, 'unfulfilled') end`
const paymentSql = sql<string>`coalesce(${orderStates.paymentStatus}, case when ${orderRefs.status} = 'refunded' then 'refunded' when ${orderRefs.paid} then 'paid' else 'pending' end)`

export async function brandOrders(brandId: string, q: z.output<typeof brandOrdersQuery>) {
  const d = await db()
  const conds: SQL[] = [eq(orderRefs.brandId, brandId)]
  if (q.before) conds.push(beforeOrderCursor(q.before))
  if (q.payment) conds.push(sql`${paymentSql} = ${q.payment}`)
  if (q.fulfilment) conds.push(sql`${fulfilmentSql} = ${q.fulfilment}`)
  if (q.returns === "open") conds.push(or(inArray(orderStates.returnStatus, ["requested", "approved"]), eq(orderRefs.status, "refund_requested"))!)
  else if (q.returns === "any") conds.push(sql`${orderStates.returnStatus} is not null and ${orderStates.returnStatus} <> 'none'`)
  if (q.q) conds.push(ilike(orderRefs.reference, `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`))
  return page(d, and(...conds), q.limit)
}

/* ---------- Detail ---------- */

function toReturnDto(r: typeof orderReturns.$inferSelect, lines: { orderLineId: string; variantId: string; title: string; qty: number }[]): ReturnDto {
  return {
    id: r.id,
    status: r.status,
    reason: r.reason,
    reasonLabel: returnReasonLabels[r.reason as keyof typeof returnReasonLabels] ?? r.reason,
    note: r.note,
    lines,
    requestedAt: r.requestedAt.toISOString(),
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decidedBy: (r.decidedByKind as "brand" | "platform" | null) ?? null,
    decisionReason: r.decisionReason,
    receivedAt: r.receivedAt?.toISOString() ?? null,
    refundId: r.refundId,
  }
}

const toRefundDto = (r: typeof orderRefunds.$inferSelect): RefundDto => ({ id: r.id, kind: r.kind, status: r.status, amountMinor: r.amountMinor, currency: r.currency, reason: r.reason, createdAt: r.createdAt.toISOString(), settledAt: r.settledAt?.toISOString() ?? null, returnId: r.returnId })

type DisputeView = DisputeDto & { adminNote?: string | null; provider?: string; providerDisputeId?: string; orderRefIds?: string[]; brandIds?: string[]; evidenceByBrand?: { brandId: string; evidence: string; at: string }[] }

/**
 * A dispute as a brand or Yard sees it. One provider dispute can cover several brands' orders
 * (one transaction): a brand sees only its OWN evidence, and an amount no larger than its own
 * order (never the whole transaction, which would reveal the other brands' totals). `brand.brandId`
 * is required for brand viewers; without it no evidence is shown.
 */
export function toDisputeDto(d: DisputeRow, viewer: Viewer, brand?: { brandId: string; orderTotalMinor?: number }): DisputeView {
  const { byBrand, unattributed } = evidenceByBrand(d)
  const shared = d.brandIds.length > 1
  let brandEvidence: string | null = null
  let brandEvidenceAt: string | null = null
  let amountMinor = d.amountMinor
  if (viewer === "admin") {
    const entries = Object.entries(byBrand)
    if (!shared) {
      brandEvidence = entries[0]?.[1].text ?? unattributed
      brandEvidenceAt = d.brandEvidenceAt?.toISOString() ?? null
    } else {
      const parts = entries.map(([b, v]) => `[${b}] ${v.text}`)
      if (unattributed) parts.push(`[unattributed] ${unattributed}`)
      brandEvidence = parts.length ? parts.join("\n\n") : null
      brandEvidenceAt = d.brandEvidenceAt?.toISOString() ?? null
    }
  } else if (brand) {
    const own = byBrand[brand.brandId]
    brandEvidence = own?.text ?? null
    brandEvidenceAt = own ? (shared ? own.at : (d.brandEvidenceAt?.toISOString() ?? own.at)) : null
    if (shared) amountMinor = brand.orderTotalMinor !== undefined ? Math.min(d.amountMinor, brand.orderTotalMinor) : 0
  } else if (shared) {
    amountMinor = 0
  }
  return {
    id: d.id,
    status: d.status,
    category: d.category,
    amountMinor,
    currency: d.currency,
    evidenceDueAt: d.evidenceDueAt?.toISOString() ?? null,
    brandEvidence,
    brandEvidenceAt,
    responseSubmittedAt: d.responseSubmittedAt?.toISOString() ?? null,
    openedAt: d.openedAt.toISOString(),
    resolvedAt: d.resolvedAt?.toISOString() ?? null,
    ...(viewer === "admin"
      ? {
          adminNote: d.adminNote,
          provider: d.provider,
          providerDisputeId: d.providerDisputeId,
          orderRefIds: d.orderRefIds,
          brandIds: d.brandIds,
          evidenceByBrand: Object.entries(byBrand).map(([brandId, v]) => ({ brandId, evidence: v.text, at: v.at })),
        }
      : {}),
  }
}

/**
 * One order as its shopper, its brand, or Yard sees it. Scoping is in the query (another
 * shopper's or brand's order is 404). Reads never write: a legacy order without a state row is
 * shown from its order_ref.
 */
export async function orderDetail(viewer: Viewer, orderRefId: string, scope: { customerId?: string; brandId?: string }): Promise<OrderDetailDto> {
  if (!isOrderRefId(orderRefId)) throw notFound()
  const d = await db()
  const conds = [eq(orderRefs.id, orderRefId)]
  if (scope.customerId) conds.push(eq(orderRefs.customerId, scope.customerId))
  if (scope.brandId) conds.push(eq(orderRefs.brandId, scope.brandId))
  const [r] = await selectRows(d, and(...conds), 1)
  if (!r) throw notFound()
  const events = (await shipmentEventsFor(d, [r.order.id])).get(r.order.id) ?? []
  const st = statesOf(r, events)

  const lineRows = await d.select().from(orderLines).where(eq(orderLines.orderRefId, r.order.id)).orderBy(asc(orderLines.position))
  type RawOrderLine = Omit<OrderLineDto, "variantLabel" | "image">
  const rawLines: RawOrderLine[] = lineRows.length
    ? lineRows.map((l) => ({ id: l.id, variantId: l.variantId, productId: l.productId, title: l.title, qty: l.qty, unitMinor: l.unitMinor, discountMinor: l.discountMinor, returnedQty: l.returnedQty, restockedQty: l.restockedQty }))
    : ((r.order.items ?? []) as OrderRefItem[]).map((i, n) => ({ id: `item-${n}`, variantId: i.variantId, productId: i.productId, title: i.name, qty: i.qty, unitMinor: i.unitMinor, discountMinor: i.discountMinor ?? 0, returnedQty: 0, restockedQty: 0 }))
  const productIds = [...new Set(rawLines.map((line) => line.productId))]
  const variantIds = [...new Set(rawLines.map((line) => line.variantId))]
  const [images, variants] = await Promise.all([
    productIds.length ? d.select().from(catalogImages).where(inArray(catalogImages.productId, productIds)).orderBy(asc(catalogImages.position)) : Promise.resolve([]),
    variantIds.length ? d.select().from(catalogVariants).where(inArray(catalogVariants.id, variantIds)) : Promise.resolve([]),
  ])
  const imageByProduct = new Map<string, (typeof images)[number]>()
  for (const image of images) if (!imageByProduct.has(image.productId)) imageByProduct.set(image.productId, image)
  const variantById = new Map(variants.map((variant) => [variant.id, variant]))
  const lines: OrderLineDto[] = rawLines.map((line) => {
    const image = imageByProduct.get(line.productId)
    return {
      ...line,
      variantLabel: variantLabelOf(variantById.get(line.variantId)?.options),
      image: {
        src: image?.mediaId ? mediaSrc(image.mediaId) : image?.path ?? "/media/missing.svg",
        alt: image?.alt || line.title,
        width: image?.width ?? 1200,
        height: image?.height ?? 1500,
      },
    }
  })

  const returnRows = await d.select().from(orderReturns).where(eq(orderReturns.orderRefId, r.order.id)).orderBy(desc(orderReturns.requestedAt))
  const rLines = returnRows.length
    ? await d
        .select({ returnId: orderReturnLines.returnId, orderLineId: orderReturnLines.orderLineId, qty: orderReturnLines.qty, variantId: orderLines.variantId, title: orderLines.title })
        .from(orderReturnLines)
        .innerJoin(orderLines, eq(orderLines.id, orderReturnLines.orderLineId))
        .where(inArray(orderReturnLines.returnId, returnRows.map((x) => x.id)))
    : []
  const refundRows = await d.select().from(orderRefunds).where(eq(orderRefunds.orderRefId, r.order.id)).orderBy(desc(orderRefunds.createdAt))
  const disputeRows = viewer === "shopper" ? [] : await disputesForOrder(d, r.order.id)
  const timeline = await d.select().from(orderEvents).where(eq(orderEvents.orderRefId, r.order.id)).orderBy(asc(orderEvents.at))
  const committed = r.state ? await committedRefunds(d, r.order.id) : 0
  const total = r.state?.totalMinor ?? r.order.totalMinor
  // Nothing can be refunded while a chargeback is open (the provider may take the money back too).
  const refundable = CAPTURED.has(st.payment) && r.state?.paymentId && st.dispute !== "open" ? Math.max(0, total - committed) : 0

  const openReturn = returnRows.some((x) => x.status === "requested" || x.status === "approved")
  const unitsLeft = lines.some((l) => l.qty - l.returnedQty > 0)
  const now = Date.now()
  const actions = {
    canCancel: st.fulfilment !== "cancelled" && !st.shipped && CANCELLABLE_MERCHANT.has(r.order.status) && !openReturn && st.dispute !== "open",
    canRequestReturn: viewer === "shopper" && CAPTURED.has(st.payment) && st.fulfilment === "delivered" && !!st.returnWindowEndsAt && st.returnWindowEndsAt.getTime() >= now && !openReturn && st.dispute !== "open" && unitsLeft,
    returnWindowEndsAt: st.returnWindowEndsAt?.toISOString() ?? null,
  }

  const delivery = await deliveryFor(r.order, viewer === "shopper" ? "shopper" : "brand").catch(() => null)
  return {
    ...summaryOf(r, st),
    lines,
    shipTo: (r.state?.shipTo as Record<string, unknown> | null) ?? { country: r.order.shipToCountry, city: r.order.shipToCity },
    paidAt: r.state?.paidAt?.toISOString() ?? null,
    cancelledAt: r.state?.cancelledAt?.toISOString() ?? null,
    cancelReason: r.state?.cancelReason ?? null,
    deliveredAt: st.deliveredAt?.toISOString() ?? null,
    completedAt: r.state?.completedAt?.toISOString() ?? null,
    refundableMinor: refundable,
    returns: returnRows.map((x) => toReturnDto(x, rLines.filter((l) => l.returnId === x.id).map((l) => ({ orderLineId: l.orderLineId, variantId: l.variantId, title: l.title, qty: l.qty })))),
    refunds: refundRows.map(toRefundDto),
    disputes: disputeRows.map((x) => toDisputeDto(x, viewer, viewer === "brand" ? { brandId: r.order.brandId, orderTotalMinor: total } : undefined)),
    timeline: timeline.map((e) => ({ id: e.id, kind: e.kind, actorKind: e.actorKind, at: e.at.toISOString(), data: e.data })),
    actions,
    delivery,
  }
}

/** The shopper's orders from one checkout (the receipt page after payment). */
export async function checkoutOrders(customerId: string, checkoutId: string) {
  const d = await db()
  const states = await d.select({ id: orderStates.orderRefId }).from(orderStates).where(and(eq(orderStates.checkoutId, checkoutId), eq(orderStates.customerId, customerId)))
  if (!states.length) throw notFound()
  return page(d, inArray(orderRefs.id, states.map((s) => s.id)), 50)
}
