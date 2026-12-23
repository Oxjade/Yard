import "server-only"
import { and, desc, eq, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm"
import type { AdminFeedbackQuery, AdminFeedbackResult, AdminFeedbackRow, feedbackBody, FeedbackFilter, OrderAnswerDto, orderFeedbackBody, OrderFeedbackItem } from "@/lib/api/contracts/feedback"
import { ANSWER_DAYS, answerAboutLabels, CHANGE_DAYS, feedbackKindLabels, FEEDBACK_ROW_KINDS, orderAnswerLabels, type AnswerAbout, type FeedbackKind, type FeedbackRowKind, type OrderAnswer } from "@/lib/feedback"
import { FUNNEL_DEVICE_LABELS, type FunnelDevice } from "@/lib/funnel"
import type { z } from "zod"
import { noteAnswer } from "../activity/hooks"
import { csvOf } from "../csv"
import { db, withTx, type Tx } from "../db"
import { brands, feedback, orderRefs, users } from "../db/schema"
import { accountDeletions } from "../db/schema/identity"
import { notFound, rule } from "../http/errors"
import { newId } from "../ids"
import { orderDetail } from "../orders"

/**
 * What people tell Yard (docs/APP.md › Feedback):
 *  - "How is it?" on a delivered order: one answer per piece, with optional chips and a short note,
 *    that the shopper can change for 30 days. "Love it" and "Not for me" also count towards what
 *    they see first (activity/hooks.ts noteAnswer); the note never does.
 *  - "Send feedback" from the website, Studio and the apps: an idea, a problem or praise.
 * Both are rows of one table, read in Control Center › Feedback only. A brand never sees either.
 */
const DAY_MS = 86_400_000
/** Rows go after two years, with the account, or with the brand they came from. */
export const KEEP_DAYS = 730

type Row = typeof feedback.$inferSelect
type Detail = Awaited<ReturnType<typeof orderDetail>>

/* ---------- "How is it?" ---------- */

const answerOf = (r: Row): OrderAnswerDto => ({ answer: r.answer as OrderAnswer, about: r.about as AnswerAbout[], note: r.message, answeredAt: r.createdAt.toISOString() })

/** Until when this piece's answer can be given, or changed once it is. */
const untilOf = (order: Detail, answer: Row | undefined) => (answer ? answer.createdAt.getTime() + CHANGE_DAYS * DAY_MS : Date.parse(order.deliveredAt ?? order.placedAt) + ANSWER_DAYS * DAY_MS)

function itemOf(order: Detail, line: Detail["lines"][number], answer: Row | undefined, now: Date): OrderFeedbackItem {
  const until = untilOf(order, answer)
  return {
    lineId: line.id,
    productId: line.productId,
    title: line.title,
    variantLabel: line.variantLabel,
    image: line.image,
    answer: answer ? answerOf(answer) : null,
    canAnswer: until > now.getTime(),
    until: new Date(until).toISOString(),
  }
}

/** The shopper's own order's answers (404 for anyone else's order). */
const answersOf = async (orderId: string, userId: string) =>
  new Map((await (await db()).select().from(feedback).where(and(eq(feedback.kind, "order"), eq(feedback.orderRefId, orderId), eq(feedback.userId, userId)))).map((r) => [r.variantId!, r]))

export async function orderFeedback(userId: string, orderId: string, now = new Date()): Promise<{ items: OrderFeedbackItem[] }> {
  const order = await orderDetail("shopper", orderId, { customerId: userId })
  if (order.states.fulfilment !== "delivered") return { items: [] }
  const answers = await answersOf(orderId, userId)
  return { items: order.lines.map((l) => itemOf(order, l, answers.get(l.variantId), now)).filter((i) => i.answer || i.canAnswer) }
}

/** Saves one piece's answer, whole. The brand, piece and order come from the order, never from the body. */
export async function answerOrder(userId: string, orderId: string, body: z.output<typeof orderFeedbackBody>, device: FunnelDevice, now = new Date()): Promise<{ item: OrderFeedbackItem }> {
  const order = await orderDetail("shopper", orderId, { customerId: userId })
  const line = order.lines.find((l) => l.id === body.lineId)
  if (!line) throw notFound("We couldn't find that piece in this order.")
  if (order.states.fulfilment !== "delivered") throw rule("You can answer once the order is delivered.")
  const about = [...new Set(body.about)]
  const saved = await withTx(async (tx) => {
    const mine = and(eq(feedback.kind, "order"), eq(feedback.orderRefId, orderId), eq(feedback.variantId, line.variantId))
    const [before] = await tx.select().from(feedback).where(mine).for("update")
    if (untilOf(order, before) <= now.getTime()) throw rule(before ? `You can change an answer for ${CHANGE_DAYS} days.` : "It's too late to answer for this order.")
    if (before && before.answer === body.answer && before.message === body.note && before.about.length === about.length && about.every((a) => before.about.includes(a))) return before
    // A changed answer is news again: back to unread, at the top of the list.
    const set = { answer: body.answer, about, message: body.note, device, updatedAt: now, readAt: null, readBy: null }
    const [row] = await tx
      .insert(feedback)
      .values({ id: newId("fb"), kind: "order", fromKind: "shopper", userId, brandId: order.brand.id, orderRefId: orderId, variantId: line.variantId, productId: line.productId, productTitle: line.title.slice(0, 200), createdAt: now, ...set })
      .onConflictDoUpdate({ target: [feedback.orderRefId, feedback.variantId], targetWhere: sql`kind = 'order'`, set })
      .returning()
    if (before?.answer !== body.answer) noteAnswer(userId, line.productId, body.answer)
    return row
  })
  return { item: itemOf(order, line, saved, now) }
}

/* ---------- "Send feedback" ---------- */

export type Sender = { kind: "shopper"; userId: string } | { kind: "brand"; userId: string; brandId: string } | { kind: "anon"; email: string | null }

export async function sendFeedback(from: Sender, body: Pick<z.output<typeof feedbackBody>, "kind" | "message">, device: FunnelDevice, now = new Date()) {
  await (await db()).insert(feedback).values({
    id: newId("fb"),
    kind: body.kind,
    fromKind: from.kind,
    userId: from.kind === "anon" ? null : from.userId,
    brandId: from.kind === "brand" ? from.brandId : null,
    email: from.kind === "anon" ? from.email : null,
    message: body.message,
    device,
    createdAt: now,
    updatedAt: now,
  })
}

/* ---------- Control Center › Feedback ---------- */

const PAGE = 30
const CSV_ROWS = 5000

async function rowsWhere(where: SQL | undefined, limit: number): Promise<AdminFeedbackRow[]> {
  const rows = await (await db())
    .select({ f: feedback, user: { name: users.name, email: users.email }, brand: { id: brands.id, name: brands.name, handle: brands.handle }, reference: orderRefs.reference })
    .from(feedback)
    .leftJoin(users, eq(users.id, feedback.userId))
    .leftJoin(brands, eq(brands.id, feedback.brandId))
    .leftJoin(orderRefs, eq(orderRefs.id, feedback.orderRefId))
    .where(where)
    .orderBy(desc(feedback.updatedAt), desc(feedback.id))
    .limit(limit)
  return rows.map(({ f, user, brand, reference }) => {
    const from = f.fromKind as AdminFeedbackRow["from"]["kind"]
    return {
      id: f.id,
      kind: f.kind as FeedbackRowKind,
      at: f.updatedAt.toISOString(),
      answer: f.answer as OrderAnswer | null,
      about: f.about,
      message: f.message,
      from: {
        kind: from,
        id: from === "shopper" ? f.userId : from === "brand" ? f.brandId : null,
        name: from === "shopper" ? (user?.name ?? null) : from === "brand" ? (brand?.name ?? null) : null,
        email: from === "shopper" ? (user?.email ?? null) : f.email,
      },
      brand: brand ?? null,
      piece: f.productTitle,
      orderReference: reference ?? null,
      device: f.device,
      read: !!f.readAt,
    }
  })
}

async function unreadCounts(): Promise<Record<FeedbackFilter, number>> {
  const rows = await (await db()).select({ kind: feedback.kind, n: sql<number>`count(*)::int` }).from(feedback).where(isNull(feedback.readAt)).groupBy(feedback.kind)
  const by = Object.fromEntries(FEEDBACK_ROW_KINDS.map((k) => [k, Number(rows.find((r) => r.kind === k)?.n ?? 0)])) as Record<FeedbackRowKind, number>
  return { all: Object.values(by).reduce((a, b) => a + b, 0), ...by }
}

const filterOf = (q: Pick<AdminFeedbackQuery, "kind" | "unread">) => and(q.kind === "all" ? undefined : eq(feedback.kind, q.kind), q.unread ? isNull(feedback.readAt) : undefined)

/** Order answers and sent feedback, newest first. Names and emails: the route's permission is Admin › Support's, which already shows them. */
export async function listFeedback(q: Pick<AdminFeedbackQuery, "kind" | "unread" | "cursor">): Promise<AdminFeedbackResult> {
  const [at, id] = q.cursor?.split("|") ?? []
  const after = at ? or(lt(feedback.updatedAt, new Date(at)), and(eq(feedback.updatedAt, new Date(at)), lt(feedback.id, id))) : undefined
  const [rows, unread] = await Promise.all([rowsWhere(and(filterOf(q), after), PAGE + 1), unreadCounts()])
  const items = rows.slice(0, PAGE)
  const last = items.at(-1)
  return { items, nextCursor: last && rows.length > PAGE ? `${last.at}|${last.id}` : null, unread }
}

export async function markFeedbackRead(adminId: string, ids: string[], read: boolean, now = new Date()) {
  await (await db())
    .update(feedback)
    .set(read ? { readAt: now, readBy: adminId } : { readAt: null, readBy: null })
    .where(and(inArray(feedback.id, ids), read ? isNull(feedback.readAt) : undefined))
  return { unread: await unreadCounts() }
}

const CSV_HEADER = ["at", "kind", "answer", "about", "message", "piece", "brand", "order", "from", "name", "email", "device", "read"]

export function feedbackCsvOf(rows: readonly AdminFeedbackRow[]): string {
  return csvOf(
    CSV_HEADER,
    rows.map((r) => [
      r.at,
      r.kind === "order" ? "Order answer" : feedbackKindLabels[r.kind as FeedbackKind],
      r.answer ? orderAnswerLabels[r.answer] : null,
      r.about.map((a) => answerAboutLabels[a as AnswerAbout] ?? a).join("; ") || null,
      r.message || null,
      r.piece,
      r.brand?.name ?? null,
      r.orderReference,
      r.from.kind === "anon" ? "signed out" : r.from.kind,
      r.from.name,
      r.from.email,
      r.device ? (FUNNEL_DEVICE_LABELS[r.device as FunnelDevice] ?? r.device) : null,
      r.read ? "yes" : "no",
    ]),
  )
}

export const feedbackCsv = async (q: Pick<AdminFeedbackQuery, "kind" | "unread">) => feedbackCsvOf(await rowsWhere(filterOf(q), CSV_ROWS))

/* ---------- Leaving ---------- */

/** Account deletion (auth/erasure.ts): everything the person sent or answered goes. */
export async function eraseCustomerData(tx: Tx, userId: string) {
  return { erased: (await tx.delete(feedback).where(eq(feedback.userId, userId)).returning({ id: feedback.id })).length }
}

/** Hourly: rows older than two years, and any an account's deletion left (activity/index.ts purgeActivity says how). */
export async function purgeFeedback(now = new Date()) {
  const d = await db()
  const deleted = d.select({ id: accountDeletions.userId }).from(accountDeletions).where(eq(accountDeletions.status, "completed"))
  return (await d.delete(feedback).where(or(lt(feedback.updatedAt, new Date(now.getTime() - KEEP_DAYS * DAY_MS)), inArray(feedback.userId, deleted))).returning({ id: feedback.id })).length
}
