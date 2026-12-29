import "server-only"
import { and, asc, eq, inArray, or, sql, type SQL } from "drizzle-orm"
import type { OrderMessageDto } from "@/lib/api/contracts/orders"
import { writeAudit } from "../audit"
import { db, withTx, type Executor, type Tx } from "../db"
import { orderRefs } from "../db/schema"
import { brandMembers } from "../db/schema/brands"
import { emailOutbox } from "../db/schema/engagement"
import { orderRefunds, orderReturns, orderStates } from "../db/schema/orders-v3"
import { payments } from "../db/schema/payments"
import { users } from "../db/schema/people"
import { enqueueEmail } from "../email"
import { maskEmail, NO_EMAIL_SERVICE, waitsForService, whyNotSent } from "../email/failure"
import { conflict, notFound } from "../http/errors"
import { customerEmail, lockOrder, type OrderActor, type OrderRefRow } from "./core"

/**
 * The emails about one order, for Yard's team (Control Center › Orders › an order › Messages): the
 * buyer's and the shop's, found by the keys they were written under. "Send again" writes the same
 * email once more as a new row (`<key>:again:<n>`), so what was sent before stays on record.
 */

const AGAIN = /:again:\d+$/
/** Room for the suffix in the outbox's 200 characters. */
const baseOf = (key: string) => key.replace(AGAIN, "").slice(0, 185)

type Row = typeof emailOutbox.$inferSelect

/** What each email is, as the shop and the buyer know it. */
const WHAT: Record<string, string> = {
  order_confirmation: "Order confirmed",
  payment_review: "Payment being checked",
  order_cancelled: "Order cancelled",
  shipped: "Shipped",
  delivered: "Delivered",
  refund: "Refund sent",
  brand_new_order: "New order",
  brand_courier_book: "Book the courier pickup",
  return_requested: "Return requested",
}
const RETURN: [string, string][] = [
  ["return-requested:", "Return requested"],
  ["return-approved:", "Return approved"],
  ["return-rejected:", "Return declined"],
  ["return-received:", "Return received"],
  ["return-expired:", "Return closed"],
]

const toShop = (template: string) => template.startsWith("brand_") || template === "return_requested"

function whatOf(row: Row): string {
  if (row.template === "payment_late") return Number(row.vars.returned) ? "Payment sent back" : "Payment came late, being refunded"
  if (row.template === "return_update") return RETURN.find(([k]) => row.dedupeKey.startsWith(k))?.[1] ?? "Return update"
  return WHAT[row.template] ?? "Email"
}

/** Every email about the order, oldest first; of those written together, the buyer's before the shop's. */
async function rowsOf(ex: Executor, order: { id: string; checkoutId: string | null }): Promise<Row[]> {
  const [refunds, returns, pays] = [
    await ex.select({ id: orderRefunds.id }).from(orderRefunds).where(eq(orderRefunds.orderRefId, order.id)),
    await ex.select({ id: orderReturns.id }).from(orderReturns).where(eq(orderReturns.orderRefId, order.id)),
    order.checkoutId ? await ex.select({ id: payments.id }).from(payments).where(eq(payments.checkoutId, order.checkoutId)) : [],
  ]
  const keys = [
    ...(order.checkoutId ? [`order-confirmation:${order.checkoutId}`] : []),
    ...pays.flatMap((p) => [`payment-late:${p.id}`, `payment-review:${p.id}`]),
    `order-cancelled:${order.id}`,
    `order-shipped:${order.id}`,
    `order-delivered:${order.id}`,
    ...refunds.map((r) => `order-refund:${r.id}`),
    ...returns.flatMap((r) => RETURN.map(([k]) => `${k}${r.id}`)),
  ]
  // The shop's have one row per person: the key goes on with their address.
  const starts = [`brand_new_order:${order.id}:`, `brand_courier_book:paid:${order.id}:`, `brand_courier_book:due:${order.id}:`, ...returns.map((r) => `return-requested-brand:${r.id}:`), ...keys.map((k) => `${k}:again:`)]
  const any: SQL[] = starts.map((s) => sql`starts_with(${emailOutbox.dedupeKey}, ${s})`)
  const rows = await ex
    .select()
    .from(emailOutbox)
    .where(and(eq(emailOutbox.category, "orders"), or(inArray(emailOutbox.dedupeKey, keys), ...any)))
    .orderBy(asc(emailOutbox.createdAt), asc(emailOutbox.toEmail))
  return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || Number(toShop(a.template)) - Number(toShop(b.template)))
}

