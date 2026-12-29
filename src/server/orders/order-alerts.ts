import "server-only"
import { and, asc, eq, gt, inArray, ne, notExists, sql } from "drizzle-orm"
import { ADMIN_FINANCE_ROLES } from "@/lib/permissions"
import { formatDay } from "@/lib/shipping/format"
import { db, inSavepoint, withTx, type Executor, type Tx } from "../db"
import { appMeta, notifications, orderRefs } from "../db/schema"
import { emailOutbox, studioPushPreferences } from "../db/schema/engagement"
import { orderEvents, orderStates, type OrderShipTo } from "../db/schema/orders-v3"
import { payments } from "../db/schema/payments"
import { enqueueEmail } from "../email"
import { log } from "../log"
import { notify, notifyAdminRoles, type Recipient } from "../notify"
import { isCourierOrder, pickupOf, shipByOf } from "../shipping/courier-book-remind"
import { brandEmailKey, brandMembersWith } from "./brand-email"
import { brandName, customerEmail, emailCustomer, orderPath, orderUrl, type OrderRefRow } from "./core"
import { receiptItemsJson } from "./receipt-email"
import { money } from "./refunds"

/**
 * Who hears about a paid order (docs/APP.md › Push notifications › Orders): the buyer (confirmation
 * email and notification, one per checkout) and each brand in it (the "New order" email to its
 * members who fulfil orders, and one Studio notification). Also what a buyer hears when the money
 * came in too late or has to be looked at.
 *
 * Two rules. A message never stops the payment from being recorded, nor another message: each is
 * written in its own savepoint (`part`). And none is lost: whatever couldn't be written is written
 * by the safety job (`messages`, every 5 minutes) for 48 hours after the payment.
 */

const HOUR = 3_600_000
/** How far back the safety job looks. */
const LOOK_BACK_MS = 48 * HOUR
/** app_meta: when paid orders began to be checked (written by migration 0058). Older orders are left alone. */
const SINCE_KEY = "order_alerts_since"

const confirmationKey = (checkoutId: string) => `order-confirmation:${checkoutId}`
const newOrderKey = (orderId: string) => `new-order:${orderId}`
const newOrderEmailKey = (orderId: string) => `brand_new_order:${orderId}`
const lateKey = (paymentId: string) => `payment-late:${paymentId}`
const reviewKey = (paymentId: string) => `payment-review:${paymentId}`

const groupReference = (o: Pick<OrderRefRow, "reference">) => o.reference.replace(/-\d+$/, "")
const sum = (orders: OrderRefRow[]) => orders.reduce((s, o) => s + o.totalMinor, 0)
const buyerPath = (orders: OrderRefRow[]) => (orders.length === 1 ? orderPath(orders[0].id) : orderPath())

/** Writes one message beside a payment: on failure only that message is undone (null), and the log says which. */
export async function part<T>(what: string, fn: (tx: Tx) => Promise<T>): Promise<T | null> {
  try {
    return await inSavepoint(fn)
  } catch (e) {
    log.error(`[yard] ${what} couldn't be written (the payment stands)`, e)
    return null
  }
}

/** A notification that is already there isn't sent again (notify() would mark it unread and push it once more). */
async function notifyOnce(tx: Tx, to: Recipient, n: Parameters<typeof notify>[1]): Promise<boolean> {
  const [had] = await tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.recipientKind, to.kind), eq(notifications.recipientId, to.id), eq(notifications.eventKey, n.key)))
    .limit(1)
  if (!had) await notify(to, n)
  return !had
}

/** The same for the finance admins: one of them having it means it was sent. */
async function tellFinanceOnce(tx: Tx, n: Parameters<typeof notify>[1]): Promise<boolean> {
  const [had] = await tx.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.recipientKind, "admin"), eq(notifications.eventKey, n.key))).limit(1)
  return had ? false : (await notifyAdminRoles(ADMIN_FINANCE_ROLES, n)).length > 0
}

/** The buyer's email under this key, unless it is there. */
async function emailOnce(tx: Tx, customerId: string, template: string, vars: Record<string, string | number>, key: string): Promise<boolean> {
  const there = async () => (await tx.select({ id: emailOutbox.id }).from(emailOutbox).where(eq(emailOutbox.dedupeKey, key)).limit(1)).length > 0
  if (await there()) return false
  await emailCustomer(tx, customerId, template, vars, key)
  return there() // an account without an address gets none
}

/** How many of these were written now. */
const count = (done: (boolean | null)[]) => done.filter(Boolean).length

/* ---------- A paid order ---------- */

