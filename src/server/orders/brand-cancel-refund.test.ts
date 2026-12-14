import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * A brand cancelling a paid order refunds the customer, so the Studio route checks the refund role
 * and re-auth first (src/app/api/studio/orders/[id]/cancel/route.ts). It decides that from a read
 * before the transaction: if the payment lands in between, cancelOrder (refundChecked: false) must
 * refuse rather than refund unchecked. Through the real "server-only" modules (PAYMENTS applyCharge
 * with the stub provider, ORDERS cancel), in a child under the react-server condition on a
 * throwaway database.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.BRAND_CANCEL_REFUND_CHILD

type ChildResult = {
  paidUnchecked: { status: number | null; code: string | null; cancelled: boolean; refunds: number }
  paidChecked: { refunded: boolean; cancelled: boolean }
  unpaidUnchecked: { cancelled: boolean; refundId: string | null }
}

if (!CHILD) {
  describe("brand cancel of an order paid mid-request (real server modules)", () => {
    let r: ChildResult
    before(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-brand-cancel-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, BRAND_CANCEL_REFUND_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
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

    it("paid, but the route didn't run the refund checks: 409, nothing cancelled or refunded", () => {
      assert.deepEqual(r.paidUnchecked, { status: 409, code: "conflict", cancelled: false, refunds: 0 })
    })
    it("paid, with the checks run: cancelled and refunded as before", () => {
      assert.deepEqual(r.paidChecked, { refunded: true, cancelled: true })
    })
    it("unpaid: any fulfilment member may cancel, nothing is refunded", () => {
      assert.deepEqual(r.unpaidUnchecked, { cancelled: true, refundId: null })
    })
  })
} else {
  async function run(): Promise<ChildResult> {
    const { eq, sql } = await import("drizzle-orm")
    const { db, withTx } = await import("../db")
    const { brands } = await import("../db/schema/brands")
    const { users } = await import("../db/schema/people")
    const { checkouts, payments } = await import("../db/schema/payments")
    const { orderRefunds, orderStates } = await import("../db/schema/orders-v3")
    const { HttpError } = await import("../http/errors")
    const { applyCharge } = await import("../payments/events")
    const { createOrdersFromCheckout } = await import("./checkout")
    const { cancelOrder } = await import("./cancel")
    const d = await db()

    const ADA = "u_bc_ada"
    await d.insert(users).values([
      { id: ADA, kind: "shopper", name: "Ada", email: "ada.bc@example.test", demo: false },
      { id: "u_bc_staff", kind: "brand_staff", name: "Sola", email: "sola.bc@example.test", demo: false },
    ])
    await d.insert(brands).values({ id: "b_bc", handle: "b_bc", name: "Danfo Studio", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })

    let seq = 0
    async function checkout(minor: number) {
      const n = ++seq
      const checkoutId = `co_bc_${n}`
      const shipTo = { country: "NG", city: "Lagos" }
      const g = [{ brandId: "b_bc", lines: [{ variantId: `v_bc_${n}`, productId: `p_bc_${n}`, title: "Boxy Tee", qty: 1, unitMinor: minor }], shippingMinor: 0, shippingService: "standard", subtotalMinor: minor, totalMinor: minor }]
      return withTx(async (tx) => {
        await tx.insert(checkouts).values({ id: checkoutId, customerId: ADA, idempotencyKey: `idem_bc_${n}`, requestHash: "h", status: "pending_payment", currency: "NGN", subtotalMinor: minor, shippingMinor: 0, totalMinor: minor, holdKey: `hold_bc_${n}`, groups: g, shipTo, expiresAt: new Date(Date.now() + 3_600_000) })
        const { orderIds } = await createOrdersFromCheckout(tx, { checkoutId, customerId: ADA, currency: "NGN", groups: g, shipTo })
        await tx.update(checkouts).set({ orderIds }).where(eq(checkouts.id, checkoutId))
        await tx.insert(payments).values({ id: `pay_bc_${n}`, checkoutId, customerId: ADA, provider: "stub", reference: `ref_bc_${n}`, status: "initialized", amountMinor: minor, currency: "NGN" })
        return { orderId: orderIds[0], paymentRef: `ref_bc_${n}`, total: minor }
      })
    }
    const charge = (c: { paymentRef: string; total: number }) =>
      withTx((tx) => applyCharge(tx, { reference: c.paymentRef, status: "success", providerStatus: "success", amountMinor: c.total, currency: "NGN", providerTxnId: `txn_${c.paymentRef}`, paidAt: new Date(), channel: "card", reason: null, raw: {} }))
    const staff = { kind: "brand" as const, id: "u_bc_staff", name: "Sola", role: "fulfilment" }
    const cancelledOf = async (orderId: string) => (await d.select({ f: orderStates.fulfilmentStatus }).from(orderStates).where(eq(orderStates.orderRefId, orderId)))[0]?.f === "cancelled"
    const refundsOf = async (orderId: string) => (await d.select({ n: sql<number>`count(*)::int` }).from(orderRefunds).where(eq(orderRefunds.orderRefId, orderId)))[0].n

    // 1. The route read the order unpaid (no checks), then the payment landed.
    const a = await checkout(2_500_000)
    await charge(a)
    let status: number | null = null
    let code: string | null = null
    try {
      await withTx((tx) => cancelOrder(tx, { orderRefId: a.orderId, brandId: "b_bc", actor: staff, reason: "Out of stock", restock: false, idempotencyKey: "k_bc_1", refundChecked: false }))
    } catch (e) {
      if (!(e instanceof HttpError)) throw e
      status = e.status
      code = e.code
    }
    const paidUnchecked = { status, code, cancelled: await cancelledOf(a.orderId), refunds: await refundsOf(a.orderId) }

    // 2. The retry: the route saw it paid and ran the checks.
    const retried = await withTx((tx) => cancelOrder(tx, { orderRefId: a.orderId, brandId: "b_bc", actor: { ...staff, role: "owner" }, reason: "Out of stock", restock: false, idempotencyKey: "k_bc_2", refundChecked: true }))
    const paidChecked = { refunded: !!retried.refundId, cancelled: await cancelledOf(a.orderId) }

    // 3. Unpaid: nothing to refund, nothing to check.
    const b = await checkout(900_000)
    const unpaid = await withTx((tx) => cancelOrder(tx, { orderRefId: b.orderId, brandId: "b_bc", actor: staff, reason: "Out of stock", restock: true, idempotencyKey: "k_bc_3", refundChecked: false }))
    const unpaidUnchecked = { cancelled: await cancelledOf(b.orderId), refundId: unpaid.refundId }

    return { paidUnchecked, paidChecked, unpaidUnchecked }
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
