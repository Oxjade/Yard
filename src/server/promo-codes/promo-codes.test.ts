import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * Promo codes end to end (docs/APP.md › Promo codes), through the real "server-only" modules:
 * PAYMENTS startCheckout with the stub provider, ORDERS, the ledger, cancel, returns, expiry, the
 * preview and Studio. In a child under the react-server condition on a throwaway database. The
 * money rule is checked on every order: sum(qty × unit − line discount) = subtotal, and
 * subtotal + delivery + VAT + service fee = total. VAT is switched on here (YARD_VAT_BPS), so its share is proved too.
 *
 * PGlite runs one transaction at a time. To run the same scenarios (the race for the last use
 * above all) with real concurrent transactions, name an empty, migrated Postgres database the
 * test may fill:
 *   YARD_PROMO_TEST_DATABASE_URL=postgres://… npx tsx --test src/server/promo-codes/promo-codes.test.ts
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.PROMO_CODES_CHILD

const TITLES = [
  "a request with no codes (an older app) is priced and stored as before",
  "one code: the pieces, the service fee, VAT, the ledger and Yard's commission are all on the lower price",
  "the receipt email shows Subtotal before the code, then the discount",
  "the order views carry the discount and the code",
  "a total that leaves the discount out is refused, and nothing is created",
  "cancelling the paid order gives back everything, and the use",
  "one piece returned at a time: together exactly what was paid",
  "everything returned at once gives back the whole total",
  "a fixed amount bigger than the pieces takes 90% of them",
  "free delivery is judged on the price before the code",
  "a checkout that expires gives its use back; a payment that lands after that doesn't take it again",
  "a payment that fails gives its use back",
  "a newer checkout replaces the older one and takes its use over",
  "a retry with the same key is the same checkout and one use; other codes are refused",
  "two buyers, one use left: one gets it, the other is told, nothing is held for them",
  "once per customer",
  "a payment being checked keeps its code: the last use, and once per customer",
  "two shops with a code each in one checkout",
  "cancelling one shop's order before payment gives only its use back",
  "a code for a collection and one for a product",
  "two codes for one shop: the one that saves more counts, at preview and at checkout",
  "refused codes: the words at preview, 409 and nothing created at checkout",
  "a price in another currency",
  "Studio: make, list, change, pause and delete",
  "Studio: only the shop's owners and admins change codes, and only their own shop's",
  "Studio: what a used code can't change",
  "Overview and Analytics count what was paid",
] as const
type Title = (typeof TITLES)[number]

if (!CHILD) {
  describe("promo codes (real server modules)", () => {
    let results: Record<string, string | null> = {}
    before(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-promo-codes-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, PROMO_CODES_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: process.env.YARD_PROMO_TEST_DATABASE_URL ?? "", YARD_PAYMENTS: "stub", YARD_SHIPPING_PROVIDER: "off", YARD_VAT_BPS: "750", YARD_BUYER_FEE_BPS: "200", YARD_BUYER_FEE_MIN_MINOR: "10000", YARD_BUYER_FEE_MAX_MINOR: "250000", YARD_DELIVERY_COUNTRIES: "NG" },
          encoding: "utf8",
          timeout: 300_000,
          maxBuffer: 32 * 1024 * 1024,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("RESULT ")).pop()
        assert.ok(line, `child printed no result:\n${out.slice(-3000)}`)
        results = JSON.parse(line.slice(7))
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
    for (const title of TITLES) it(title, () => assert.equal(title in results ? results[title] : "didn't run", null))
  })
}

