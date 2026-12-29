import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * What the order emails say ("New order" to the shop; a late payment and one being checked to the
 * buyer), and what Bachs' answers mean for a payment. The modules are "server-only", so they run in
 * a child under the react-server condition. No database, no network.
 */

const SELF = fileURLToPath(import.meta.url)
type Mail = { subject: string; text: string; html: string; category: string }
type State = { status: string; providerStatus: string; processing: boolean; returned: boolean }
type Result = { mails: Record<string, Mail>; states: Record<string, State> }

if (!process.env.ORDER_EMAILS_CHILD) {
  let r: Result
  before(() => {
    const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], { env: { ...process.env, ORDER_EMAILS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "" }, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 })
    r = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop()!) as Result
  })

  describe("the shop's New order email", () => {
    it("the pieces, options, quantity and price, what was chosen for delivery and by when, and one button", () => {
      const m = r.mails.plain
      assert.equal(m.subject, "New order YRD-48213-1: ₦25,000")
      assert.equal(m.category, "orders")
      for (const s of ["Boxy Tee", "Size L", "₦22,000", "Ada, Lagos", "Express delivery", "Mon 14 Dec", "Open order", "/studio/orders/o_1"]) assert.ok(m.text.includes(s), s)
      assert.match(m.html, /<img[^>]+boxy\.jpg/)
      assert.doesNotMatch(m.text, /Book pickup|Promo/)
      assert.match(m.text, /\/studio\/settings#emails/, "where it is switched off")
    })
    it("a promo code's line, with the receipt and without", () => {
      assert.match(r.mails.promo.text, /Promo WELCOME10/)
      assert.match(r.mails.promo.text, /₦2,500/)
      assert.match(r.mails.promo.html, /Promo WELCOME10/)
      assert.match(r.mails.promoBare.text, /Promo WELCOME10, −₦2,500/)
    })
    it("a courier order says to book the pickup, and what to sort out first", () => {
      assert.match(r.mails.courier.text, /tap Book pickup/)
      assert.match(r.mails.courier.text, /no pickup address on your shop yet/)
    })
    it("a code or a name can't put markup in the email", () => {
      assert.ok(!r.mails.markup.html.includes("<b>x"))
    })
  })

  describe("the buyer's emails when the money needs a word", () => {
    it("too late: being refunded, or already sent back by the bank", () => {
      assert.equal(r.mails.late.subject, "Your payment of ₦25,000 is being refunded")
      assert.match(r.mails.late.text, /the order had already closed, so nothing will be shipped/)
      assert.equal(r.mails.returned.subject, "Your payment of ₦25,000 was sent back")
    })
    it("held for review: we have it, don't pay again", () => {
      assert.equal(r.mails.review.subject, "We've got your payment for order YRD-48213")
      assert.match(r.mails.review.text, /You don't need to pay again/)
    })
  })

  describe("what Bachs' answer means", () => {
    it("money on its way is never over, whatever the page says", () => {
      assert.deepEqual(r.states.processingExpired, { status: "pending", providerStatus: "processing", processing: true, returned: false })
      assert.deepEqual(r.states.processingOpen, { status: "pending", providerStatus: "processing", processing: true, returned: false })
    })
    it("a bank transfer page the buyer only opened is not money on its way, and is over when the page is", () => {
      for (const k of ["transferOpened", "approvalAsked", "transferOpenedNoCharge"]) assert.deepEqual([r.states[k].status, r.states[k].processing], ["pending", false], k)
      for (const k of ["transferExpired", "transferExpiredNoCharge"]) assert.deepEqual([r.states[k].status, r.states[k].processing], ["failed", false], k)
    })
    it("a declined try only ends the payment once the page is closed", () => {
      assert.deepEqual(r.states.declinedOpen, { status: "pending", providerStatus: "abandoned", processing: false, returned: false })
      assert.equal(r.states.declinedExpired.status, "failed")
      assert.equal(r.states.nothingExpired.status, "failed")
    })
    it("money Bachs sent back itself is not a payment", () => {
      assert.equal(r.states.autoRefunded.returned, true)
      assert.equal(r.states.paid.returned, false)
      assert.equal(r.states.paid.status, "success")
    })
  })
} else {
  const run = async () => {
    const { renderEmail } = await import("../email/templates")
    const { chargeStateFromBachs } = await import("../payments/providers")
    const items = JSON.stringify({ reference: "YRD-48213-1", groups: [{ brand: "Danfo Studio", lines: [{ title: "Boxy Tee", variant: "Size L", qty: 1, price: "₦22,000", image: "/media/boxy.jpg" }], shipping: "₦3,000" }], subtotal: "₦22,000", shipping: "₦3,000", total: "₦25,000" })
    const shop = { brand: "Danfo Studio", reference: "YRD-48213-1", total: "₦25,000", url: "/studio/orders/o_1", customer: "Ada", city: "Lagos" }
    const buyer = { name: "Ada", reference: "YRD-48213", amount: "₦25,000", url: "/you/orders/o_1" }
    const mails = {
      plain: renderEmail("brand_new_order", { ...shop, items, delivery: "Express delivery", shipBy: "Mon 14 Dec" }),
      promo: renderEmail("brand_new_order", { ...shop, items, discount: "₦2,500", promoCode: "WELCOME10" }),
      promoBare: renderEmail("brand_new_order", { ...shop, discount: "₦2,500", promoCode: "WELCOME10" }),
      courier: renderEmail("brand_new_order", { ...shop, items, courier: 1, pickup: "missing" }),
      markup: renderEmail("brand_new_order", { ...shop, items, customer: "<b>x", discount: "₦1", promoCode: "<b>x" }),
      late: renderEmail("payment_late", buyer),
      returned: renderEmail("payment_late", { ...buyer, returned: 1 }),
      review: renderEmail("payment_review", buyer),
    }
    // `payment_status` and `substatus` as Bachs documents them (docs.bachs.io: the checkout session object, Payment statuses).
    const state = (session: string, charge?: string, paymentStatus: string | null = null, substatus: string | null = null) => {
      const s = chargeStateFromBachs({ checkout_id: "cs_1", status: session, payment_status: paymentStatus, amount: "25000.00", currency: "NGN", reference: "ref_1", charge: charge ? { id: "chg_1", amount: "25000.00", currency: "NGN", status: charge, substatus } : null })
      return { status: s.status, providerStatus: s.providerStatus, processing: !!s.processing, returned: !!s.returned }
    }
    const states = {
      processingExpired: state("expired", "processing", "processing"),
      processingOpen: state("open", "processing", "processing"),
      transferOpened: state("open", "open", "processing", "awaiting_payment"),
      approvalAsked: state("open", "open", "requires_action", "awaiting_approval"),
      transferOpenedNoCharge: state("open", undefined, "processing"),
      transferExpired: state("expired", "open", "processing", "awaiting_payment"),
      transferExpiredNoCharge: state("expired", undefined, "processing"),
      declinedOpen: state("open", "failed", "failed", "declined"),
      declinedExpired: state("expired", "failed", "failed", "declined"),
      nothingExpired: state("expired", undefined, "requires_payment_method"),
      autoRefunded: state("completed", "auto_refunded", "succeeded"),
      paid: state("completed", "succeeded", "succeeded"),
    }
    await new Promise<void>((done) => process.stdout.write(`${JSON.stringify({ mails, states })}\n`, () => done()))
  }
  run().then(
    () => process.exit(0),
    (e) => {
      process.stderr.write(String((e as Error).stack ?? e))
      process.exit(1)
    },
  )
}
