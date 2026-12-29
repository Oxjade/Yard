import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * Shopper notifications for orders (docs/APP.md › Push notifications › Orders): order confirmed,
 * cancelled by the brand / Yard / the system, refund sent. Each is an in-app notification (and so
 * a push to the shopper's phones) written beside the order email, under the email's dedupe key,
 * so one event is one notification however often its path runs again. Through the real
 * "server-only" modules (PAYMENTS applyCharge with the stub provider, ORDERS cancel and refunds,
 * the ledger), in a child under the react-server condition on a throwaway database.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.ORDER_NOTIFICATIONS_CHILD

type Note = { key: string; category: string; title: string; body: string; href: string | null; read: boolean }
type ChildResult = {
  orders: { single: string; singleRef: string; multi: string[]; unpaidAdmin: string; unpaidAdminRef: string; unpaidSystem: string; unpaidSystemRef: string }
  refunds: { cancel: string; shopperCancel: string; goodwill: string; webhook: string; dispute: string }
  notes: Note[]
  /** Notification keys that have an email in the outbox under the same dedupe key. */
  emailed: string[]
  emailOnly: string[]
  replays: { charge: string | undefined; cancelAgain: boolean; sweep: string | null; goodwillDuplicate: boolean; webhookChanged: boolean; markPaidAgain: number }
  unreadAfterReplays: string[]
  /** What brands and admins got: "recipient key" each. */
  others: string[]
}

if (!CHILD) {
  describe("shopper notifications for orders (real server modules)", () => {
    let r: ChildResult
    const one = (key: string) => {
      const found = r.notes.filter((n) => n.key === key)
      assert.equal(found.length, 1, `exactly one notification for ${key} (got ${found.length})`)
      return found[0]
    }

    before(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-order-notes-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, ORDER_NOTIFICATIONS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
          encoding: "utf8",
          timeout: 240_000,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("{")).pop()
        assert.ok(line, `child printed no result:\n${out.slice(-2000)}`)
        r = JSON.parse(line) as ChildResult
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it("a paid single-brand checkout: Order confirmed, the total and the brand, opening the order", () => {
      const n = one("order-confirmation:co_on_1")
      assert.deepEqual(
        { category: n.category, title: n.title, body: n.body, href: n.href },
        { category: "order_update", title: "Order confirmed ✓", body: "₦25,000 from Danfo Studio. We'll tell you when it ships.", href: `/you/orders/${r.orders.single}` },
      )
    })

    it("a paid checkout across brands: one notification, the brand count, opening the orders list (as the email)", () => {
      const n = one("order-confirmation:co_on_2")
      assert.equal(n.title, "Order confirmed ✓")
      assert.equal(n.body, "₦25,000 from 2 brands. We'll tell you as each one ships.")
      assert.equal(n.href, "/you/orders")
    })

    it("cancelled by the brand: the reference and its reason; the full refund that follows is its own notification", () => {
      const c = one(`order-cancelled:${r.orders.single}`)
      assert.deepEqual(
        { category: c.category, title: c.title, body: c.body, href: c.href },
        { category: "order_update", title: `Order ${r.orders.singleRef} was cancelled`, body: "Reason: Out of stock in your size.", href: `/you/orders/${r.orders.single}` },
      )
      const f = one(`order-refund:${r.refunds.cancel}`)
      assert.deepEqual(
        { category: f.category, title: f.title, body: f.body, href: f.href },
        { category: "order_update", title: "Refund sent: ₦25,000", body: "It's on its way back to your card.", href: `/you/orders/${r.orders.single}` },
      )
    })

    it("cancelled by Yard: a long reason is cut at a word; by the system without a reason: the order page", () => {
      const a = one(`order-cancelled:${r.orders.unpaidAdmin}`)
      assert.equal(a.title, `Order ${r.orders.unpaidAdminRef} was cancelled`)
      assert.equal(a.body, "Reason: We couldn't confirm the delivery address you gave, so this order was stopped…")
      assert.ok(a.title.length <= 60)
      const s = one(`order-cancelled:${r.orders.unpaidSystem}`)
      assert.equal(s.title, `Order ${r.orders.unpaidSystemRef} was cancelled`)
      assert.equal(s.body, "Open your order for the details.")
      assert.ok(!r.notes.some((n) => n.key.startsWith("order-refund:") && n.href?.endsWith(r.orders.unpaidAdmin)), "nothing was paid, so no refund")
    })

    it("the shopper's own cancel: no cancellation notification (they did it), but the refund is notified", () => {
      assert.ok(!r.notes.some((n) => n.key === `order-cancelled:${r.orders.multi[0]}`))
      assert.ok(r.emailOnly.includes(`order-cancelled:${r.orders.multi[0]}`), "the email still goes")
      const f = one(`order-refund:${r.refunds.shopperCancel}`)
      assert.equal(f.title, "Refund sent: ₦10,000")
      assert.equal(f.body, "It's on its way back to your mobile money account.")
      assert.equal(f.href, `/you/orders/${r.orders.multi[0]}`)
    })

    it("refunds sent by the brand, by the provider's webhook and through a lost dispute: one each", () => {
      assert.equal(one(`order-refund:${r.refunds.goodwill}`).title, "Refund sent: ₦5,000")
      assert.equal(one(`order-refund:${r.refunds.webhook}`).title, "Refund sent: ₦3,000")
      const d = one(`order-refund:${r.refunds.dispute}`)
      assert.equal(d.title, "Refund sent: ₦7,000")
      assert.equal(d.body, "Your bank returned it to you through your payment dispute.")
      for (const id of [r.refunds.goodwill, r.refunds.webhook, r.refunds.dispute]) assert.equal(one(`order-refund:${id}`).href, `/you/orders/${r.orders.multi[1]}`)
    })

    it("every notification sits beside its email (same dedupe key) and nothing else was notified", () => {
      const keys = r.notes.map((n) => n.key).sort()
      assert.equal(keys.length, 10)
      assert.deepEqual([...r.emailed].sort(), keys, "each one has the order email with the same key")
      assert.ok(r.notes.every((n) => n.category === "order_update" && n.title.length <= 60))
    })

    it("retries don't notify again: a replayed charge, a second cancel, the refund sweep, a repeated refund key, a replayed webhook", () => {
      assert.equal(r.replays.charge, "already succeeded")
      assert.equal(r.replays.markPaidAgain, 0, "markCheckoutPaid again: nothing newly paid")
      assert.equal(r.replays.cancelAgain, true)
      assert.equal(r.replays.sweep, null)
      assert.equal(r.replays.goodwillDuplicate, true)
      assert.equal(r.replays.webhookChanged, false)
      // Everything was marked read before the replays: a second notify() would have made it unread again.
      assert.deepEqual(r.unreadAfterReplays, [])
    })

    it("each brand gets one new-order notification per paid order, and admins nothing", () => {
      const [a, b] = r.orders.multi
      assert.deepEqual([...r.others].sort(), [`b_on_a new-order:${r.orders.single}`, `b_on_a new-order:${a}`, `b_on_b new-order:${b}`].sort())
    })
  })
} else {
  async function run(): Promise<ChildResult> {
    const { and, eq, sql } = await import("drizzle-orm")
    const { db, withTx } = await import("../db")
    const { brands } = await import("../db/schema/brands")
    const { adminMembers, users } = await import("../db/schema/people")
    const { checkouts, payments } = await import("../db/schema/payments")
    const { orderRefs } = await import("../db/schema/orders")
    const { orderRefunds } = await import("../db/schema/orders-v3")
    const { notifications } = await import("../db/schema/platform")
    const { emailOutbox } = await import("../db/schema/engagement")
    const { markNotifications } = await import("../notify")
    const { applyCharge } = await import("../payments/events")
    const { createOrdersFromCheckout, markCheckoutPaid } = await import("./checkout")
    const { cancelOrder, refundCancelledPaidOrder } = await import("./cancel")
    const { SYSTEM } = await import("./core")
    const { handleRefundOutcome, issueRefund } = await import("./refunds")
    const d = await db()

    const ADA = "u_on_ada"
    await d.insert(users).values([
      { id: ADA, kind: "shopper", name: "Ada", email: "ada.on@example.test", demo: false },
      { id: "u_on_owner", kind: "brand_staff", name: "Tobi", email: "tobi.on@example.test", demo: false },
      { id: "u_on_admin", kind: "admin", name: "Funmi", email: "funmi.on@example.test", demo: false },
    ])
    await d.insert(adminMembers).values({ userId: "u_on_admin", role: "owner" })
    const brand = (id: string, name: string) => ({ id, handle: id, name, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    await d.insert(brands).values([brand("b_on_a", "Danfo Studio"), brand("b_on_b", "Kemi Knits")])
    const others = async () => (await d.select({ to: notifications.recipientId, key: notifications.eventKey }).from(notifications).where(sql`${notifications.recipientKind} <> 'shopper'`)).map((n) => `${n.to} ${n.key}`)
    const othersBefore = await others()

    let seq = 0
    /** A checkout as CHECKOUT leaves it: orders placed (ORDERS), a stub payment waiting for the charge. */
    async function checkout(groups: { brandId: string; minor: number }[]) {
      const n = ++seq
      const checkoutId = `co_on_${n}`
      const shipTo = { country: "NG", city: "Lagos" }
      const g = groups.map((x, i) => ({ brandId: x.brandId, lines: [{ variantId: `v_on_${n}_${i}`, productId: `p_on_${n}_${i}`, title: "Boxy Tee", qty: 1, unitMinor: x.minor }], shippingMinor: 0, shippingService: "standard", subtotalMinor: x.minor, totalMinor: x.minor }))
      const total = groups.reduce((s, x) => s + x.minor, 0)
      return withTx(async (tx) => {
        await tx.insert(checkouts).values({ id: checkoutId, customerId: ADA, idempotencyKey: `idem_on_${n}`, requestHash: "h", status: "pending_payment", currency: "NGN", subtotalMinor: total, shippingMinor: 0, totalMinor: total, holdKey: `hold_on_${n}`, groups: g, shipTo, expiresAt: new Date(Date.now() + 3_600_000) })
        const { orderIds } = await createOrdersFromCheckout(tx, { checkoutId, customerId: ADA, currency: "NGN", groups: g, shipTo })
        await tx.update(checkouts).set({ orderIds }).where(eq(checkouts.id, checkoutId))
        await tx.insert(payments).values({ id: `pay_on_${n}`, checkoutId, customerId: ADA, provider: "stub", reference: `ref_on_${n}`, status: "initialized", amountMinor: total, currency: "NGN" })
        return { checkoutId, orderIds, paymentRef: `ref_on_${n}`, total }
      })
    }
    const charge = (c: { paymentRef: string; total: number }, channel: string) =>
      withTx((tx) => applyCharge(tx, { reference: c.paymentRef, status: "success", providerStatus: "success", amountMinor: c.total, currency: "NGN", providerTxnId: `txn_${c.paymentRef}`, paidAt: new Date(), channel, reason: null, raw: {} }))
    const refOf = async (id: string) => (await d.select({ r: orderRefs.reference }).from(orderRefs).where(eq(orderRefs.id, id)))[0].r
    const owner = { kind: "brand" as const, id: "u_on_owner", name: "Tobi", role: "owner" }

    // 1. One brand, paid by card. 2. Two brands, paid by mobile money.
    const c1 = await checkout([{ brandId: "b_on_a", minor: 2_500_000 }])
    await charge(c1, "card")
    const c2 = await checkout([
      { brandId: "b_on_a", minor: 1_000_000 },
      { brandId: "b_on_b", minor: 1_500_000 },
    ])
    await charge(c2, "mobile_money")
    const single = c1.orderIds[0]
    const [multiA, multiB] = c2.orderIds

    // 3. The brand cancels the paid order: refunded in full at once (stub provider).
    const cancelled = await withTx((tx) => cancelOrder(tx, { orderRefId: single, brandId: "b_on_a", actor: owner, reason: "Out of stock in your size", restock: false, idempotencyKey: "k_on_1" }))
    // 4. The shopper cancels their own paid order (mobile money).
    const own = await withTx((tx) => cancelOrder(tx, { orderRefId: multiA, customerId: ADA, actor: { kind: "shopper", id: ADA, name: "Ada" }, reason: "Cancelled by the shopper", restock: false, idempotencyKey: "k_on_2" }))
    // 5. A goodwill refund from the brand.
    const goodwill = await withTx((tx) => issueRefund(tx, { orderRefId: multiB, brandId: "b_on_b", amountMinor: 500_000, reason: "Sorry about the wait", kind: "goodwill", idempotencyKey: "gw_on_1", actor: owner }))
    // 6. A refund the provider settles later (webhook → handleRefundOutcome).
    await withTx((tx) => tx.insert(orderRefunds).values({ id: "orf_on_wh", orderRefId: multiB, brandId: "b_on_b", kind: "platform", status: "pending", amountMinor: 300_000, currency: "NGN", reason: "Platform refund", idempotencyKey: "wh_on_1", requestedByKind: "admin", requestedBy: "u_on_admin", paymentRefundId: "rf_on_wh" }))
    await withTx((tx) => handleRefundOutcome(tx, { refundId: "rf_on_wh", status: "succeeded" }))
    // 7. A lost dispute: the provider already took the rest back.
    const dispute = await withTx((tx) => issueRefund(tx, { orderRefId: multiB, amountMinor: 700_000, reason: "Payment dispute lost", kind: "dispute", idempotencyKey: "dsp_on_1", actor: { kind: "provider", id: null }, providerTaken: true }))
    // 8. Unpaid orders cancelled by Yard (a long reason) and by the system (no reason).
    const c3 = await checkout([{ brandId: "b_on_b", minor: 700_000 }])
    const c4 = await checkout([{ brandId: "b_on_a", minor: 900_000 }])
    const longReason = "We couldn't confirm the delivery address you gave, so this order was stopped before the brand packed anything for it."
    await withTx((tx) => cancelOrder(tx, { orderRefId: c3.orderIds[0], actor: { kind: "admin", id: "u_on_admin", name: "Funmi", role: "owner" }, reason: longReason, restock: true, idempotencyKey: "k_on_3" }))
    await withTx((tx) => cancelOrder(tx, { orderRefId: c4.orderIds[0], actor: SYSTEM, reason: "", restock: true, idempotencyKey: "k_on_4" }))

    // Everything read, then every path again.
    await withTx(() => markNotifications({ kind: "shopper", id: ADA }, { all: true }))
    const replayCharge = await charge(c1, "card")
    const mineCount = async () => (await d.select({ n: sql<number>`count(*)::int` }).from(notifications).where(eq(notifications.recipientId, ADA)))[0].n
    const beforePaidAgain = await mineCount()
    await withTx((tx) => markCheckoutPaid(tx, { checkoutId: c1.checkoutId, paymentId: "pay_on_1", paidAt: new Date() }))
    const markPaidAgain = (await mineCount()) - beforePaidAgain
    const again = await withTx((tx) => cancelOrder(tx, { orderRefId: single, brandId: "b_on_a", actor: owner, reason: "Out of stock in your size", restock: false, idempotencyKey: "k_on_1b" }))
    const sweep = await withTx((tx) => refundCancelledPaidOrder(tx, single))
    const goodwillAgain = await withTx((tx) => issueRefund(tx, { orderRefId: multiB, brandId: "b_on_b", amountMinor: 500_000, reason: "Sorry about the wait", kind: "goodwill", idempotencyKey: "gw_on_1", actor: owner }))
    const webhookAgain = await withTx((tx) => handleRefundOutcome(tx, { refundId: "rf_on_wh", status: "succeeded" }))

    const rows = await d
      .select()
      .from(notifications)
      .where(and(eq(notifications.recipientKind, "shopper"), eq(notifications.recipientId, ADA)))
      .orderBy(notifications.createdAt)
    const notes = rows.map((n) => ({ key: n.eventKey, category: n.category, title: n.title, body: n.body, href: n.href, read: !!n.readAt }))
    const keys = notes.map((n) => n.key)
    const mail = await d.select({ key: emailOutbox.dedupeKey }).from(emailOutbox).where(eq(emailOutbox.toEmail, "ada.on@example.test"))
    const mailKeys = mail.map((m) => m.key)

    return {
      orders: { single, singleRef: await refOf(single), multi: [multiA, multiB], unpaidAdmin: c3.orderIds[0], unpaidAdminRef: await refOf(c3.orderIds[0]), unpaidSystem: c4.orderIds[0], unpaidSystemRef: await refOf(c4.orderIds[0]) },
      refunds: { cancel: cancelled.refundId ?? "", shopperCancel: own.refundId ?? "", goodwill: goodwill.refund.id, webhook: "orf_on_wh", dispute: dispute.refund.id },
      notes,
      emailed: keys.filter((k) => mailKeys.includes(k)),
      emailOnly: mailKeys.filter((k) => !keys.includes(k)),
      replays: { charge: replayCharge.note, cancelAgain: again.alreadyCancelled, sweep, goodwillDuplicate: goodwillAgain.duplicate, webhookChanged: webhookAgain.changed, markPaidAgain },
      unreadAfterReplays: notes.filter((n) => !n.read).map((n) => n.key),
      others: (await others()).filter((x) => !othersBefore.includes(x)),
    }
  }
  run().then(
    (r) => {
      process.stdout.write(`${JSON.stringify(r)}\n`)
      process.exit(0)
    },
    (e) => {
      process.stderr.write(`${String(e?.stack ?? e)}\n${e?.cause ? String(e.cause) : ""}`)
      process.exit(1)
    },
  )
}