/** The buyer's confirmation email: one per checkout. An account without an address leaves a row that says so. */
async function emailConfirmation(tx: Tx, checkoutId: string, orders: OrderRefRow[], shipTo: OrderShipTo | null): Promise<boolean> {
  const who = await customerEmail(tx, orders[0].customerId)
  if (!who || who.email.endsWith("@deleted.invalid")) return false
  const total = sum(orders)
  const { currency } = orders[0]
  const brands: string[] = []
  for (const o of orders) brands.push(await brandName(tx, o.brandId))
  await enqueueEmail(tx, {
    template: "order_confirmation",
    to: who.email,
    vars: {
      name: who.name,
      url: orders.length === 1 ? orderUrl(orders[0].id) : orderUrl(),
      reference: groupReference(orders[0]),
      orders: orders.length,
      brands: brands.join(", "),
      total: money(total, currency),
      totalMinor: total,
      currency,
      items: await receiptItemsJson(tx, orders, shipTo),
    },
    dedupeKey: confirmationKey(checkoutId),
  })
  return true
}

/** The buyer's notification, and so a push to their phones: one per checkout, like the email. */
async function notifyConfirmation(tx: Tx, checkoutId: string, orders: OrderRefRow[]) {
  return notifyOnce(
    tx,
    { kind: "shopper", id: orders[0].customerId },
    {
      key: confirmationKey(checkoutId),
      template: "order.confirmed",
      vars: { total: money(sum(orders), orders[0].currency), brand: await brandName(tx, orders[0].brandId), brands: new Set(orders.map((o) => o.brandId)).size },
      href: buyerPath(orders),
    },
  )
}

/** What the brand is told about the buyer: a first name and a city. The rest is in Studio, for the people who pack. */
async function buyerOf(tx: Tx, o: OrderRefRow, shipTo: OrderShipTo | null) {
  const name = (shipTo?.name || (await customerEmail(tx, o.customerId))?.name || "").trim().split(/\s+/)[0] ?? ""
  return { customer: name.includes("@") ? "" : name.slice(0, 40), city: (o.shipToCity ?? shipTo?.city ?? "").trim().slice(0, 60) }
}

const DELIVERY: Record<string, string> = { standard: "Standard delivery", express: "Express delivery", pickup: "Pickup" }

/**
 * The members of an order's brand who get "New order" emails: their role fulfils orders and they
 * keep "New orders by email" on. `paidAt` (the safety job): only as it was when the order was paid,
 * so someone who joins or switches it on later isn't sent the last two days' orders.
 */
async function newOrderReaders(ex: Executor, brandId: string, paidAt?: Date) {
  const members = await brandMembersWith(ex, brandId, "orders.fulfil")
  if (!members.length) return []
  const prefs = await ex.select({ userId: studioPushPreferences.userId, on: studioPushPreferences.ordersEmail, at: studioPushPreferences.updatedAt }).from(studioPushPreferences).where(and(eq(studioPushPreferences.brandId, brandId), inArray(studioPushPreferences.userId, members.map((m) => m.userId))))
  return members.filter((m) => {
    const p = prefs.find((x) => x.userId === m.userId)
    if (p && !p.on) return false
    return !paidAt || (m.joinedAt <= paidAt && (!p || p.at <= paidAt))
  })
}

/** The brand's "New order" email. For a courier order it also says to book the rider, and what to sort out first. */
async function emailNewOrder(tx: Tx, o: OrderRefRow, shipTo: OrderShipTo | null, paidAt?: Date): Promise<boolean> {
  const readers = await newOrderReaders(tx, o.brandId, paidAt)
  if (!readers.length) return false
  const shipBy = await shipByOf(tx, o.id)
  const courier = isCourierOrder(o)
  const vars = {
    reference: o.reference,
    total: money(o.totalMinor, o.currency),
    url: `/studio/orders/${o.id}`,
    ...(await buyerOf(tx, o, shipTo)),
    delivery: DELIVERY[o.service] ?? "",
    ...(shipBy ? { shipBy: formatDay(shipBy) } : {}),
    ...(courier ? { courier: 1, pickup: await pickupOf(tx, o.brandId) } : {}),
    ...(o.discountMinor > 0 && o.promoCode ? { discount: money(o.discountMinor, o.currency), promoCode: o.promoCode } : {}),
    items: await receiptItemsJson(tx, [o], null),
  }
  for (const m of readers) await enqueueEmail(tx, { template: "brand_new_order", to: m.email, vars: { brand: m.brandName, ...vars }, dedupeKey: brandEmailKey(newOrderEmailKey(o.id), m.email) })
  return true
}