const statusOf = (row: Row): OrderMessageDto["status"] => (row.status === "sent" ? "sent" : row.status === "pending" || row.status === "sending" ? "waiting" : "not_sent")

const ONCE_SET_UP = `${NO_EMAIL_SERVICE} This email goes out by itself once there is one.`

function toDtos(rows: Row[]): OrderMessageDto[] {
  // "Send again" is on the latest of each email, and not while that one is on its way or will go by itself.
  const latest = new Map(rows.map((r) => [baseOf(r.dedupeKey), r.id]))
  return rows.map((r) => {
    const status = statusOf(r)
    return {
      id: r.id,
      to: toShop(r.template) ? "shop" : "buyer",
      address: maskEmail(r.toEmail),
      what: whatOf(r),
      status,
      sentAt: r.sentAt?.toISOString() ?? null,
      reason: waitsForService(r) ? ONCE_SET_UP : whyNotSent(r),
      canSend: status !== "waiting" && !waitsForService(r) && latest.get(baseOf(r.dedupeKey)) === r.id,
    }
  })
}

/** GET /api/orders/admin/{id}/messages. */
export async function orderMessages(orderRefId: string): Promise<OrderMessageDto[]> {
  const d = await db()
  const [order] = await d.select({ id: orderRefs.id, checkoutId: orderStates.checkoutId }).from(orderRefs).leftJoin(orderStates, eq(orderStates.orderRefId, orderRefs.id)).where(eq(orderRefs.id, orderRefId)).limit(1)
  if (!order) throw notFound()
  return toDtos(await rowsOf(d, order))
}

/** Where "Send again" goes: the buyer's address as it is now; the same shop member, while they are still in the team. */
async function addressFor(tx: Tx, order: OrderRefRow, row: Row): Promise<string> {
  if (!toShop(row.template)) {
    const who = await customerEmail(tx, order.customerId)
    if (!who?.email || who.email.endsWith("@deleted.invalid")) throw conflict("The buyer deleted their account, so there's no address to send to.")
    return who.email
  }
  const [m] = await tx
    .select({ email: users.email })
    .from(brandMembers)
    .innerJoin(users, eq(users.id, brandMembers.userId))
    .where(and(eq(brandMembers.brandId, order.brandId), eq(brandMembers.status, "active"), sql`lower(${users.email}) = ${row.toEmail.toLowerCase()}`))
    .limit(1)
  if (!m) throw conflict("That person is no longer in the shop's team.")
  return m.email
}

/** POST /api/orders/admin/{id}/messages/{messageId}: the same email once more. Audited. */
export async function sendMessageAgain(input: { orderRefId: string; messageId: string; actor: OrderActor; ipHash?: string | null }): Promise<OrderMessageDto[]> {
  return withTx(async (tx) => {
    // One at a time per order, so two clicks don't send two.
    const locked = await lockOrder(tx, input.orderRefId)
    if (!locked) throw notFound()
    const { order } = locked
    const about = { id: order.id, checkoutId: locked.state.checkoutId }
    const rows = await rowsOf(tx, about)
    const row = rows.find((r) => r.id === input.messageId)
    if (!row) throw notFound()
    const base = baseOf(row.dedupeKey)
    const same = rows.filter((r) => baseOf(r.dedupeKey) === base)
    if (same.some((r) => statusOf(r) === "waiting")) throw conflict("This email is already on its way.")
    if (same.some((r) => waitsForService(r))) throw conflict(ONCE_SET_UP)
    const to = await addressFor(tx, order, row)
    await enqueueEmail(tx, { template: row.template, to, vars: row.vars, dedupeKey: `${base}:again:${same.filter((r) => AGAIN.test(r.dedupeKey)).length + 1}` })
    await writeAudit({
      actor: { kind: "admin", id: input.actor.id, name: input.actor.name, role: input.actor.role },
      action: "order.message_resent",
      target: `Order ${order.reference}`,
      subjectType: "order_ref",
      subjectId: order.id,
      brandId: order.brandId,
      ipHash: input.ipHash ?? null,
      meta: { template: row.template, to: maskEmail(to) },
    })
    return toDtos(await rowsOf(tx, about))
  })
}
