import "server-only"
import { and, asc, desc, eq, inArray, ne, or, sql } from "drizzle-orm"
import type { CurrencyCode } from "@/config/markets"
import type { AdminCourierTopupsDto, CourierTopupBanksDto, CourierTopupDestinationBody, CourierTopupDestinationDto, CourierTopupSettingsBody } from "@/lib/api/contracts/shipping"
import { formatMoney } from "@/lib/money"
import { ADMIN_FINANCE_ROLES } from "@/lib/permissions"
import type { AdminActor } from "../auth/dal"
import { writeAudit } from "../audit"
import { db, withTx } from "../db"
import { brands, orderRefs } from "../db/schema"
import { courierEvents, courierShipments, courierTopups, courierTopupSettings } from "../db/schema/courier"
import { badRequest, notConfigured, rule } from "../http/errors"
import { newId } from "../ids"
import { postCourierTopup } from "../ledger"
import { assertAdminFinance, assertRecentReauth } from "../ledger/access"
import { log } from "../log"
import { notify, notifyAdminRoles } from "../notify"
import { configuredBachsPayouts } from "../payments/bachs-payouts"
import { BACHS_PAYOUT_FEE_MINOR, courierTopupReference, payoutWebhookKeys, type BachsBank, type BachsPayout } from "../payments/bachs-payouts-core"
import { ProviderError } from "../payments/providers"
import { readCourierWallet } from "./courier-admin"
import { bookFundedShipment } from "./courier-book"
import type { CourierChoice } from "./courier-core"
import { afterRefusal, FUNDING_FAILED, fundingPlan, pollAction, TOPUP_IN_FLIGHT, topupDay, topupRefusal } from "./courier-topup-core"
import { courierConfig, getCourier } from "./providers"

/**
 * Automatic courier wallet top-ups (docs/SHIPPING.md › Courier wallet top-ups).
 *
 * Yard pays couriers from its prepaid Shipbubble wallet and keeps it near empty, funding it per
 * order, just in time, from its Bachs balance (which holds the shoppers' delivery money):
 *  1. "Book pickup": with top-ups on and the wallet short of this order's courier money (plus the
 *     absorb margin), ONE Bachs payout of exactly that courier money goes to the wallet's funding
 *     account (reference and Idempotency-Key from the shipment id), and the shipment waits in
 *     `funding` ("Arranging courier payment" in Studio).
 *  2. The Bachs webhook (payout.paid / payout.failed, checked with the Bachs API) or the scheduler
 *     (every 3 minutes) follows the payout; once it's completed and the wallet shows it (Shipbubble
 *     credits bank transfers with a delay: up to 2 hours), the pickup books itself.
 *  3. A failed payout, a wallet not credited in time or a refused top-up: the shipment goes back
 *     to the brand to book again, with a clear message, and the Owner and Finance admins are told.
 *     A payout whose outcome is unknown is looked up by its reference before anything is sent
 *     again, and only ever re-sent under the same key.
 * Safety: off by default (an admin setting), at most YARD_COURIER_TOPUP_DAILY_MAX_MINOR a Lagos
 * day, never more than the courier money collected on the order, and only when Yard's NGN
 * available balance covers the amount plus the ₦50 fee. Ledger: courier money moves from
 * provider_clearing (the Bachs balance) to courier_wallet; the fee is courier_transfer_fees.
 *
 * Every Bachs and Shipbubble call runs outside a database transaction.
 */

type TopupRow = typeof courierTopups.$inferSelect
type ShipmentRow = typeof courierShipments.$inferSelect
type OrderRow = typeof orderRefs.$inferSelect
type Opts = { notifyBrand: boolean }

const SETTINGS_ID = "default"

