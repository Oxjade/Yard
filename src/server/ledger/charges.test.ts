import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * The shopper charges in the ledger (src/lib/charges.ts): VAT goes to vat_payable and the buyer
 * service fee to platform_service_fees, never to the brand; commission is on the brand's part only;
 * a partial refund returns the items plus their VAT (the fee stays); a full refund returns all of it.
 * On a real in-memory database with every migration, in a child under the react-server condition
 * because the ledger is server-only (as src/server/shipping/courier.test.ts does).
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.CHARGES_LEDGER_CHILD

if (!CHILD) {
  describe("ledger: VAT and the service fee are Yard's, never the brand's (real database)", () => {
    it("books VAT and the fee apart from the brand, refunds them as the rules say, and always balances", () => {
      const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
        env: { ...process.env, CHARGES_LEDGER_CHILD: "1", NODE_ENV: "test", NODE_TEST_CONTEXT: "" },
        encoding: "utf8",
        timeout: 120_000,
      })
      const line = out.split("\n").find((l) => l.startsWith("RESULT "))
      assert.ok(line, `child printed no result:\n${out.slice(-2000)}`)
      const r = JSON.parse(line.slice(7))
      // ₦25,000 of items + ₦3,000 of the brand's own delivery + ₦500 service fee + ₦1,912.50 VAT.
      assert.equal(r.afterCapture.clearing, 3_041_250, "the whole charge is at the payment provider")
      assert.equal(r.afterCapture.vat, 191_250)
      assert.equal(r.afterCapture.fees, 50_000)
      assert.equal(r.afterCapture.commission, 140_000, "5% of items + the brand's delivery (₦28,000), not of VAT or the fee")
      assert.equal(r.afterCapture.brandOwed, 2_660_000, "brand: ₦28,000 less commission; no VAT, no fee")
      assert.equal(r.orderMoney.vatMinor, 191_250)
      assert.equal(r.orderMoney.serviceFeeMinor, 50_000)

      // Return of ₦10,000 of items: ₦10,000 + ₦750 VAT on them back; the fee is kept.
      assert.equal(r.afterPartial.vat, 191_250 - 75_000)
      assert.equal(r.afterPartial.fees, 50_000, "no service fee back on a partial refund")
      assert.equal(r.afterPartial.commission, 140_000 - 50_000, "commission back pro rata on the items")
      assert.equal(r.afterPartial.brandOwed, 2_660_000 - 950_000)
      assert.equal(r.afterPartial.clearing, 3_041_250 - 1_075_000)

      // The rest, in full: everything goes back, VAT and the fee included.
      assert.deepEqual(r.afterFull, { clearing: 0, vat: 0, fees: 0, commission: 0, brandOwed: 0, status: "refunded" })
      assert.equal(r.overRefund, true, "never more than was paid")

      // A goodwill refund with no VAT part takes the brand's part first, then shipping, then VAT, then the fee.
      assert.deepEqual(r.goodwill, { vat: 0, fees: 10_000, brandOwed: 0 })
      assert.equal(r.balanced, true, "every transaction balances")
    })
  })
}