/** The brand's Studio notification. Its push is the Studio app's own (orders/checkout.ts): this one never pushes. */
async function notifyNewOrder(tx: Tx, o: OrderRefRow, shipTo: OrderShipTo | null) {
  const shipBy = await shipByOf(tx, o.id)
  return notifyOnce(
    tx,
    { kind: "brand", id: o.brandId },
    {
      key: newOrderKey(o.id),
      template: "order.new",
      vars: { reference: o.reference, total: money(o.totalMinor, o.currency), ...(await buyerOf(tx, o, shipTo)), shipBy: shipBy ? formatDay(shipBy) : undefined, courier: isCourierOrder(o) ? 1 : 0 },
      href: `/studio/orders/${o.id}`,
    },
  )
}

/** Everything the buyer and the brands hear about the orders a checkout just paid for. Never throws. */
export async function tellOrdersPaid(input: { checkoutId: string; orders: OrderRefRow[]; shipTo: OrderShipTo | null }): Promise<void> {
  const { checkoutId, orders, shipTo } = input
  if (!orders.length) return
  for (const o of orders) {
    await part(`the new-order notification for ${o.id}`, (tx) => notifyNewOrder(tx, o, shipTo))
    await part(`the new-order email for ${o.id}`, (tx) => emailNewOrder(tx, o, shipTo))
  }
  await part(`the confirmation notification of ${checkoutId}`, (tx) => notifyConfirmation(tx, checkoutId, orders))
  await part(`the confirmation email of ${checkoutId}`, (tx) => emailConfirmation(tx, checkoutId, orders, shipTo))
}

/* ---------- A payment that doesn't confirm the order ---------- */

/**
 * The money came in for orders that had already closed (ORDERS refunds them by itself, and the
 * `refund` email follows when it is sent), or (`returned`: what the provider had taken) it went back
 * on its own. The buyer hears it now, once per payment. Never throws; returns how many were written.
 */
export async function tellPaymentLate(input: { paymentId: string; orders: OrderRefRow[]; returned?: { amountMinor: number; currency: string } }): Promise<number> {
  const { paymentId, orders } = input
  if (!orders.length) return 0
  const amount = input.returned?.amountMinor ? money(input.returned.amountMinor, input.returned.currency) : money(sum(orders), orders[0].currency)
  const reference = orders.length === 1 ? orders[0].reference : groupReference(orders[0])
  const returned = input.returned ? 1 : 0
  const bell = await part(`the late-payment notification for ${paymentId}`, (tx) => notifyOnce(tx, { kind: "shopper", id: orders[0].customerId }, { key: lateKey(paymentId), template: "order.payment_late", vars: { amount, reference, returned }, href: buyerPath(orders) }))
  const mail = await part(`the late-payment email for ${paymentId}`, (tx) => emailOnce(tx, orders[0].customerId, "payment_late", { amount, reference, returned, url: orders.length === 1 ? orderUrl(orders[0].id) : orderUrl() }, lateKey(paymentId)))
  return count([bell, mail])
}

/**
 * The money is in but it isn't what was asked for, so a person has to look (payments.status
 * `review`): the buyer hears it arrived and not to pay again, the finance admins that it waits for
 * them. `order_confirmation` follows when it is settled. Never throws; returns how many were written.
 */
export async function tellPaymentReview(input: { paymentId: string; checkoutId: string }): Promise<number> {
  const written = await part(`the messages about payment ${input.paymentId} in review`, async (tx) => {
    const orders = (await tx.select({ o: orderRefs }).from(orderStates).innerJoin(orderRefs, eq(orderRefs.id, orderStates.orderRefId)).where(eq(orderStates.checkoutId, input.checkoutId)).orderBy(asc(orderRefs.reference))).map((r) => r.o)
    if (!orders.length) return 0
    const amount = money(sum(orders), orders[0].currency)
    const reference = orders.length === 1 ? orders[0].reference : groupReference(orders[0])
    const key = reviewKey(input.paymentId)
    return count([
      await part(`the finance notification about payment ${input.paymentId}`, (sp) => tellFinanceOnce(sp, { key, template: "finance.payment_review", vars: { amount, reference }, href: `/admin/orders?order=${orders[0].id}` })),
      await part(`the review notification for ${input.paymentId}`, (sp) => notifyOnce(sp, { kind: "shopper", id: orders[0].customerId }, { key, template: "order.payment_review", vars: { reference }, href: buyerPath(orders) })),
      await part(`the review email for ${input.paymentId}`, (sp) => emailOnce(sp, orders[0].customerId, "payment_review", { amount, reference, url: orders.length === 1 ? orderUrl(orders[0].id) : orderUrl() }, key)),
    ])
  })
  return written ?? 0
}