const money = (minor: number, currency: string) => {
  try {
    return formatMoney(minor, currency as CurrencyCode)
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`
  }
}

export async function topupSettings() {
  const d = await db()
  const [row] = await d.select().from(courierTopupSettings).where(eq(courierTopupSettings.id, SETTINGS_ID)).limit(1)
  return row ?? null
}

/** Why top-ups can't run on this deployment (null when they can). */
function unavailableReason(): string | null {
  if (!getCourier()) return "No courier service is connected (YARD_SHIPPING_PROVIDER=off)."
  if (!getCourier()?.walletBalance) return "The courier service doesn't report a wallet balance."
  if (!configuredBachsPayouts()) return "Payments aren't taken with Bachs on this deployment (YARD_PAYMENTS=bachs with BACHS_SECRET_KEY), so Yard can't send top-ups."
  return null
}

/** Tells the Owner and Finance admins once per top-up and kind, and logs it for Admin › Delivery. */
async function alertFinance(kind: string, t: Pick<TopupRow, "id" | "orderRefId" | "amountMinor" | "currency"> | { id: string; orderRefId: string; amountMinor: number; currency: string }, detail: string) {
  try {
    const d = await db()
    const [order] = await d.select({ reference: orderRefs.reference }).from(orderRefs).where(eq(orderRefs.id, t.orderRefId)).limit(1)
    const provider = getCourier()?.id ?? "shipbubble"
    await d
      .insert(courierEvents)
      .values({ id: newId("cev"), provider, kind: "topup_failed", eventKey: `topup:${t.id}:${kind}`.slice(0, 200), orderRefId: t.orderRefId, status: kind.slice(0, 40), detail: `${kind}: ${detail}`.slice(0, 500) })
      .onConflictDoNothing()
    await notifyAdminRoles(ADMIN_FINANCE_ROLES, { key: `courier-topup:${t.id}:${kind}`, template: "finance.courier_topup_issue", vars: { kind, reference: order?.reference ?? t.orderRefId, amount: money(t.amountMinor, t.currency) }, href: "/admin/delivery#courier-topups" })
  } catch (e) {
    log.error(`[yard] courier top-ups: couldn't alert finance about ${t.id} (${kind})`, e)
  }
}

async function tellBrand(shipmentId: string) {
  const d = await db()
  const [row] = await d.select({ orderId: orderRefs.id, reference: orderRefs.reference, brandId: orderRefs.brandId }).from(courierShipments).innerJoin(orderRefs, eq(orderRefs.id, courierShipments.orderRefId)).where(eq(courierShipments.id, shipmentId)).limit(1)
  if (row) await notify({ kind: "brand", id: row.brandId }, { key: `courier:${shipmentId}:funding_failed:${Date.now()}`, template: "delivery.courier_not_booked", vars: { reference: row.reference }, href: `/studio/orders/${row.orderId}` })
}

/** Puts a shipment back to the brand (status failed, their message) if it's still in one of `from`. */
async function returnToBrand(shipmentId: string, message: string, from: string[] = ["funding"]): Promise<boolean> {
  const d = await db()
  const [row] = await d
    .update(courierShipments)
    .set({ status: "failed", error: message.slice(0, 300), updatedAt: new Date() })
    .where(and(eq(courierShipments.id, shipmentId), inArray(courierShipments.status, from)))
    .returning({ id: courierShipments.id })
  return !!row
}

/* ---------- 1. At "Book pickup" ---------- */

/**
 * Called by bookPickup with the claimed shipment (status `booking`) before the courier is called.
 * `book`: go ahead and book now. `funding`: a top-up is on its way (or already was), the shipment
 * waits and books itself. A refusal puts the shipment back to the brand and throws its message.
 */