async function ledgerChild() {
  const path = await import("node:path")
  const { PGlite } = await import("@electric-sql/pglite")
  const { drizzle } = await import("drizzle-orm/pglite")
  const { migrate } = await import("drizzle-orm/pglite/migrator")
  const { and, eq, sql } = await import("drizzle-orm")
  const { brands } = await import("../db/schema/brands")
  const { ledgerAccounts, ledgerBrandSettings, ledgerOrderMoney } = await import("../db/schema/ledger")
  const { postPaymentCaptured, postRefund } = await import("./postings")

  const pg = new PGlite()
  const d = drizzle(pg)
  await migrate(d, { migrationsFolder: path.join(process.cwd(), "drizzle") })
  await d.insert(brands).values({ id: "b_ls", handle: "ls", name: "Lagos Static", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
  await d.insert(ledgerBrandSettings).values({ brandId: "b_ls", commissionBpsOverride: 500, tierOverride: "trusted" })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the ledger takes the app's Tx; a PGlite transaction has the same query API
  const tx = <T>(fn: (t: any) => Promise<T>) => d.transaction((t) => fn(t))
  const bal = async (ownerKind: "brand" | "platform", kinds: string[]) => {
    const rows = await d.select({ kind: ledgerAccounts.kind, b: ledgerAccounts.balanceMinor }).from(ledgerAccounts).where(and(eq(ledgerAccounts.ownerKind, ownerKind), eq(ledgerAccounts.currency, "NGN")))
    return rows.filter((r) => kinds.includes(r.kind)).reduce((s, r) => s + r.b, 0)
  }
  const snapshot = async () => ({
    clearing: await bal("platform", ["provider_clearing"]),
    vat: await bal("platform", ["vat_payable"]),
    fees: await bal("platform", ["platform_service_fees"]),
    commission: await bal("platform", ["platform_commission"]),
    brandOwed: await bal("brand", ["brand_pending", "brand_available", "brand_reserve", "brand_payout_hold"]),
  })

  await tx((t) => postPaymentCaptured(t, { paymentId: "pay_1", orderId: "or_1", brandId: "b_ls", currency: "NGN", grossMinor: 3_041_250, vatMinor: 191_250, serviceFeeMinor: 50_000 }))
  const afterCapture = await snapshot()
  const [orderMoney] = await d.select().from(ledgerOrderMoney).where(eq(ledgerOrderMoney.orderId, "or_1"))

  await tx((t) => postRefund(t, { refundId: "rf_1", orderId: "or_1", brandId: "b_ls", currency: "NGN", amountMinor: 1_075_000, vatMinor: 75_000 }))
  const afterPartial = await snapshot()
  let overRefund = false
  try {
    await tx((t) => postRefund(t, { refundId: "rf_x", orderId: "or_1", brandId: "b_ls", currency: "NGN", amountMinor: 1_966_251 }))
  } catch {
    overRefund = true
  }
  await tx((t) => postRefund(t, { refundId: "rf_2", orderId: "or_1", brandId: "b_ls", currency: "NGN", amountMinor: 1_966_250 }))
  const [om1] = await d.select().from(ledgerOrderMoney).where(eq(ledgerOrderMoney.orderId, "or_1"))
  const afterFull = { ...(await snapshot()), status: om1.status }

  // Order 2 (₦1,000 items, ₦100 fee, ₦82.50 VAT): a goodwill refund of all but ₦100, with no VAT
  // part given, takes the brand's ₦1,000 (less its commission), then the VAT, and leaves the fee.
  await tx((t) => postPaymentCaptured(t, { paymentId: "pay_2", orderId: "or_2", brandId: "b_ls", currency: "NGN", grossMinor: 118_250, vatMinor: 8_250, serviceFeeMinor: 10_000 }))
  await tx((t) => postRefund(t, { refundId: "rf_3", orderId: "or_2", brandId: "b_ls", currency: "NGN", amountMinor: 108_250 }))
  const g = await snapshot()
  const goodwill = { vat: g.vat, fees: g.fees, brandOwed: g.brandOwed }

  const sums = await d.execute(sql`select t.id, sum(case when e.direction = 'debit' then e.amount_minor else 0 end) as dr, sum(case when e.direction = 'credit' then e.amount_minor else 0 end) as cr from ledger_transactions t join ledger_entries e on e.transaction_id = t.id group by t.id`)
  const balanced = (sums.rows as { dr: string | number; cr: string | number }[]).every((x) => Number(x.dr) === Number(x.cr))
  await pg.close()
  return { afterCapture, orderMoney, afterPartial, afterFull, overRefund, goodwill, balanced }
}

if (CHILD) {
  ledgerChild().then(
    (r) => process.stdout.write(`RESULT ${JSON.stringify(r)}\n`),
    (e) => {
      process.stderr.write(String(e?.stack ?? e))
      process.exit(1)
    },
  )
}