/** A cancelled order's money that Yard can't send back (the provider refused every try, or takes no other refund): the finance admins hear it once, and do it by hand. */
export async function tellRefundStuck(o: OrderRefRow, amountMinor: number): Promise<void> {
  await part(`the refund-by-hand notification for ${o.id}`, (tx) => tellFinanceOnce(tx, { key: `refund-stuck:${o.id}`, template: "finance.refund_stuck", vars: { reference: o.reference, amount: money(amountMinor, o.currency) }, href: `/admin/orders?order=${o.id}` }))
}

/* ---------- The safety job ---------- */

/** When paid orders began to be checked; from now on when the migration's line isn't there. */
async function alertsSince(now: Date): Promise<Date> {
  const d = await db()
  await d.insert(appMeta).values({ key: SINCE_KEY, value: now.toISOString() }).onConflictDoNothing()
  const [row] = await d.select({ value: appMeta.value }).from(appMeta).where(eq(appMeta.key, SINCE_KEY)).limit(1)
  const at = new Date(String(row?.value))
  return Number.isNaN(at.getTime()) ? now : at
}

/**
 * Job (every 5 minutes): orders paid in the last 48 hours that miss a message get it, once, and so do
 * payments that came in late or are held for review. It reads what is there (the outbox by its unique
 * keys, the notifications by theirs) and writes only what isn't, so running it again adds nothing.
 */
export async function messages(now = new Date()): Promise<{ checked: number; written: number }> {
  const since = new Date(Math.max((await alertsSince(now)).getTime(), now.getTime() - LOOK_BACK_MS))
  const paid = await ordersMissingWord(since)
  const other = await paymentsMissingWord(since)
  const written = paid.written + other.written
  if (written) log.warn(`[yard] orders: ${written} missing order messages written by the safety job`)
  return { checked: paid.checked + other.checked, written }
}

/** Still the shop's to pack: once it is on its way, nobody is told to pack it. */
const toPack = (o: OrderRefRow, fulfilment: string) => (o.status === "paid" || o.status === "processing") && (fulfilment === "unfulfilled" || fulfilment === "processing")