export async function fundBeforeBooking(input: { row: ShipmentRow; order: OrderRow; choice: CourierChoice; userId: string | null; brandName: string }): Promise<{ action: "book" } | { action: "funding"; row: ShipmentRow }> {
  const settings = await topupSettings()
  if (!settings?.enabled) return { action: "book" }
  const client = configuredBachsPayouts()
  const ready = !!settings.destinationId && !!client && !unavailableReason()
  const cfg = courierConfig()
  const collected = input.row.collectedMinor
  const d = await db()
  const existing = await d.select({ id: courierTopups.id, status: courierTopups.status, amountMinor: courierTopups.amountMinor }).from(courierTopups).where(eq(courierTopups.shipmentId, input.row.id))
  const walletMinor = ready ? await readCourierWallet() : null
  const plan = fundingPlan({ enabled: true, ready, walletMinor, collectedMinor: collected, marginMinor: cfg.absorbCapMinor, existing })

  if (plan.kind === "book") return { action: "book" }
  if (plan.kind === "refuse") {
    await returnToBrand(input.row.id, plan.message, ["booking"])
    throw rule(plan.message)
  }
  if (plan.kind === "wait") return { action: "funding", row: await toFunding(input.row.id) }

  // A new top-up: the Bachs balance first (network), then the caps and the row in one transaction
  // (the settings row is locked, so two bookings can't both slip under the daily cap).
  const available = await client!.availableMinor(input.choice.currency).catch((e) => {
    log.warn(`[yard] courier top-ups: Bachs balance unreadable: ${e instanceof Error ? e.message : String(e)}`)
    return null
  })
  const now = Date.now()
  const day = topupDay(now)
  const out = await withTx(async (tx) => {
    await tx.select({ id: courierTopupSettings.id }).from(courierTopupSettings).where(eq(courierTopupSettings.id, SETTINGS_ID)).for("update")
    const [used] = await tx
      .select({ n: sql<number>`coalesce(sum(${courierTopups.amountMinor}), 0)::bigint`.mapWith(Number) })
      .from(courierTopups)
      .where(and(eq(courierTopups.day, day), ne(courierTopups.status, "failed")))
    const [sent] = await tx
      .select({ n: sql<number>`coalesce(sum(${courierTopups.amountMinor}), 0)::bigint`.mapWith(Number) })
      .from(courierTopups)
      .where(and(eq(courierTopups.shipmentId, input.row.id), ne(courierTopups.status, "failed")))
    const refusal = topupRefusal({ amountMinor: plan.amountMinor, collectedMinor: collected, alreadySentMinor: sent?.n ?? 0, dailyUsedMinor: used?.n ?? 0, dailyMaxMinor: cfg.topupDailyMaxMinor, availableMinor: available, feeMinor: BACHS_PAYOUT_FEE_MINOR })
    if (refusal) return { refusal }
    const [t] = await tx
      .insert(courierTopups)
      .values({
        id: newId("ctu"),
        shipmentId: input.row.id,
        orderRefId: input.order.id,
        brandId: input.order.brandId,
        attempt: plan.attempt,
        currency: input.choice.currency,
        amountMinor: plan.amountMinor,
        feeMinor: BACHS_PAYOUT_FEE_MINOR,
        reference: courierTopupReference(input.row.id, plan.attempt),
        destinationId: settings.destinationId!,
        status: "creating",
        day,
        createdBy: input.userId,
      })
      .returning()
    await tx.update(courierShipments).set({ status: "funding", error: null, updatedAt: new Date() }).where(and(eq(courierShipments.id, input.row.id), eq(courierShipments.status, "booking")))
    await writeAudit({
      actor: { kind: "system", id: null, name: "Yard" },
      action: "courier.wallet_topup_started",
      target: `Order ${input.order.reference}`,
      subjectType: "order_ref",
      subjectId: input.order.id,
      brandId: input.order.brandId,
      meta: { topupId: t.id, reference: t.reference, amountMinor: t.amountMinor, feeMinor: t.feeMinor, currency: t.currency, walletMinor },
    })
    return { t }
  })

  if ("refusal" in out && out.refusal) {
    const r = out.refusal
    await alertFinance(r.code === "daily_cap" ? "daily limit reached" : r.code === "balance_low" ? "Bachs balance too low" : r.code === "balance_unknown" ? "Bachs balance unreadable" : "top-up refused", { id: `${input.row.id}:${day}`, orderRefId: input.order.id, amountMinor: plan.amountMinor, currency: input.choice.currency }, r.admin)
    if (afterRefusal(walletMinor, collected) === "book") return { action: "book" }
    await returnToBrand(input.row.id, r.message, ["booking"])
    throw rule(r.message)
  }
  const t = (out as { t: TopupRow }).t
  const after = await sendTopup(t, { notifyBrand: false })
  if (after.status === "failed") throw rule(FUNDING_FAILED.payout_failed)
  return { action: "funding", row: await currentShipment(input.row.id) }
}