async function run(): Promise<Record<string, string | null>> {
  const { and, desc, eq, inArray, sql } = await import("drizzle-orm")
  const { db, withTx } = await import("../db")
  const { brandMembers, brands } = await import("../db/schema/brands")
  const { catalogCategories, catalogCollectionProducts, catalogCollections, catalogProducts, catalogVariants } = await import("../db/schema/catalog")
  const { emailOutbox } = await import("../db/schema/engagement")
  const { ledgerAccounts, ledgerBrandSettings, ledgerEntries, ledgerTransactions } = await import("../db/schema/ledger")
  const { orderRefs } = await import("../db/schema/orders")
  const { orderLines, orderRefunds, orderReturnLines, orderReturns, orderStates } = await import("../db/schema/orders-v3")
  const { cartLines, carts, checkouts, payments } = await import("../db/schema/payments")
  const { users } = await import("../db/schema/people")
  const { auditLog } = await import("../db/schema/platform")
  const { promoUses } = await import("../db/schema/promo-codes")
  const { shippingMethods, shippingProfiles, shippingRates, shippingZones } = await import("../db/schema/shipping")
  const { promotionCreateBody, promotionUpdateBody } = await import("@/lib/api/contracts/promotions")
  const { dateIn, shiftDate } = await import("@/lib/data/zones")
  const { convert } = await import("@/lib/money")
  const { promoDay } = await import("@/lib/promos")
  const { computeCharges } = await import("@/lib/charges")
  const { chargesConfig } = await import("../payments/config")
  const { simulateStubExpiry, simulateStubPayment, startCheckout } = await import("../payments/checkout")
  const { applyCharge } = await import("../payments/events")
  const { cancelOrder } = await import("../orders/cancel")
  const { receiveReturn } = await import("../orders/returns")
  const { checkoutOrders, orderDetail } = await import("../orders/views")
  const { studioOverview } = await import("../orders/overview")
  const { studioAnalytics } = await import("../analytics")
  const { renderEmail } = await import("../email/templates")
  const { HttpError } = await import("../http/errors")
  const { sha256hex } = await import("../security/crypto")
  const { previewPromoCodes } = await import("./preview")
  const { createPromotion, deletePromotion, listPromotions, updatePromotion } = await import("./studio")
  type ShopperActor = import("../auth/dal").ShopperActor
  type BrandActor = import("../auth/dal").BrandActor
  type StartBody = import("../payments/checkout").StartCheckoutBody
  const { startCheckoutBody } = await import("../payments/checkout")

  const d = await db()
  const A = "b_pc_a"
  const B = "b_pc_b"
  const today = dateIn("Africa/Lagos", Date.now())

  /* ---------- Fixtures ---------- */

  await d.insert(catalogCategories).values({ slug: "streetwear", name: "Streetwear" }).onConflictDoNothing()
  await d.insert(users).values({ id: "u_pc_owner", kind: "brand_staff", name: "Tobi", email: "owner@example.test", demo: false })
  for (const [id, name] of [[A, "Danfo Studio"], [B, "Kemi Knits"]] as const) {
    await d.insert(brands).values({ id, handle: id.replace(/_/g, "-"), name, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    await d.insert(brandMembers).values({ id: `bm_${id}`, brandId: id, userId: "u_pc_owner", role: "owner" })
    await d.insert(ledgerBrandSettings).values({ brandId: id, commissionBpsOverride: 500, tierOverride: "trusted" })
    // Its own rates: ₦3,000, free from ₦20,000 of pieces at the second shop.
    await d.insert(shippingProfiles).values({ brandId: id, originCountry: "NG", originCity: "Lagos", timeZone: "Africa/Lagos", handlingMin: 1, handlingMax: 2, currency: "NGN" })
    await d.insert(shippingZones).values({ id: `sz_${id}`, brandId: id, name: "Domestic", kind: "domestic", countries: ["NG"] })
    await d.insert(shippingMethods).values({ id: `sm_${id}`, zoneId: `sz_${id}`, brandId: id, service: "standard", label: "Standard", transitMin: 1, transitMax: 3 })
    await d.insert(shippingRates).values([{ id: `sr_${id}_0`, methodId: `sm_${id}`, minSubtotalMinor: 0, amountMinor: 300_000, currency: "NGN" }, ...(id === B ? [{ id: `sr_${id}_1`, methodId: `sm_${id}`, minSubtotalMinor: 2_000_000, amountMinor: 0, currency: "NGN" }] : [])])
  }
  const piece = async (id: string, brandId: string, priceMinor: number) => {
    await d.insert(catalogProducts).values({ id: `p_${id}`, brandId, slug: `pc-${id}`, title: `Piece ${id}`, categorySlug: "streetwear", priceMinor, currency: "NGN", status: "published", publishedAt: new Date() })
    await d.insert(catalogVariants).values({ id: `v_${id}`, productId: `p_${id}`, brandId, sku: `pc-${id}`, options: { Size: "M" }, onHand: 500 })
  }
  // Prices that don't divide evenly, so rounding has something to do.
  await piece("tee", A, 1_000_033)
  await piece("cap", A, 500_005)
  await piece("knit", B, 1_000_000)
  await d.insert(catalogCollections).values({ id: "col_caps", brandId: A, handle: "caps", name: "Caps" })
  await d.insert(catalogCollectionProducts).values({ collectionId: "col_caps", productId: "p_cap" })

  let people = 0
  async function shopper(): Promise<ShopperActor> {
    const id = `u_pc_${++people}`
    await d.insert(users).values({ id, kind: "shopper", name: "Ada", email: `${id}@example.test`, demo: false })
    return { kind: "shopper", sessionId: `s_${id}`, userId: id, name: "Ada", email: `${id}@example.test`, status: "active", createdAt: new Date(), demo: false }
  }
  async function bag(who: ShopperActor, lines: Record<string, number>) {
    await d.delete(carts).where(eq(carts.customerId, who.userId))
    await d.insert(carts).values({ id: `cart_${who.userId}`, customerId: who.userId })
    let i = 0
    for (const [id, qty] of Object.entries(lines)) await d.insert(cartLines).values({ id: `cl_${who.userId}_${i}`, cartId: `cart_${who.userId}`, variantId: `v_${id}`, qty, addedAt: new Date(Date.now() + i++) })
  }
  const member = (brandId: string, role = "owner"): BrandActor => ({ kind: "brand", sessionId: "s_owner", userId: "u_pc_owner", name: "Tobi", brandId, brand: { id: brandId, handle: brandId, name: brandId, reviewStatus: "verified", currency: "NGN", country: "NG", city: "Lagos", citySlug: "lagos", timeZone: "Africa/Lagos", claimStatus: "none", logoMediaId: null }, role: role as BrandActor["role"], permissions: [], demo: false })
  const code = (brandId: string, over: Partial<Parameters<typeof promotionCreateBody.parse>[0] & Record<string, unknown>>) => createPromotion(member(brandId), promotionCreateBody.parse({ discountType: "percentage", value: 10, startsOn: today, ...over }), null)

  let keys = 0
  const WEB = { version: 2, legacyApp: false } as Parameters<typeof startCheckout>[2]
  const body = (shops: string[], codes?: string[], over: Partial<StartBody> = {}): StartBody =>
    startCheckoutBody.parse({
      idempotencyKey: `idem-promo-${++keys}`,
      currency: "NGN",
      shipTo: { name: "Ada Obi", line1: "12 Bode Thomas Street", city: "Surulere", region: "Lagos", country: "NG", phone: "+2348011111111" },
      shipping: shops.map((brandId) => ({ brandId, service: "standard" })),
      ...(codes ? { promoCodes: codes } : {}),
      ...over,
    })
  const start = async (who: ShopperActor, shops: string[], codes?: string[], over: Partial<StartBody> = {}) => (await startCheckout(who, body(shops, codes, over), WEB)).view
  const pay = (who: ShopperActor, checkoutId: string) => simulateStubPayment(who, checkoutId, "success")
  const refusal = async (p: Promise<unknown>) =>
    p.then(
      () => assert.fail("expected a refusal"),
      (e) => {
        if (!(e instanceof HttpError)) throw e
        return { status: e.status, message: e.message, fields: e.fields ?? {} }
      },
    )
  const uses = async (checkoutId: string) => (await d.select().from(promoUses).where(eq(promoUses.checkoutId, checkoutId)).orderBy(promoUses.brandId)).map((u) => ({ code: u.code, brandId: u.brandId, status: u.status, discountMinor: u.discountMinor }))
  const statuses = async (checkoutId: string) => (await uses(checkoutId)).map((u) => u.status)
  const orderRows = (ids: string[]) => d.select().from(orderRefs).where(inArray(orderRefs.id, ids)).orderBy(orderRefs.reference)
  const linesOf = (orderId: string) => d.select().from(orderLines).where(eq(orderLines.orderRefId, orderId)).orderBy(orderLines.position)
  /** THE MONEY RULE on every order of a checkout, and on the checkout as their sum. */
  async function moneyRule(checkoutId: string) {
    const [c] = await d.select().from(checkouts).where(eq(checkouts.id, checkoutId))
    const orders = await orderRows(c.orderIds)
    const sum = (k: "subtotalMinor" | "discountMinor" | "shippingMinor" | "vatMinor" | "serviceFeeMinor" | "totalMinor") => orders.reduce((s, o) => s + o[k], 0)
    for (const k of ["subtotalMinor", "discountMinor", "shippingMinor", "vatMinor", "serviceFeeMinor", "totalMinor"] as const) assert.equal(sum(k), c[k], `checkout ${k} is the orders' sum`)
    for (const o of orders) {
      const lines = await linesOf(o.id)
      assert.equal(lines.reduce((s, l) => s + l.qty * l.unitMinor - l.discountMinor, 0), o.subtotalMinor, "lines add up to the subtotal")
      assert.equal(lines.reduce((s, l) => s + l.discountMinor, 0), o.discountMinor, "line discounts add up")
      assert.equal((o.items ?? []).reduce((s, i) => s + i.qty * i.unitMinor - (i.discountMinor ?? 0), 0), o.subtotalMinor, "the order's items add up too")
      assert.equal(o.subtotalMinor + o.shippingMinor + o.vatMinor + o.serviceFeeMinor, o.totalMinor, "the total adds up")
      assert.equal(o.discountMinor > 0, !!o.promoCode)
      assert.equal((await d.select({ t: orderStates.totalMinor }).from(orderStates).where(eq(orderStates.orderRefId, o.id)))[0].t, o.totalMinor)
    }
    const [p] = await d.select().from(payments).where(eq(payments.checkoutId, checkoutId))
    assert.equal(p.amountMinor, c.totalMinor, "what the provider is asked to charge")
    return { c, orders }
  }
  /** What one order moved in the ledger, per account kind (credits minus debits). */
  async function ledger(orderId: string) {
    const rows = await d
      .select({ kind: ledgerAccounts.kind, net: sql<number>`sum(case when ${ledgerEntries.direction} = 'credit' then ${ledgerEntries.amountMinor} else -${ledgerEntries.amountMinor} end)::bigint` })
      .from(ledgerEntries)
      .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, ledgerEntries.transactionId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
      .where(eq(ledgerTransactions.orderId, orderId))
      .groupBy(ledgerAccounts.kind)
    const of = (...kinds: string[]) => rows.filter((r) => kinds.includes(r.kind)).reduce((s, r) => s + Number(r.net), 0)
    assert.equal(rows.reduce((s, r) => s + Number(r.net), 0), 0, "every posting balances")
    return { charged: 0 - of("provider_clearing"), brand: of("brand_pending", "brand_available", "brand_reserve"), commission: of("platform_commission"), vat: of("vat_payable"), fee: of("platform_service_fees") }
  }
  const owner = { kind: "brand" as const, id: "u_pc_owner", name: "Tobi", role: "owner" }
  let returns = 0
  /** An approved return of these pieces, received: the brand's refund for it. */
  async function giveBack(orderId: string, pieces: Record<string, number>, over: { amountMinor?: number } = {}) {
    const id = `ort_pc_${++returns}`
    const [o] = await d.select().from(orderRefs).where(eq(orderRefs.id, orderId))
    const lines = await linesOf(orderId)
    await d.insert(orderReturns).values({ id, orderRefId: orderId, brandId: o.brandId, customerId: o.customerId, status: "approved", reason: "unwanted", idempotencyKey: id })
    await d.insert(orderReturnLines).values(Object.entries(pieces).map(([v, qty]) => ({ id: `${id}_${v}`, returnId: id, orderLineId: lines.find((l) => l.variantId === `v_${v}`)!.id, qty })))
    const r = await withTx((tx) => receiveReturn(tx, { orderRefId: orderId, returnId: id, actor: owner, brandId: o.brandId, refund: true, restock: true, idempotencyKey: `recv-${id}`, ...over }))
    const [refund] = await d.select().from(orderRefunds).where(eq(orderRefunds.id, r.refundId!))
    return { amount: refund.amountMinor, vat: refund.vatMinor, items: refund.amountMinor - refund.vatMinor, status: refund.status }
  }

  /* ---------- Scenarios ---------- */

  let paidOrder = ""
  let paidCheckout = ""
  let paidShopper: ShopperActor
  let welcomeId = ""

  const scenarios: Record<Title, () => Promise<void>> = {
    "a request with no codes (an older app) is priced and stored as before": async () => {
      const who = await shopper()
      await bag(who, { tee: 1, cap: 1 })
      const b = body([A])
      assert.ok(!("promoCodes" in b))
      const { view } = await startCheckout(who, b, WEB)
      const { c, orders } = await moneyRule(view.id)
      assert.equal(view.subtotalMinor, 1_500_038)
      assert.equal(view.discountMinor, 0)
      assert.deepEqual(view.promoCodes, [])
      const charges = computeCharges({ itemsMinor: 1_500_038, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: chargesConfig() })
      assert.equal(view.totalMinor, charges.totalMinor)
      assert.equal(orders[0].promoCode, null)
      assert.ok(orders[0].items.every((i) => !("discountMinor" in i)))
      assert.deepEqual(await uses(view.id), [])
      // The request hash is what it was before codes existed, so a retry across the update still matches.
      const before = { ...b, expectedTotalMinor: undefined, paymentMethod: undefined, shipping: [...b.shipping] }
      assert.equal(c.requestHash, sha256hex(JSON.stringify(before)))
      const again = await startCheckout(who, { ...b, promoCodes: [] }, WEB)
      assert.equal(again.view.id, view.id, "an empty list is the same request")
    },

    "one code: the pieces, the service fee, VAT, the ledger and Yard's commission are all on the lower price": async () => {
      const promo = await code(A, { code: "welcome10", note: "First order" })
      welcomeId = promo.id
      assert.equal(promo.code, "WELCOME10")
      const who = (paidShopper = await shopper())
      await bag(who, { tee: 2, cap: 1 })
      const preview = await previewPromoCodes(who, { currency: "NGN", codes: [" welcome 10 "] })
      // 10% of 2 × ₦10,000.33 and of ₦5,000.05, each rounded half up.
      assert.deepEqual(preview, { applied: [{ brandId: A, brandName: "Danfo Studio", code: "WELCOME10", label: "10% off", discountMinor: 250_008, lines: [{ variantId: "v_tee", discountMinor: 200_007 }, { variantId: "v_cap", discountMinor: 50_001 }] }], refused: [], discountMinor: 250_008 })
      const items = 2_500_071 - 250_008
      const charges = computeCharges({ itemsMinor: items, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: chargesConfig() })
      const view = await start(who, [A], ["Welcome10"], { expectedTotalMinor: charges.totalMinor })
      assert.deepEqual({ s: view.subtotalMinor, d: view.discountMinor, codes: view.promoCodes, fee: view.serviceFeeMinor, vat: view.vatMinor, t: view.totalMinor }, { s: items, d: 250_008, codes: ["WELCOME10"], fee: charges.serviceFeeMinor, vat: charges.vatMinor, t: charges.totalMinor })
      assert.equal(charges.serviceFeeMinor, 45_001, "2% of the pieces after the code")
      const { orders } = await moneyRule(view.id)
      assert.deepEqual((await linesOf(orders[0].id)).map((l) => [l.variantId, l.qty, l.unitMinor, l.discountMinor]), [["v_tee", 2, 1_000_033, 200_007], ["v_cap", 1, 500_005, 50_001]])
      assert.deepEqual(await uses(view.id), [{ code: "WELCOME10", brandId: A, status: "pending", discountMinor: 250_008 }])
      assert.equal((await pay(who, view.id)).status, "paid")
      assert.deepEqual(await statuses(view.id), ["confirmed"])
      paidOrder = orders[0].id
      paidCheckout = view.id
      const l = await ledger(paidOrder)
      const sale = items + 300_000
      const commission = Math.round(sale * 0.05)
      assert.deepEqual(l, { charged: charges.totalMinor, commission, brand: sale - commission, vat: charges.vatMinor, fee: charges.serviceFeeMinor })
      const [mine] = (await listPromotions(member(A))).promotions.filter((p) => p.id === welcomeId)
      assert.deepEqual({ used: mine.used, saved: mine.savedMinor, sales: mine.salesMinor, status: mine.status }, { used: 1, saved: 250_008, sales: items, status: "active" })
    },

    "the receipt email shows Subtotal before the code, then the discount": async () => {
      const [mail] = await d.select().from(emailOutbox).where(eq(emailOutbox.dedupeKey, `order-confirmation:${paidCheckout}`))
      const items = JSON.parse(String(mail.vars.items))
      assert.equal(items.subtotal, "₦25,000.71")
      assert.equal(items.discount, "₦2,500.08")
      assert.equal(items.discountLabel, "Promo WELCOME10")
      assert.deepEqual(items.groups[0].lines.map((l: { price: string }) => l.price), ["₦20,000.66", "₦5,000.05"], "full prices")
      const { html, text } = renderEmail("order_confirmation", mail.vars)
      assert.match(html, /Subtotal<\/td>[^]*₦25,000\.71[^]*Promo WELCOME10<\/td>[^]*−₦2,500\.08[^]*Shipping<\/td>/)
      assert.match(text, /Subtotal: ₦25,000\.71\nPromo WELCOME10: −₦2,500\.08\nShipping: /)
      const plain = JSON.parse(String(mail.vars.items))
      delete plain.discount
      delete plain.discountLabel
      const without = renderEmail("order_confirmation", { ...mail.vars, items: JSON.stringify(plain) })
      assert.ok(!without.html.includes("Promo") && !without.text.includes("Promo"), "no code, no row")
    },

    "the order views carry the discount and the code": async () => {
      const seen = await orderDetail("shopper", paidOrder, { customerId: paidShopper.userId })
      for (const o of [seen, await orderDetail("brand", paidOrder, { brandId: A }), await orderDetail("admin", paidOrder, {}), (await checkoutOrders(paidShopper.userId, paidCheckout)).items[0]]) {
        assert.equal(o.discountMinor, 250_008)
        assert.equal(o.promoCode, "WELCOME10")
        assert.equal(o.subtotalMinor, 2_250_063)
      }
      assert.deepEqual(seen.lines.map((l) => [l.unitMinor, l.qty, l.discountMinor]), [[1_000_033, 2, 200_007], [500_005, 1, 50_001]])
    },

    "a total that leaves the discount out is refused, and nothing is created": async () => {
      const who = await shopper()
      await bag(who, { tee: 1 })
      const full = computeCharges({ itemsMinor: 1_000_033, deliveryMinor: 300_000, currency: "NGN", country: "NG", config: chargesConfig() }).totalMinor
      const r = await refusal(start(who, [A], ["WELCOME10"], { expectedTotalMinor: full }))
      assert.equal(r.status, 409)
      assert.ok(Number(r.fields.expectedTotalMinor) < full)
      assert.equal((await d.select().from(checkouts).where(eq(checkouts.customerId, who.userId))).length, 0)
    },

    "cancelling the paid order gives back everything, and the use": async () => {
      const [o] = await orderRows([paidOrder])
      const r = await withTx((tx) => cancelOrder(tx, { orderRefId: paidOrder, brandId: A, actor: owner, reason: "Out of stock", restock: true, idempotencyKey: "cancel-paid" }))
      const [refund] = await d.select().from(orderRefunds).where(eq(orderRefunds.id, r.refundId!))
      assert.equal(refund.amountMinor, o.totalMinor, "the whole total")
      assert.deepEqual(await ledger(paidOrder), { charged: 0, brand: 0, commission: 0, vat: 0, fee: 0 })
      assert.deepEqual(await statuses(paidCheckout), ["released"])
      const [mine] = (await listPromotions(member(A))).promotions.filter((p) => p.id === welcomeId)
      assert.deepEqual([mine.used, mine.savedMinor, mine.salesMinor], [0, 0, 0])
    },

    "one piece returned at a time: together exactly what was paid": async () => {
      await code(A, { code: "THIRTEEN", value: 13 })
      const who = await shopper()
      await bag(who, { tee: 3, cap: 2 })
      const view = await start(who, [A], ["THIRTEEN"])
      const { orders } = await moneyRule(view.id)
      const o = orders[0]
      await pay(who, view.id)
      const back = [await giveBack(o.id, { tee: 1 }), await giveBack(o.id, { tee: 1, cap: 1 }), await giveBack(o.id, { tee: 1 }), await giveBack(o.id, { cap: 1 })]
      assert.ok(back.every((b) => b.status === "succeeded" && b.items > 0))
      assert.equal(back.reduce((s, b) => s + b.items, 0), o.subtotalMinor, "the pieces: exactly what was paid for them")
      const [tee, cap] = await linesOf(o.id)
      assert.equal(back[0].items, tee.unitMinor - Math.floor(tee.discountMinor / 3))
      assert.deepEqual([tee.returnedQty, cap.returnedQty], [3, 2])
      const l = await ledger(o.id)
      const returned = back.reduce((s, b) => s + b.amount, 0)
      assert.equal(l.charged, o.totalMinor - returned)
      // What's left with the shop is its delivery less commission; Yard keeps the service fee.
      assert.equal(l.brand + l.commission, o.shippingMinor)
      assert.ok(Math.abs(l.commission - o.shippingMinor * 0.05) <= back.length, "commission came back with the pieces")
      assert.equal(l.fee, o.serviceFeeMinor)
      assert.equal(l.vat, o.vatMinor - back.reduce((s, b) => s + b.vat, 0))
      assert.deepEqual(await statuses(view.id), ["confirmed"], "returns don't give the code's use back")
    },

    "everything returned at once gives back the whole total": async () => {
      const who = await shopper()
      await bag(who, { tee: 2, cap: 1 })
      const view = await start(who, [A], ["THIRTEEN"])
      const { orders } = await moneyRule(view.id)
      await pay(who, view.id)
      assert.equal((await giveBack(orders[0].id, { tee: 2, cap: 1 })).amount, orders[0].totalMinor)
      assert.deepEqual(await ledger(orders[0].id), { charged: 0, brand: 0, commission: 0, vat: 0, fee: 0 })
    },

    "a fixed amount bigger than the pieces takes 90% of them": async () => {
      await code(A, { code: "HUGE", discountType: "fixed", value: 50_000_000 })
      const who = await shopper()
      await bag(who, { tee: 1, cap: 1 })
      const p = await previewPromoCodes(who, { currency: "NGN", codes: ["HUGE"] })
      assert.equal(p.applied[0].label, "₦500,000 off")
      assert.equal(p.discountMinor, Math.floor(1_500_038 * 0.9))
      const view = await start(who, [A], ["HUGE"])
      const { orders } = await moneyRule(view.id)
      assert.equal(view.subtotalMinor, 1_500_038 - Math.floor(1_500_038 * 0.9))
      await pay(who, view.id)
      const l = await ledger(orders[0].id)
      assert.equal(l.brand + l.commission, view.subtotalMinor + 300_000)
      const each = [await giveBack(orders[0].id, { cap: 1 }), await giveBack(orders[0].id, { tee: 1 })]
      assert.equal(each[0].items + each[1].items, view.subtotalMinor)
    },

    "free delivery is judged on the price before the code": async () => {
      await code(B, { code: "HALF", value: 50 })
      const who = await shopper()
      await bag(who, { knit: 2 })
      const view = await start(who, [B], ["HALF"])
      await moneyRule(view.id)
      assert.equal(view.subtotalMinor, 1_000_000)
      assert.equal(view.shippingMinor, 0, "₦20,000 of pieces before the code: still free")
    },

    "a checkout that expires gives its use back; a payment that lands after that doesn't take it again": async () => {
      await code(A, { code: "ONCE", usageLimit: 1 })
      const who = await shopper()
      await bag(who, { tee: 1 })
      const view = await start(who, [A], ["ONCE"])
      assert.deepEqual((await previewPromoCodes(await other({ tee: 1 }), { currency: "NGN", codes: ["ONCE"] })).refused, [{ code: "ONCE", message: "This code has been used up." }])
      assert.equal((await simulateStubExpiry(who, view.id)).status, "expired")
      assert.deepEqual(await statuses(view.id), ["released"])
      const next = await other({ tee: 1 })
      const second = await start(next, [A], ["ONCE"])
      assert.deepEqual(await statuses(second.id), ["pending"])
      // The first shopper's payment lands late: it is given back, and their code stays given back.
      const [p] = await d.select().from(payments).where(eq(payments.checkoutId, view.id))
      await withTx((tx) => applyCharge(tx, { reference: p.reference, status: "success", providerStatus: "success", amountMinor: p.amountMinor, currency: "NGN", providerTxnId: "late_1", paidAt: new Date(), channel: "card", reason: null, raw: {} }))
      assert.deepEqual(await statuses(view.id), ["released"])
      await pay(next, second.id)
      assert.deepEqual(await statuses(second.id), ["confirmed"])
    },

    "a payment that fails gives its use back": async () => {
      await code(A, { code: "FAILS", usageLimit: 1 })
      const who = await shopper()
      await bag(who, { tee: 1 })
      const view = await start(who, [A], ["FAILS"])
      assert.equal((await simulateStubPayment(who, view.id, "failed")).status, "failed")
      assert.deepEqual(await statuses(view.id), ["released"])
      assert.equal((await start(await other({ tee: 1 }), [A], ["FAILS"])).discountMinor, 100_003)
    },

    "a newer checkout replaces the older one and takes its use over": async () => {
      await code(A, { code: "SWAP", usageLimit: 1, oncePerCustomer: true })
      const who = await shopper()
      await bag(who, { tee: 1 })
      const first = await start(who, [A], ["SWAP"])
      assert.equal((await previewPromoCodes(who, { currency: "NGN", codes: ["SWAP"] })).discountMinor, 100_003, "their own unpaid checkout doesn't use the code up for them")
      const second = await start(who, [A], ["SWAP"])
      assert.notEqual(first.id, second.id)
      assert.deepEqual([await statuses(first.id), await statuses(second.id)], [["released"], ["pending"]])
      await moneyRule(second.id)
      const third = await start(who, [A])
      assert.deepEqual([await statuses(second.id), await uses(third.id)], [["released"], []], "replaced without the code: the use is free")
    },

    "a retry with the same key is the same checkout and one use; other codes are refused": async () => {
      const who = await shopper()
      await bag(who, { tee: 1 })
      const b = body([A], ["thirteen"])
      const first = await startCheckout(who, b, WEB)
      const again = await startCheckout(who, { ...b, promoCodes: ["THIRTEEN "] }, WEB)
      assert.deepEqual([first.status, again.status, again.view.id], [201, 200, first.view.id])
      assert.equal((await uses(first.view.id)).length, 1)
      assert.equal((await refusal(startCheckout(who, { ...b, promoCodes: ["WELCOME10"] }, WEB))).status, 409)
      assert.equal((await refusal(startCheckout(who, { ...b, promoCodes: undefined }, WEB))).status, 409)
    },

    "two buyers, one use left: one gets it, the other is told, nothing is held for them": async () => {
      const last = await code(A, { code: "LAST", usageLimit: 1 })
      // Two for the last use, twice over; then eight for three.
      for (const [limit, count] of [[1, 2], [1, 2], [3, 8]]) {
        if (limit > 1) await updatePromotion(member(A), last.id, { usageLimit: limit }, null)
        const buyers = await Promise.all(Array.from({ length: count }, () => other({ tee: 1 })))
        const settled = await Promise.allSettled(buyers.map((b) => start(b, [A], ["LAST"])))
        assert.equal(settled.filter((s) => s.status === "fulfilled").length, limit, "one checkout per use left")
        for (const [i, s] of settled.entries()) {
          if (s.status === "fulfilled") continue
          assert.ok(s.reason instanceof HttpError, String(s.reason))
          assert.deepEqual([s.reason.status, s.reason.message, s.reason.fields], [409, "This code has been used up.", { promoCodes: "This code has been used up." }])
          assert.equal((await d.select().from(checkouts).where(eq(checkouts.customerId, buyers[i].userId))).length, 0)
          assert.equal((await d.select().from(orderRefs).where(eq(orderRefs.customerId, buyers[i].userId))).length, 0)
        }
        const taken = await d.select().from(promoUses).where(and(eq(promoUses.promoId, last.id), inArray(promoUses.status, ["pending", "confirmed"])))
        assert.equal(taken.length, limit, "never one use more")
        // Free them again for the next round.
        for (const [i, s] of settled.entries()) if (s.status === "fulfilled") await simulateStubExpiry(buyers[i], s.value.id)
      }
    },

    "once per customer": async () => {
      await code(A, { code: "FIRST", oncePerCustomer: true })
      const who = await other({ tee: 1 })
      // Two tabs at once: the later checkout replaces the earlier, and only one use is taken.
      const tabs = await Promise.all([start(who, [A], ["FIRST"]), start(who, [A], ["FIRST"])])
      assert.deepEqual((await Promise.all(tabs.map((t) => statuses(t.id)))).flat().sort(), ["pending", "released"])
      const view = await start(who, [A], ["FIRST"])
      await pay(who, view.id)
      await bag(who, { cap: 1 })
      assert.deepEqual((await previewPromoCodes(who, { currency: "NGN", codes: ["FIRST"] })).refused, [{ code: "FIRST", message: "You've already used this code." }])
      assert.deepEqual(await refusal(start(who, [A], ["FIRST"])), { status: 409, message: "You've already used this code.", fields: { promoCodes: "You've already used this code." } })
      assert.equal((await start(await other({ cap: 1 }), [A], ["FIRST"])).discountMinor, 50_001, "someone else can")
      await withTx((tx) => cancelOrder(tx, { orderRefId: view.orderIds[0], customerId: who.userId, actor: { kind: "shopper", id: who.userId, name: "Ada" }, reason: "Changed my mind", restock: true, idempotencyKey: "cancel-first" }))
      assert.equal((await start(who, [A], ["FIRST"])).discountMinor, 50_001, "their cancelled order gave it back")
    },

    "a payment being checked keeps its code: the last use, and once per customer": async () => {
      const who = await shopper()
      const charge = async (checkoutId: string, over: { review?: string; returned?: boolean } = {}) => {
        const [p] = await d.select().from(payments).where(eq(payments.checkoutId, checkoutId))
        await withTx((tx) => applyCharge(tx, { reference: p.reference, status: "success", providerStatus: "success", amountMinor: p.amountMinor, currency: "NGN", providerTxnId: `txn_${p.id}`, paidAt: new Date(), channel: "card", reason: null, raw: {}, ...over }))
        return (await d.select({ s: checkouts.status }).from(checkouts).where(eq(checkouts.id, checkoutId)))[0].s
      }
      for (const [word, rule, message] of [["CHECKED1", { usageLimit: 1 }, "This code has been used up."], ["CHECKED2", { oncePerCustomer: true }, "You've already used this code."]] as const) {
        await code(A, { code: word, ...rule })
        await bag(who, { tee: 1 })
        const first = await start(who, [A], [word])
        assert.equal(await charge(first.id, { review: "accepted" }), "review")
        assert.deepEqual(await statuses(first.id), ["pending"])
        assert.deepEqual((await previewPromoCodes(who, { currency: "NGN", codes: [word] })).refused, [{ code: word, message }])
        assert.deepEqual(await refusal(start(who, [A], [word])), { status: 409, message, fields: { promoCodes: message } })
        const plain = await start(who, [A])
        assert.deepEqual(await statuses(first.id), ["pending"], "a new order without the code leaves the one being checked alone")
        assert.equal(await charge(first.id), "paid")
        assert.deepEqual([await statuses(first.id), await uses(plain.id)], [["confirmed"], []])
      }
      // The money went back instead: the use is free again.
      await code(A, { code: "CHECKED3", usageLimit: 1, oncePerCustomer: true })
      await bag(who, { tee: 1 })
      const sent = await start(who, [A], ["CHECKED3"])
      await charge(sent.id, { review: "accepted" })
      assert.equal(await charge(sent.id, { returned: true }), "failed")
      assert.deepEqual(await statuses(sent.id), ["released"])
      assert.equal((await start(who, [A], ["CHECKED3"])).discountMinor, 100_003)
    },

    "two shops with a code each in one checkout": async () => {
      await code(A, { code: "SHOPA", value: 15 })
      await code(B, { code: "SHOPB", discountType: "fixed", value: 123_457 })
      const who = await other({ tee: 1, knit: 1, cap: 3 })
      const view = await start(who, [A, B], ["shopb", "shopa"])
      const { orders } = await moneyRule(view.id)
      assert.deepEqual([...view.promoCodes].sort(), ["SHOPA", "SHOPB"])
      const byShop = new Map(orders.map((o) => [o.brandId, o]))
      assert.deepEqual([byShop.get(A)!.promoCode, byShop.get(A)!.discountMinor, byShop.get(B)!.promoCode, byShop.get(B)!.discountMinor], ["SHOPA", 150_005 + 225_002, "SHOPB", 123_457])
      assert.equal(byShop.get(B)!.subtotalMinor, 1_000_000 - 123_457)
      await pay(who, view.id)
      assert.deepEqual(await statuses(view.id), ["confirmed", "confirmed"])
      for (const o of orders) {
        const l = await ledger(o.id)
        const sale = o.subtotalMinor + o.shippingMinor
        assert.deepEqual(l, { charged: o.totalMinor, commission: Math.round(sale * 0.05), brand: sale - Math.round(sale * 0.05), vat: o.vatMinor, fee: o.serviceFeeMinor }, "each shop pays for its own code")
      }
    },

    "cancelling one shop's order before payment gives only its use back": async () => {
      const who = await other({ tee: 1, knit: 1 })
      const view = await start(who, [A, B], ["SHOPA", "SHOPB"])
      const orders = await orderRows(view.orderIds)
      const a = orders.find((o) => o.brandId === A)!
      await withTx((tx) => cancelOrder(tx, { orderRefId: a.id, customerId: who.userId, actor: { kind: "shopper", id: who.userId, name: "Ada" }, reason: "Changed my mind", restock: true, idempotencyKey: "cancel-a" }))
      assert.deepEqual((await uses(view.id)).map((u) => [u.brandId, u.status]), [[A, "released"], [B, "pending"]])
      await pay(who, view.id)
      assert.deepEqual((await uses(view.id)).map((u) => [u.brandId, u.status]), [[A, "released"], [B, "confirmed"]])
    },

    "a code for a collection and one for a product": async () => {
      await code(A, { code: "CAPS", scope: "collection", collectionIds: ["col_caps"], value: 20 })
      await code(A, { code: "TEES", scope: "products", productIds: ["p_tee"], discountType: "fixed", value: 100_000 })
      const who = await other({ tee: 1, cap: 2 })
      const caps = await previewPromoCodes(who, { currency: "NGN", codes: ["CAPS"] })
      assert.deepEqual(caps.applied[0].lines, [{ variantId: "v_cap", discountMinor: 200_002 }])
      const tees = await previewPromoCodes(who, { currency: "NGN", codes: ["TEES"] })
      assert.deepEqual(tees.applied[0].lines, [{ variantId: "v_tee", discountMinor: 100_000 }])
      const view = await start(who, [A], ["CAPS"])
      const { orders } = await moneyRule(view.id)
      assert.deepEqual((await linesOf(orders[0].id)).map((l) => l.discountMinor), [0, 200_002])
      assert.deepEqual((await previewPromoCodes(await other({ tee: 1 }), { currency: "NGN", codes: ["CAPS"] })).refused, [{ code: "CAPS", message: "This code isn't for the pieces in your cart." }])
    },

    "two codes for one shop: the one that saves more counts, at preview and at checkout": async () => {
      const who = await other({ tee: 1 })
      const p = await previewPromoCodes(who, { currency: "NGN", codes: ["THIRTEEN", "SHOPA"] })
      assert.deepEqual(p.applied.map((a) => a.code), ["SHOPA"])
      assert.deepEqual(p.refused, [{ code: "THIRTEEN", message: "Only one code per shop. SHOPA saves you more." }])
      const view = await start(who, [A], ["THIRTEEN", "SHOPA"])
      assert.deepEqual(view.promoCodes, ["SHOPA"])
      assert.deepEqual((await uses(view.id)).map((u) => u.code), ["SHOPA"])
    },

    "refused codes: the words at preview, 409 and nothing created at checkout": async () => {
      const soon = shiftDate(today, 4)
      await code(A, { code: "SOON", startsOn: soon })
      await code(A, { code: "OVER", startsOn: shiftDate(today, -9), endsOn: shiftDate(today, -1) })
      await code(A, { code: "TODAY", startsOn: shiftDate(today, -9), endsOn: today })
      const paused = await code(A, { code: "PAUSED" })
      await updatePromotion(member(A), paused.id, { paused: true }, null)
      const gone = await code(A, { code: "GONE" })
      await deletePromotion(member(A), gone.id, null)
      await code(B, { code: "OTHERSHOP" })
      const who = await other({ tee: 1 })
      const NO = "That code doesn't work for the shops in your cart."
      const words: Record<string, string> = { SOON: `This code starts on ${promoDay(soon, today)}.`, OVER: "This code has ended.", PAUSED: NO, GONE: NO, OTHERSHOP: NO, NEVERMADE: NO, "¿QUE?": NO }
      const p = await previewPromoCodes(who, { currency: "NGN", codes: [...Object.keys(words), "TODAY"] })
      assert.deepEqual(Object.fromEntries(p.refused.map((r) => [r.code, r.message])), words)
      assert.deepEqual(p.applied.map((a) => a.code), ["TODAY"], "the last day counts")
      const usesBefore = (await d.select({ n: sql<number>`count(*)::int` }).from(promoUses))[0].n
      for (const [c, message] of Object.entries(words)) assert.deepEqual(await refusal(start(who, [A], [c, "TODAY"])), { status: 409, message, fields: { promoCodes: message } })
      assert.equal((await d.select().from(checkouts).where(eq(checkouts.customerId, who.userId))).length, 0)
      assert.equal((await d.select({ n: sql<number>`count(*)::int` }).from(promoUses))[0].n, usesBefore, "nothing taken by a preview or a refusal")
      assert.deepEqual(await previewPromoCodes(await other({}), { currency: "NGN", codes: ["TODAY"] }), { applied: [], refused: [{ code: "TODAY", message: NO }], discountMinor: 0 })
    },

    "a price in another currency": async () => {
      const who = await other({ knit: 1 })
      const p = await previewPromoCodes(who, { currency: "USD", codes: ["SHOPB"] })
      assert.equal(p.discountMinor, convert(123_457, "NGN", "USD"))
      assert.match(p.applied[0].label, /^\$\d/)
    },

    "Studio: make, list, change, pause and delete": async () => {
      const made = await code(B, { code: " spring5 ", note: "  Spring drop ", discountType: "fixed", value: 500_000, usageLimit: 20, endsOn: shiftDate(today, 30) })
      assert.deepEqual({ ...made, id: "", createdAt: "" }, { id: "", code: "SPRING5", note: "Spring drop", discountType: "fixed", value: 500_000, scope: "all", collectionIds: [], productIds: [], startsOn: today, endsOn: shiftDate(today, 30), usageLimit: 20, oncePerCustomer: false, paused: false, used: 0, savedMinor: 0, salesMinor: 0, currency: "NGN", status: "active", createdAt: "" })
      assert.deepEqual(await refusal(code(B, { code: "Spring5" })), { status: 409, message: "You already have a promotion with this code.", fields: { code: "You already have a promotion with this code." } })
      const other5 = await code(A, { code: "SPRING5" })
      assert.notEqual(other5.id, made.id, "another shop may have the same word")
      const seen = await listPromotions(member(B, "viewer"))
      assert.equal(seen.canEdit, false)
      assert.equal(seen.promotions[0].id, made.id, "newest first")
      assert.ok(!seen.promotions.some((p) => p.id === other5.id))
      const renamed = await updatePromotion(member(B, "admin"), made.id, promotionUpdateBody.parse({ code: "spring6", discountType: "percentage", value: 25, scope: "products", productIds: ["p_knit"], startsOn: shiftDate(today, 2) }), null)
      assert.deepEqual([renamed.code, renamed.value, renamed.scope, renamed.productIds, renamed.status], ["SPRING6", 25, "products", ["p_knit"], "scheduled"])
      const back = await updatePromotion(member(B), made.id, { scope: "all", startsOn: today }, null)
      assert.deepEqual([back.scope, back.productIds, back.status], ["all", [], "active"])
      assert.equal((await updatePromotion(member(B), made.id, { paused: true }, null)).status, "paused")
      assert.equal((await updatePromotion(member(B), made.id, { paused: false }, null)).status, "active")
      assert.deepEqual((await refusal(updatePromotion(member(B), made.id, { endsOn: shiftDate(today, -1) }, null))).fields, { endsOn: "The end date can't be before the start date." })
      assert.deepEqual((await refusal(updatePromotion(member(B), made.id, { value: 95 }, null))).fields, { value: "Enter a whole percentage from 1 to 90." })
      assert.deepEqual((await refusal(updatePromotion(member(B), made.id, { code: "HALF" }, null))).fields, { code: "You already have a promotion with this code." })
      assert.deepEqual(await deletePromotion(member(B), made.id, null), { ok: true })
      assert.equal((await refusal(updatePromotion(member(B), made.id, { paused: true }, null))).status, 404)
      await code(B, { code: "SPRING6" }) // the word is free again
      const trail = await d.select({ action: auditLog.action, target: auditLog.target, brandId: auditLog.brandId }).from(auditLog).where(eq(auditLog.subjectId, made.id)).orderBy(auditLog.at)
      assert.deepEqual(trail.map((t) => t.action), ["promotion.created", "promotion.updated", "promotion.updated", "promotion.paused", "promotion.resumed", "promotion.deleted"])
      assert.ok(trail.every((t) => t.brandId === B))
      // The request bodies: what the form says.
      const said = (b: Record<string, unknown>) => Object.fromEntries((promotionCreateBody.safeParse({ discountType: "percentage", value: 10, startsOn: today, code: "OKAY", ...b }).error?.issues ?? []).map((i) => [i.path.join("."), i.message]))
      assert.deepEqual(said({}), {})
      assert.deepEqual(said({ code: "" }), { code: "Enter a code shoppers will type at checkout." })
      assert.deepEqual(said({ code: "MY CODE" }), { code: "Use 3 to 20 letters or numbers, no spaces." })
      assert.deepEqual(said({ value: 91 }), { value: "Enter a whole percentage from 1 to 90." })
      assert.deepEqual(said({ scope: "collection" }), { collectionIds: "Choose a collection." })
      assert.deepEqual(said({ scope: "products" }), { productIds: "Choose at least one product." })
      assert.deepEqual(said({ usageLimit: 0 }), { usageLimit: "Allow at least 1 use." })
      assert.deepEqual(said({ note: "x".repeat(81) }), { note: "Keep the note to 80 characters or fewer." })
    },

    "Studio: only the shop's owners and admins change codes, and only their own shop's": async () => {
      const mine = await code(A, { code: "TEAMONLY" })
      for (const role of ["designer", "fulfilment", "finance", "viewer", "yard_setup"]) {
        assert.equal((await refusal(createPromotion(member(A, role), promotionCreateBody.parse({ code: "NOPE1", discountType: "percentage", value: 5, startsOn: today }), null))).status, 403, role)
        assert.equal((await refusal(updatePromotion(member(A, role), mine.id, { paused: true }, null))).status, 403, role)
        assert.equal((await refusal(deletePromotion(member(A, role), mine.id, null))).status, 403, role)
      }
      assert.equal((await refusal(updatePromotion(member(B), mine.id, { paused: true }, null))).status, 404)
      assert.equal((await refusal(deletePromotion(member(B), mine.id, null))).status, 404)
      assert.deepEqual((await refusal(code(B, { code: "THEIRS", scope: "products", productIds: ["p_tee"] }))).fields, { productIds: "Choose products from your shop." })
      assert.deepEqual((await refusal(code(B, { code: "THEIRS", scope: "collection", collectionIds: ["col_caps"] }))).fields, { collectionIds: "Choose one of your collections." })
    },

    "Studio: what a used code can't change": async () => {
      const promo = await code(A, { code: "USED2", usageLimit: 5 })
      for (let i = 0; i < 2; i++) {
        const who = await other({ cap: 1 })
        const v = await start(who, [A], ["USED2"])
        if (i === 0) await pay(who, v.id)
      }
      const [now] = (await listPromotions(member(A))).promotions.filter((p) => p.id === promo.id)
      assert.deepEqual([now.used, now.savedMinor], [2, 50_001], "one paid, one being paid; only the paid one has saved anything")
      for (const change of [{ code: "USED3" }, { value: 20 }, { discountType: "fixed" as const }, { scope: "products" as const, productIds: ["p_cap"] }]) {
        const r = await refusal(updatePromotion(member(A), promo.id, change, null))
        assert.equal(r.status, 409, JSON.stringify(change))
        assert.ok(Object.keys(r.fields).length)
      }
      assert.deepEqual((await refusal(updatePromotion(member(A), promo.id, { usageLimit: 1 }, null))).fields, { usageLimit: "It's been used 2 times already, so the limit can't go below that." })
      const ok = await updatePromotion(member(A), promo.id, { code: "used2".toUpperCase(), value: 10, usageLimit: 2, note: "Ends soon", endsOn: shiftDate(today, 3), oncePerCustomer: true }, null)
      assert.deepEqual([ok.status, ok.usageLimit, ok.note, ok.oncePerCustomer], ["used_up", 2, "Ends soon", true])
      const [order] = await d.select().from(orderRefs).where(eq(orderRefs.promoCode, "USED2")).orderBy(desc(orderRefs.placedAt)).limit(1)
      await deletePromotion(member(A), promo.id, null)
      const [kept] = await orderRows([order.id])
      assert.deepEqual([kept.promoCode, kept.discountMinor], ["USED2", 50_001], "past orders stay as they are")
    },

    "Overview and Analytics count what was paid": async () => {
      const C = "b_pc_c"
      await d.insert(brands).values({ id: C, handle: "b-pc-c", name: "Third Shop", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
      await d.insert(shippingProfiles).values({ brandId: C, originCountry: "NG", originCity: "Lagos", timeZone: "Africa/Lagos", handlingMin: 1, handlingMax: 2, currency: "NGN" })
      await d.insert(shippingZones).values({ id: "sz_c", brandId: C, name: "Domestic", kind: "domestic", countries: ["NG"] })
      await d.insert(shippingMethods).values({ id: "sm_c", zoneId: "sz_c", brandId: C, service: "standard", label: "Standard", transitMin: 1, transitMax: 3 })
      await d.insert(shippingRates).values({ id: "sr_c", methodId: "sm_c", minSubtotalMinor: 0, amountMinor: 300_000, currency: "NGN" })
      await piece("bag", C, 700_001)
      await code(C, { code: "THIRD", value: 33 })
      const who = await other({ bag: 3 })
      const view = await start(who, [C], ["THIRD"])
      await pay(who, view.id)
      assert.equal((await studioOverview(C, "NGN", 30)).topProducts[0].revenueMinor, view.subtotalMinor)
      const back = await giveBack(view.orderIds[0], { bag: 1 })
      assert.equal((await studioOverview(C, "NGN", 30)).topProducts[0].revenueMinor, view.subtotalMinor - back.items, "less what went back")
      const seen = await studioAnalytics(C, "NGN", 30)
      assert.equal(seen.bestSellers.find((x) => x.productId === "p_bag")!.revenue, view.subtotalMinor, "product revenue is after the code")
    },
  }
  /** A new shopper with this in their bag. */
  async function other(lines: Record<string, number>) {
    const who = await shopper()
    await bag(who, lines)
    return who
  }

  const out: Record<string, string | null> = {}
  for (const title of TITLES) {
    out[title] = await scenarios[title]().then(
      () => null,
      (e) => String((e as Error)?.stack ?? e) + ((e as { cause?: unknown })?.cause ? `\ncause: ${String((e as { cause?: unknown }).cause)}` : ""),
    )
  }
  return out
}

if (CHILD) {
  run().then(
    (r) => process.stdout.write(`RESULT ${JSON.stringify(r)}\n`, () => process.exit(0)),
    (e) => {
      process.stderr.write(`${String(e?.stack ?? e)}\n${e?.cause ? String(e.cause) : ""}`)
      process.exit(1)
    },
  )
}