/** Paid orders whose buyer or shop misses a message. Cancelled ones are left out: their buyer is told about the refund. */
async function ordersMissingWord(since: Date): Promise<{ checked: number; written: number }> {
  const d = await db()
  const rows = await d
    .select({ order: orderRefs, checkoutId: orderStates.checkoutId, paidAt: orderStates.paidAt, shipTo: orderStates.shipTo, fulfilment: orderStates.fulfilmentStatus })
    .from(orderStates)
    .innerJoin(orderRefs, eq(orderRefs.id, orderStates.orderRefId))
    .where(and(gt(orderStates.paidAt, since), inArray(orderStates.paymentStatus, ["paid", "partially_refunded"]), ne(orderStates.fulfilmentStatus, "cancelled")))
    .orderBy(asc(orderStates.paidAt))
    .limit(1000)
  if (!rows.length) return { checked: 0, written: 0 }

  // What each order should have, as a list of keys (a checkout's orders are paid at one moment, so its readers are read once per brand).
  const readers = new Map<string, Awaited<ReturnType<typeof newOrderReaders>>>()
  const mailKeys = new Set<string>()
  const wants: { order: OrderRefRow; checkoutId: string; paidAt: Date; shipTo: OrderShipTo | null; pack: boolean; shop: string[] }[] = []
  for (const { order, checkoutId, paidAt, shipTo, fulfilment } of rows) {
    if (!checkoutId || !paidAt) continue
    const pack = toPack(order, fulfilment)
    const cacheKey = `${order.brandId}:${paidAt.getTime()}`
    if (pack && !readers.has(cacheKey)) readers.set(cacheKey, await newOrderReaders(d, order.brandId, paidAt))
    const shop = (pack ? readers.get(cacheKey)! : []).map((m) => brandEmailKey(newOrderEmailKey(order.id), m.email))
    for (const k of [...shop, confirmationKey(checkoutId)]) mailKeys.add(k)
    wants.push({ order, checkoutId, paidAt, shipTo, pack, shop })
  }
  const bellKeys = [...new Set(wants.flatMap((w) => [confirmationKey(w.checkoutId), newOrderKey(w.order.id)]))]
  const mails = new Set((await inChunks([...mailKeys], (keys) => d.select({ key: emailOutbox.dedupeKey }).from(emailOutbox).where(inArray(emailOutbox.dedupeKey, keys)))).map((x) => x.key))
  // The shop's keys carry the readers' addresses of today. One that isn't there may have been written to an address they have changed since: look by the order alone.
  const unwritten = wants.filter((w) => w.shop.length && !w.shop.some((k) => mails.has(k))).map((w) => w.order.id)
  // The release before this one told the shop about a paid courier order in "Book the courier pickup" (`brand_courier_book:paid:<order>:<address>`): that was its email about this order.
  const orderOf = sql<string>`case when ${emailOutbox.template} = 'brand_new_order' then split_part(${emailOutbox.dedupeKey}, ':', 2) when starts_with(${emailOutbox.dedupeKey}, 'brand_courier_book:paid:') then split_part(${emailOutbox.dedupeKey}, ':', 3) end`
  const told = new Set((await inChunks(unwritten, (ids) => d.select({ id: orderOf }).from(emailOutbox).where(and(inArray(emailOutbox.template, ["brand_new_order", "brand_courier_book"]), inArray(orderOf, ids))))).map((x) => x.id))
  const bells = new Set((await inChunks(bellKeys, (keys) => d.select({ key: notifications.eventKey, kind: notifications.recipientKind }).from(notifications).where(and(inArray(notifications.recipientId, [...new Set(wants.flatMap((w) => [w.order.customerId, w.order.brandId]))]), inArray(notifications.eventKey, keys))))).map((x) => x.key))

  let written = 0
  const write = async (what: string, fn: (tx: Tx) => Promise<boolean>) => {
    if (await withTx(() => part(what, fn))) written++
  }
  for (const w of wants) {
    const o = w.order
    if (w.pack && !bells.has(newOrderKey(o.id))) await write(`the new-order notification for ${o.id}`, (tx) => notifyNewOrder(tx, o, w.shipTo))
    // One reader has it: it was written. A reader added since isn't owed an order from before.
    if (unwritten.includes(o.id) && !told.has(o.id)) await write(`the new-order email for ${o.id}`, (tx) => emailNewOrder(tx, o, w.shipTo, w.paidAt))
  }
  for (const checkoutId of new Set(wants.map((w) => w.checkoutId))) {
    const mine = wants.filter((w) => w.checkoutId === checkoutId)
    const orders = mine.map((w) => w.order).sort((a, b) => a.reference.localeCompare(b.reference))
    if (!bells.has(confirmationKey(checkoutId))) await write(`the confirmation notification of ${checkoutId}`, (tx) => notifyConfirmation(tx, checkoutId, orders))
    if (!mails.has(confirmationKey(checkoutId))) await write(`the confirmation email of ${checkoutId}`, (tx) => emailConfirmation(tx, checkoutId, orders, mine[0].shipTo))
  }
  return { checked: rows.length, written }
}

/** Payments held for review, or that came in after their orders had closed: the messages that say so, where one is missing. */
async function paymentsMissingWord(since: Date): Promise<{ checked: number; written: number }> {
  const d = await db()
  const held = await d.select({ paymentId: payments.id, checkoutId: payments.checkoutId }).from(payments).where(and(eq(payments.status, "review"), gt(payments.updatedAt, since))).limit(200)
  // An order that was cancelled after it was paid heard so then ("order cancelled", with the refund).
  const cancelledWhenPaid = d.select({ x: sql`1` }).from(orderEvents).where(and(eq(orderEvents.orderRefId, orderStates.orderRefId), eq(orderEvents.kind, "order.cancelled"), sql`${orderEvents.data} ->> 'paid' = 'true'`))
  const late = await d
    .select({ paymentId: payments.id, order: orderRefs })
    .from(orderStates)
    .innerJoin(payments, eq(payments.id, orderStates.paymentId))
    .innerJoin(orderRefs, eq(orderRefs.id, orderStates.orderRefId))
    .where(and(gt(orderStates.paidAt, since), eq(payments.status, "succeeded"), eq(orderStates.fulfilmentStatus, "cancelled"), inArray(orderStates.paymentStatus, ["paid", "partially_refunded"]), notExists(cancelledWhenPaid)))
    .orderBy(asc(orderRefs.reference))
    .limit(200)
  let written = 0
  for (const p of held) written += await tellPaymentReview(p)
  const latePayments = [...new Set(late.map((x) => x.paymentId))]
  for (const paymentId of latePayments) written += await tellPaymentLate({ paymentId, orders: late.filter((x) => x.paymentId === paymentId).map((x) => x.order) })
  return { checked: held.length + latePayments.length, written }
}

async function inChunks<K, R>(keys: K[], read: (keys: K[]) => Promise<R[]>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < keys.length; i += 500) out.push(...(await read(keys.slice(i, i + 500))))
  return out
}