async function currentShipment(id: string): Promise<ShipmentRow> {
  const d = await db()
  const [row] = await d.select().from(courierShipments).where(eq(courierShipments.id, id)).limit(1)
  return row
}

async function toFunding(shipmentId: string): Promise<ShipmentRow> {
  const d = await db()
  const [row] = await d.update(courierShipments).set({ status: "funding", error: null, updatedAt: new Date() }).where(and(eq(courierShipments.id, shipmentId), eq(courierShipments.status, "booking"))).returning()
  return row ?? (await currentShipment(shipmentId))
}

/* ---------- Sending and following a payout ---------- */

/**
 * Sends (or re-sends, under the SAME reference and Idempotency-Key) a top-up's payout. A definite
 * refusal fails it; no clear answer leaves it `unknown` for the scheduler to look up by reference.
 */
async function sendTopup(t: TopupRow, opts: Opts): Promise<TopupRow> {
  const client = configuredBachsPayouts()
  const d = await db()
  if (!client) return t
  const [marked] = await d
    .update(courierTopups)
    .set({ sendAttempts: sql`${courierTopups.sendAttempts} + 1`, updatedAt: new Date(), lastCheckedAt: new Date() })
    .where(and(eq(courierTopups.id, t.id), inArray(courierTopups.status, ["creating", "unknown"])))
    .returning()
  if (!marked) return (await d.select().from(courierTopups).where(eq(courierTopups.id, t.id)).limit(1))[0] ?? t
  try {
    const p = await client.createPayout({ destinationId: t.destinationId, amountMinor: t.amountMinor, currency: t.currency, reference: t.reference })
    return (await applyPayout(t.id, p, opts)) ?? marked
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 300)
    if (e instanceof ProviderError && e.definitive) {
      log.warn(`[yard] courier top-ups: Bachs refused payout ${t.reference}: ${message}`)
      return (await failTopup(t.id, message, opts)) ?? marked
    }
    log.warn(`[yard] courier top-ups: payout ${t.reference} has no clear answer (${message}); it is looked up by reference before anything is sent again`)
    const [row] = await d.update(courierTopups).set({ status: "unknown", failureReason: message, updatedAt: new Date() }).where(and(eq(courierTopups.id, t.id), inArray(courierTopups.status, ["creating", "unknown"]))).returning()
    return row ?? marked
  }
}

/**
 * Applies what Bachs says about a top-up's payout: pending/processing are recorded; completed posts
 * the ledger (courier money Bachs balance → courier wallet, the fee as Yard's expense); failed puts
 * the pickup back to the brand and tells finance. Idempotent: a repeat changes nothing.
 */
async function applyPayout(topupId: string, p: BachsPayout, opts: Opts): Promise<TopupRow | null> {
  if (p.status === "failed") return failTopup(topupId, p.failureReason ?? `Bachs reported the payout ${p.providerStatus ?? "failed"}`, opts, p)
  const res = await withTx(async (tx) => {
    const [t] = await tx.select().from(courierTopups).where(eq(courierTopups.id, topupId)).for("update").limit(1)
    if (!t) return null
    if (t.status === "completed") return { t, completedNow: false, mismatch: false }
    const now = new Date()
    const fee = p.feeMinor ?? t.feeMinor
    const amount = p.amountMinor ?? t.amountMinor
    const patch: Partial<TopupRow> = { payoutId: t.payoutId ?? p.id, providerStatus: p.providerStatus, status: p.status, feeMinor: fee, sentAt: t.sentAt ?? now, updatedAt: now, lastCheckedAt: now, failureReason: null }
    if (p.status === "completed") {
      patch.completedAt = now
      await postCourierTopup(tx, { topupId: t.id, shipmentId: t.shipmentId, orderId: t.orderRefId, brandId: t.brandId, currency: t.currency, amountMinor: amount, feeMinor: fee, payoutId: p.id })
    }
    const [updated] = await tx.update(courierTopups).set(patch).where(eq(courierTopups.id, t.id)).returning()
    return { t: updated, completedNow: p.status === "completed", mismatch: amount !== t.amountMinor }
  })
  if (!res) return null
  if (res.completedNow) log.info(`[yard] courier top-ups: ${res.t.reference} paid out (${money(res.t.amountMinor, res.t.currency)})`)
  if (res.mismatch) await alertFinance("amount differs", res.t, `Bachs paid ${p.amountMinor} minor units for ${res.t.reference}, Yard asked for ${res.t.amountMinor}.`)
  return res.t
}

/** A top-up that didn't go out (Bachs refused or failed it): the pickup goes back to the brand, finance is told. */
async function failTopup(topupId: string, reason: string, opts: Opts, p?: BachsPayout): Promise<TopupRow | null> {
  const res = await withTx(async (tx) => {
    const [t] = await tx.select().from(courierTopups).where(eq(courierTopups.id, topupId)).for("update").limit(1)
    if (!t || t.status === "failed" || t.status === "completed") return t ? { t, changed: false, returned: false } : null
    const now = new Date()
    const [updated] = await tx
      .update(courierTopups)
      .set({ status: "failed", failureReason: reason.slice(0, 300), providerStatus: p?.providerStatus ?? t.providerStatus, payoutId: t.payoutId ?? p?.id ?? null, failedAt: now, updatedAt: now, lastCheckedAt: now })
      .where(eq(courierTopups.id, t.id))
      .returning()
    const [s] = await tx
      .update(courierShipments)
      .set({ status: "failed", error: FUNDING_FAILED.payout_failed, updatedAt: now })
      .where(and(eq(courierShipments.id, t.shipmentId), inArray(courierShipments.status, ["funding", "booking"])))
      .returning({ id: courierShipments.id })
    return { t: updated, changed: true, returned: !!s }
  })
  if (!res) return null
  if (res.changed) {
    await alertFinance("payout failed", res.t, reason)
    if (res.returned && opts.notifyBrand) await tellBrand(res.t.shipmentId)
  }
  return res.t
}

/** Sent MAX_SEND_ATTEMPTS times with no clear answer and nothing found by reference: a person checks. */
async function toReview(t: TopupRow) {
  const d = await db()
  const [row] = await d.update(courierTopups).set({ status: "needs_review", updatedAt: new Date() }).where(and(eq(courierTopups.id, t.id), inArray(courierTopups.status, ["creating", "unknown"]))).returning()
  if (!row) return
  if (await returnToBrand(t.shipmentId, FUNDING_FAILED.review)) await tellBrand(t.shipmentId)
  await alertFinance("payout unconfirmed", row, `Bachs gave no clear answer for ${t.reference} after ${t.sendAttempts} sends and lists no payout with that reference. Check the Bachs dashboard before anything is sent again.`)
}

/* ---------- 2. The scheduler (every 3 minutes) ---------- */

/**
 * Follows top-ups in flight and books the pickups whose courier money has reached the wallet. Two
 * indexed queries a run when nothing is in flight; at most 50 top-ups a run otherwise.
 */
export async function runCourierTopups(now = Date.now()): Promise<{ checked: number; booked: number }> {
  const d = await db()
  const active = await d.select().from(courierTopups).where(inArray(courierTopups.status, [...TOPUP_IN_FLIGHT])).orderBy(asc(courierTopups.updatedAt)).limit(50)
  const fundedQuery = () =>
    d
      .select({ t: courierTopups, s: courierShipments })
      .from(courierTopups)
      .innerJoin(courierShipments, eq(courierShipments.id, courierTopups.shipmentId))
      .where(and(eq(courierTopups.status, "completed"), eq(courierShipments.status, "funding")))
      .orderBy(asc(courierTopups.completedAt))
      .limit(50)
  let funded = await fundedQuery()
  if (!active.length && !funded.length) return { checked: 0, booked: 0 }

  const client = configuredBachsPayouts()
  if (active.length && !client) log.once("courier-topups-no-bachs", "warn", "[yard] courier top-ups: payouts are in flight but Bachs isn't configured, so they can't be followed")
  for (const t of client ? active : []) {
    const action = pollAction(t, now)
    try {
      if (action === "skip") continue
      if (action === "review") {
        await toReview(t)
        continue
      }
      if (action === "reconcile") {
        // Never a new key: look the payout up by its reference first, and only send it again
        // (same reference, same Idempotency-Key) when Bachs has none.
        const found = await client!.payoutByReference(t.reference)
        if (found) await applyPayout(t.id, found, { notifyBrand: true })
        else await sendTopup(t, { notifyBrand: true })
        continue
      }
      const p = t.payoutId ? await client!.payout(t.payoutId) : await client!.payoutByReference(t.reference)
      const after = p ? await applyPayout(t.id, p, { notifyBrand: true }) : null
      if (action === "slow" && (!after || after.status === "pending" || after.status === "processing")) {
        if (await returnToBrand(t.shipmentId, FUNDING_FAILED.slow)) await tellBrand(t.shipmentId)
        await alertFinance("payout slow", t, `Bachs hasn't finished ${t.reference} after 6 hours.`)
      }
    } catch (e) {
      await d.update(courierTopups).set({ lastCheckedAt: new Date() }).where(eq(courierTopups.id, t.id))
      log.warn(`[yard] courier top-ups: couldn't check ${t.reference}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  funded = await fundedQuery()
  let booked = 0
  if (funded.length) {
    let wallet = await readCourierWallet()
    for (const { t, s } of funded) {
      if (pollAction(t, now) === "wallet_timeout") {
        if (await returnToBrand(s.id, FUNDING_FAILED.wallet_timeout)) await tellBrand(s.id)
        await alertFinance("wallet not credited", t, `${t.reference} was paid out ${t.completedAt?.toISOString() ?? ""} but the courier wallet didn't show it within 2 hours.`)
        continue
      }
      if (wallet === null || wallet < s.collectedMinor) continue
      const r = await bookFundedShipment(s.id)
      if (r.booked) {
        booked++
        wallet -= s.collectedMinor
      } else if (r.error && r.error !== "not waiting for funding") await alertFinance("pickup not booked", t, `The courier money is in the wallet, but booking failed: ${r.error}`)
    }
  }
  return { checked: active.length, booked }
}

/** After a payout completes (webhook): books the pickup straight away when the wallet already shows it; the scheduler does it otherwise. */
async function settleFunded(shipmentId: string) {
  try {
    const s = await currentShipment(shipmentId)
    if (!s || s.status !== "funding") return
    const wallet = await readCourierWallet()
    if (wallet !== null && wallet >= s.collectedMinor) await bookFundedShipment(s.id)
  } catch (e) {
    log.warn(`[yard] courier top-ups: booking ${shipmentId} after its payout failed; the scheduler retries: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/* ---------- The Bachs webhook (payout.paid, payout.failed) ---------- */

/**
 * A payout.* event: the top-up it names (by reference, else payout id) is checked with the Bachs
 * API (the body is the trigger, not the truth: payout.failed isn't even documented) and the
 * answer applied. Not one of Yard's top-ups: ignored. Bachs not answering throws (the event is
 * retried).
 */
export async function applyPayoutWebhook(type: string, data: unknown): Promise<{ matched: boolean; note: string }> {
  const keys = payoutWebhookKeys(data)
  if (!keys.reference && !keys.payoutId) return { matched: false, note: `${type} without a reference or payout id` }
  const d = await db()
  const conds = [keys.reference ? eq(courierTopups.reference, keys.reference) : null, keys.payoutId ? eq(courierTopups.payoutId, keys.payoutId) : null].filter((c): c is NonNullable<typeof c> => !!c)
  const [t] = await d.select().from(courierTopups).where(or(...conds)).limit(1)
  if (!t) return { matched: false, note: `${type}: not a Yard courier top-up` }
  const client = configuredBachsPayouts()
  if (!client) throw new Error("Bachs isn't the payment provider on this deployment, so this payout can't be checked with Bachs")
  const id = t.payoutId ?? keys.payoutId
  const p = id ? await client.payout(id) : await client.payoutByReference(t.reference)
  if (!p) throw new Error(`Bachs lists no payout for ${t.reference} yet; waiting for the next delivery`)
  if (p.reference && p.reference !== t.reference) return { matched: false, note: `${type}: payout ${p.id} has another reference` }
  const after = await applyPayout(t.id, p, { notifyBrand: true })
  if (after?.status === "completed") await settleFunded(t.shipmentId)
  return { matched: true, note: `courier top-up ${t.reference}: ${after?.status ?? p.status}` }
}

/* ---------- 3. Admin › Delivery › Courier wallet top-ups (Owner and Finance) ---------- */

let banksCache: { at: number; banks: BachsBank[] } | null = null

export async function adminCourierTopups(actor: AdminActor): Promise<AdminCourierTopupsDto> {
  assertAdminFinance(actor)
  const cfg = courierConfig()
  const settings = await topupSettings()
  const d = await db()
  const day = topupDay(Date.now())
  const [used] = await d
    .select({ n: sql<number>`coalesce(sum(${courierTopups.amountMinor}), 0)::bigint`.mapWith(Number) })
    .from(courierTopups)
    .where(and(eq(courierTopups.day, day), ne(courierTopups.status, "failed")))
  const rows = await d
    .select({ t: courierTopups, reference: orderRefs.reference, brand: brands.name, shipmentStatus: courierShipments.status })
    .from(courierTopups)
    .innerJoin(orderRefs, eq(orderRefs.id, courierTopups.orderRefId))
    .innerJoin(brands, eq(brands.id, courierTopups.brandId))
    .innerJoin(courierShipments, eq(courierShipments.id, courierTopups.shipmentId))
    .orderBy(desc(courierTopups.createdAt))
    .limit(50)
  const reason = unavailableReason()
  return {
    available: !reason,
    unavailableReason: reason,
    enabled: !!settings?.enabled,
    destination: settings?.destinationId ? { bankName: settings.bankName, accountLast4: settings.accountLast4, accountName: settings.accountName } : null,
    currency: cfg.currency,
    dailyMaxMinor: cfg.topupDailyMaxMinor,
    todayUsedMinor: used?.n ?? 0,
    feeMinor: BACHS_PAYOUT_FEE_MINOR,
    handlingMinor: cfg.handlingMinor,
    absorbCapMinor: cfg.absorbCapMinor,
    updatedAt: settings?.updatedAt.toISOString() ?? null,
    topups: rows.map(({ t, reference, brand, shipmentStatus }) => ({
      id: t.id,
      reference: t.reference,
      orderId: t.orderRefId,
      orderReference: reference,
      brand,
      amountMinor: t.amountMinor,
      feeMinor: t.feeMinor,
      currency: t.currency,
      status: t.status,
      shipmentStatus,
      payoutId: t.payoutId,
      failureReason: t.failureReason,
      createdAt: t.createdAt.toISOString(),
      completedAt: t.completedAt?.toISOString() ?? null,
    })),
  }
}

function payoutsOrRefuse() {
  const client = configuredBachsPayouts()
  if (!client) throw notConfigured("Payments aren't taken with Bachs on this deployment, so courier wallet top-ups can't be set up.")
  return client
}

/** The banks Bachs pays out to in Nigeria (cached an hour per process). */
export async function adminTopupBanks(actor: AdminActor): Promise<CourierTopupBanksDto> {
  assertAdminFinance(actor)
  const client = payoutsOrRefuse()
  if (!banksCache || Date.now() - banksCache.at > 3600_000) {
    try {
      banksCache = { at: Date.now(), banks: await client.banks("NG") }
    } catch (e) {
      log.warn(`[yard] courier top-ups: Bachs banks list failed: ${e instanceof Error ? e.message : String(e)}`)
      throw notConfigured("Bachs didn't return its list of banks. Try again in a moment.")
    }
  }
  return { banks: banksCache.banks }
}

const bankNameFor = (code: string | null) => (code ? (banksCache?.banks.find((b) => b.code === code)?.name ?? null) : null)

/**
 * Checks the courier wallet's funding account with Bachs: creates the payout destination and shows
 * the account name Bachs resolved, for the admin to confirm. Nothing is saved until they do.
 */
export async function resolveTopupDestination(actor: AdminActor, body: CourierTopupDestinationBody, ipHash: string | null): Promise<CourierTopupDestinationDto> {
  assertAdminFinance(actor)
  await assertRecentReauth(actor)
  const client = payoutsOrRefuse()
  let dest
  try {
    dest = await client.createDestination({ bankCode: body.bankCode, accountNumber: body.accountNumber })
  } catch (e) {
    if (e instanceof ProviderError && e.definitive) throw badRequest({ accountNumber: `Bachs couldn't use this account (${e.message.replace(/^Bachs [A-Z]+ \S+: /, "").slice(0, 120)}). Check the bank and the number.` })
    throw notConfigured("Bachs didn't answer. Try again in a moment.")
  }
  await writeAudit({
    actor: { kind: "admin", id: actor.userId, name: actor.name, role: actor.role },
    action: "courier.topup_destination_checked",
    target: "Courier wallet funding account",
    subjectType: "courier_topup_settings",
    subjectId: SETTINGS_ID,
    ipHash,
    meta: { destinationId: dest.id, bankCode: body.bankCode, accountLast4: body.accountNumber.slice(-4), usable: dest.usable },
  })
  return { destinationId: dest.id, accountName: dest.accountName, bankName: dest.bankName ?? bankNameFor(dest.bankCode ?? body.bankCode), accountLast4: dest.accountLast4 ?? body.accountNumber.slice(-4), usable: dest.usable }
}

/** Saves the confirmed funding account (read back from Bachs, never from the browser) and/or the on/off switch. */
export async function saveTopupSettings(actor: AdminActor, body: CourierTopupSettingsBody, ipHash: string | null): Promise<AdminCourierTopupsDto> {
  assertAdminFinance(actor)
  await assertRecentReauth(actor)
  const current = await topupSettings()
  const patch: Partial<typeof courierTopupSettings.$inferInsert> = {}
  if (body.destinationId) {
    const client = payoutsOrRefuse()
    let dest
    try {
      dest = await client.destination(body.destinationId)
    } catch (e) {
      if (e instanceof ProviderError && e.definitive) throw badRequest({ destinationId: "Bachs doesn't know this account any more. Check it again." })
      throw notConfigured("Bachs didn't answer. Try again in a moment.")
    }
    if (!dest.usable) throw badRequest({ destinationId: "Bachs says this account can't receive payouts yet. Check the bank and the number." })
    if (dest.currency && dest.currency !== "NGN") throw badRequest({ destinationId: "This account isn't an NGN account." })
    Object.assign(patch, { destinationId: dest.id, bankCode: dest.bankCode, bankName: dest.bankName ?? bankNameFor(dest.bankCode), accountLast4: dest.accountLast4, accountName: dest.accountName })
  }
  if (body.enabled !== undefined) {
    if (body.enabled) {
      const reason = unavailableReason()
      if (reason) throw rule(reason)
      if (!(patch.destinationId ?? current?.destinationId)) throw badRequest({ enabled: "Add the courier wallet's funding account first." })
    }
    patch.enabled = body.enabled
  }
  const now = new Date()
  const d = await db()
  await d
    .insert(courierTopupSettings)
    .values({ id: SETTINGS_ID, enabled: false, ...patch, updatedBy: actor.userId, updatedAt: now })
    .onConflictDoUpdate({ target: courierTopupSettings.id, set: { ...patch, updatedBy: actor.userId, updatedAt: now } })
  await writeAudit({
    actor: { kind: "admin", id: actor.userId, name: actor.name, role: actor.role },
    action: "courier.topup_settings_saved",
    target: "Courier wallet top-ups",
    subjectType: "courier_topup_settings",
    subjectId: SETTINGS_ID,
    ipHash,
    meta: { ...(body.enabled !== undefined ? { enabled: body.enabled } : {}), ...(patch.destinationId ? { destinationId: patch.destinationId, bankName: patch.bankName, accountLast4: patch.accountLast4 } : {}) },
  })
  return adminCourierTopups(actor)
}
