import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { before, describe, it } from "node:test"
import type { OrderMessageDto } from "@/lib/api/contracts/orders"
import { fileURLToPath } from "node:url"

/*
 * Every paid order is heard about, by the buyer and by the shop, whatever goes wrong on the way
 * (docs/BACHS.md › When a payment is confirmed; docs/APP.md › Push notifications › Orders):
 *  - nobody tells Yard about the payment (no webhook, the buyer never comes back): Yard asks;
 *  - the money is still on its way when the hold runs out, or a declined card is tried again;
 *  - it lands after the order closed, or is held for a person to look at, or goes back while it is;
 *  - writing a message fails while the payment is being recorded: it is written later, once.
 * Through the real "server-only" modules with the Bachs client on (its API answered here, no
 * network), in a child under the react-server condition on a throwaway database.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.ORDER_ALERTS_CHILD

type Mail = { key: string; template: string; to: string; status: string; vars: Record<string, string | number> }
type Bell = { key: string; to: string; category: string; title: string; body: string; href: string | null }
/** `order`: the first order's "payment/fulfilment". `left`: its variant's [on hand, held] (5 and 1 when it is placed). */
type Shot = { checkout: string; reason: string | null; payment: string; orders: string[]; refs: string[]; order: string; stock: string; left: number[]; mails: Mail[]; bells: Bell[] }
/** One refund as Yard asked Bachs for it. */
type Refund = { charge: string; amount?: string }
type ChildResult = {
  paid: Shot
  courier: Shot
  asked: { early: string; paid: Shot; calls: number[]; again: number }
  processing: { atExpiry: Shot; heldFor: number; tooLate: Shot; webhook: string }
  declined: { still: Shot; paid: Shot }
  late: { before: Shot; paid: Shot; refunded: string; adminAfterRefusals: Bell[] }
  returned: Shot
  review: { held: Shot; settled: Shot }
  sentBack: { what: string; amount: string; held: Shot; back: Shot; use: string }[]
  replayed: { said: string[]; checkout: string; payment: string; reviews: number }
  endedReview: { held: Shot; settled: Shot }
  onTheWay: { refused: string; first: Shot; paid: Shot; tooLong: { first: string; second: string } }
  onlyOpened: { first: string; second: string; atHoldEnd: Shot; cancelled: { first: string; second: string } }
  justPaid: { refused: string; first: Shot; checkouts: number; retry: { status: number; same: boolean; checkout: string }; others: { first: string; second: string; pieces: Record<string, number>; subtotal: number }; race: { refused: string; checkouts: number } }
  together: { asked: Refund[]; waiting: string[]; back: string[]; emails: string[]; paymentLate: Mail[]; refusedTwice: Bell[]; refusedAsked: number; secondNotYet: number; second: Bell[]; secondAsked: Refund[] }
  moved: { before: number; after: number }
  restart: { asked: number; checkout: string }
  broken: { charge: string; during: Shot; repaired: Shot; again: Shot; old: Shot }
  noWord: { late: Shot[]; review: Shot[]; cancelled: Shot }
  switched: { before: Shot; after: Shot }
  shipped: Shot
  noAddress: Shot
  promo: { paid: Shot; repaired: Shot; texts: string[]; use: string }
  messages: { first: OrderMessageDto[]; twice: string; again: OrderMessageDto[]; leftTeam: string; otherOrder: string; row: Mail; audit: string; erased: string[][]; noService: { shown: OrderMessageDto[]; refused: string; copies: number; old: boolean } }
}

const mail = (s: Shot, template: string) => s.mails.filter((m) => m.template === template)
const bell = (s: Shot, to: string, key: RegExp) => s.bells.filter((b) => b.to === to && key.test(b.key))
const one = <T>(rows: T[], what: string): T => {
  assert.equal(rows.length, 1, `exactly one ${what} (got ${rows.length})`)
  return rows[0]
}

if (!CHILD) {
  describe("order alerts: the buyer and the shop hear about every paid order (real server modules)", () => {
    let r: ChildResult

    before(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-order-alerts-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: {
            ...process.env,
            ORDER_ALERTS_CHILD: "run",
            NODE_ENV: "test",
            NODE_TEST_CONTEXT: "",
            YARD_DATA_DIR: dir,
            DATABASE_URL: "",
            YARD_PAYMENTS: "bachs",
            BACHS_SECRET_KEY: "sk_sandbox_order_alerts_test_key",
            BACHS_WEBHOOK_SECRET: "whsec_b3JkZXItYWxlcnRzLXRlc3Qtc2VjcmV0LTAwMQ==",
            EMAIL_PROVIDER: "",
          },
          encoding: "utf8",
          timeout: 240_000,
          maxBuffer: 32 * 1024 * 1024,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("{")).pop()
        assert.ok(line, `child printed no result:\n${out.slice(-3000)}`)
        r = JSON.parse(line) as ChildResult
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it("a paid order: the buyer's confirmation (email and bell), and the shop's new-order email and bell", () => {
      one(mail(r.paid, "order_confirmation"), "confirmation email")
      one(bell(r.paid, "u_oa_paid", /^order-confirmation:/), "confirmation bell")
      const shop = mail(r.paid, "brand_new_order")
      assert.deepEqual(shop.map((m) => m.to).sort(), ["owner@shop-a.test", "packer@shop-a.test"], "the members who pack orders, except the one who switched it off")
      const m = shop[0]
      assert.equal(m.vars.reference, r.paid.refs[0])
      assert.equal(m.vars.total, "₦25,000")
      assert.equal(m.vars.customer, "Ada")
      assert.equal(m.vars.city, "Lagos")
      const all = JSON.stringify(m.vars)
      for (const secret of ["0803 000 0000", "Admiralty", "Obi", "paid@buyer.test"]) assert.ok(!all.includes(secret), `the shop's email never carries the buyer's ${secret}`)
      const b = one(bell(r.paid, "b_oa_a", /^new-order:/), "Studio bell")
      assert.equal(b.category, "new_order")
      assert.equal(b.href, `/studio/orders/${r.paid.orders[0]}`)
      assert.equal(b.title, `New order ${r.paid.refs[0]}`)
    })

    it("a courier order: one email that also says to book the pickup, never a second one", () => {
      const m = mail(r.courier, "brand_new_order")
      assert.ok(m.length > 0)
      assert.equal(m[0].vars.courier, 1)
      assert.equal(m[0].vars.pickup, "missing")
      assert.equal(mail(r.courier, "brand_courier_book").length, 0)
    })

    it("no webhook and the buyer never comes back: Yard asks Bachs from a minute after the page opened, and the order is confirmed", () => {
      assert.equal(r.asked.early, "pending_payment", "not asked in the first minute")
      assert.equal(r.asked.paid.checkout, "paid")
      one(mail(r.asked.paid, "order_confirmation"), "confirmation email")
      one(mail(r.asked.paid, "brand_new_order").filter((m) => m.to === "owner@shop-a.test"), "new-order email")
      assert.deepEqual(r.asked.calls, [0, 1], "asked once, when it was due")
      assert.equal(r.asked.again, 0, "a paid checkout is never asked about again")
    })

    it("money on its way when the hold runs out: the checkout and its pieces are kept up to 2 hours, then it ends as before", () => {
      assert.equal(r.processing.atExpiry.checkout, "pending_payment")
      assert.equal(r.processing.atExpiry.payment, "initialized")
      assert.equal(r.processing.atExpiry.stock, "active")
      assert.ok(r.processing.heldFor >= 119 && r.processing.heldFor <= 130, `held about 2 hours past the hold (got ${r.processing.heldFor} min)`)
      assert.match(r.processing.webhook, /processing/, "Bachs' own expired event doesn't end it either")
      assert.equal(r.processing.tooLate.checkout, "expired")
      assert.equal(r.processing.tooLate.stock, "released")
    })

    it("a declined card while Bachs' page is still open: the order waits for the next try, and the next try confirms it", () => {
      assert.equal(r.declined.still.checkout, "pending_payment")
      assert.equal(r.declined.paid.checkout, "paid")
      one(mail(r.declined.paid, "order_confirmation"), "confirmation email")
    })

    it("paid after the order closed: found by asking, the buyer is told by email and bell that it is being refunded", () => {
      assert.ok(["expired", "failed"].includes(r.late.before.checkout))
      assert.equal(mail(r.late.before, "payment_late").length, 0)
      const m = one(mail(r.late.paid, "payment_late"), "late-payment email")
      assert.equal(m.to, "late@buyer.test")
      assert.equal(m.vars.amount, "₦25,000")
      const b = one(bell(r.late.paid, "u_oa_late", /^payment-late:/), "late-payment bell")
      assert.equal(b.category, "order_update")
      assert.equal(b.href, `/you/orders/${r.late.paid.orders[0]}`)
      assert.equal(mail(r.late.paid, "order_confirmation").length, 0, "never told it is confirmed")
      assert.equal(mail(r.late.paid, "brand_new_order").length, 0, "and the shop isn't told to pack it")
      assert.equal(r.late.refunded, "failed", "Bachs refused the refund (a Nigerian bank transfer)")
      const a = one(r.late.adminAfterRefusals, "bell for the people who can send it back by hand")
      assert.equal(a.category, "system_alert")
      assert.equal(a.href, `/admin/orders?order=${r.late.paid.orders[0]}`)
    })

    it("a payment Bachs had already sent back is never taken as paid", () => {
      assert.notEqual(r.returned.checkout, "paid")
      assert.equal(mail(r.returned, "order_confirmation").length, 0)
      assert.equal(mail(r.returned, "brand_new_order").length, 0)
    })

    it("held for review: the buyer hears it arrived and not to pay again, finance gets a bell, and the confirmation follows", () => {
      assert.equal(r.review.held.checkout, "review")
      const m = one(mail(r.review.held, "payment_review"), "review email")
      assert.equal(m.to, "review@buyer.test")
      one(bell(r.review.held, "u_oa_review", /^payment-review:/), "review bell")
      const a = one(bell(r.review.held, "u_oa_finance", /^payment-review:/), "finance bell")
      assert.equal(a.href, `/admin/orders?order=${r.review.held.orders[0]}`)
      assert.equal(mail(r.review.held, "order_confirmation").length, 0)
      assert.equal(r.review.settled.checkout, "paid")
      one(mail(r.review.settled, "order_confirmation"), "confirmation once it is settled")
      one(mail(r.review.settled, "payment_review"), "review email, still one")
      assert.deepEqual(r.review.settled.left, [4, 0], "its hold had run out meanwhile: the piece is sold all the same")
    })

    it("held for review, then sent back by Bachs: the order closes, the pieces and the code are free again, and the buyer is told", () => {
      assert.deepEqual(r.sentBack.map((x) => [x.what, x.amount]), [["refunded", "25000.00"], ["auto_refunded", "25000.00"], ["refunded", "24900.00"], ["auto_refunded", "24900.00"]])
      for (const x of r.sentBack) {
        const what = `${x.what} ${x.amount}`
        assert.equal(x.held.checkout, "review", what)
        assert.deepEqual([x.back.checkout, x.back.payment, x.back.order, x.back.stock, x.back.left, x.use], ["failed", "failed", "failed/cancelled", "released", [5, 0], "released"], what)
        assert.deepEqual(x.back.mails.map((m) => m.template).sort(), ["payment_late", "payment_review"], `${what}: nobody is told it is confirmed, or to pack it`)
        const m = one(mail(x.back, "payment_late"), "email that it went back")
        assert.deepEqual([m.vars.returned, m.vars.amount], [1, x.amount === "25000.00" ? "₦25,000" : "₦24,900"], "what the buyer had paid")
        one(x.back.bells.filter((b) => b.to.startsWith("u_oa_back") && /was sent back$/.test(b.title)), "bell that it went back")
      }
    })

    it("an old answer replayed by hand asks Bachs again: a payment that went back stays closed", () => {
      assert.deepEqual(r.replayed, { said: ["processed"], checkout: "failed", payment: "failed", reviews: 1 })
    })

    it("closed, then held for review, then settled: still a late payment, so no piece is taken and the money goes back", () => {
      assert.deepEqual([r.endedReview.held.checkout, r.endedReview.held.order, r.endedReview.held.left], ["review", "failed/cancelled", [5, 0]])
      const s = r.endedReview.settled
      assert.deepEqual([s.checkout, s.payment, s.order, s.stock, s.left], ["expired", "succeeded", "paid/cancelled", "released", [5, 0]])
      assert.match(s.reason ?? "", /^Paid after the checkout ended/)
      assert.equal(one(mail(s, "payment_late"), "late-payment email").vars.returned, 0)
      assert.equal(mail(s, "order_confirmation").length + mail(s, "brand_new_order").length, 0)
    })

    it("a new checkout while an earlier payment is on its way is refused, and the earlier one is confirmed; after 2 hours it is replaced as before", () => {
      assert.equal(r.onTheWay.refused, "409 Your earlier payment is still being confirmed, so there's no need to pay again. You'll find it in Your orders.")
      assert.deepEqual([r.onTheWay.first.checkout, r.onTheWay.first.payment, r.onTheWay.first.stock], ["pending_payment", "initialized", "active"])
      assert.equal(r.onTheWay.paid.checkout, "paid")
      one(mail(r.onTheWay.paid, "order_confirmation"), "confirmation email")
      assert.equal(mail(r.onTheWay.paid, "payment_late").length, 0)
      assert.deepEqual(r.onTheWay.tooLong, { first: "expired", second: "pending_payment" })
    })

    it("a bank transfer page that was only opened holds nothing back: a new checkout replaces it, and its hold ends on time", () => {
      assert.deepEqual([r.onlyOpened.first, r.onlyOpened.second], ["expired", "pending_payment"])
      assert.deepEqual([r.onlyOpened.atHoldEnd.checkout, r.onlyOpened.atHoldEnd.stock], ["failed", "released"])
    })

    it("an order the buyer cancelled while its money was on its way doesn't stop their next one", () => {
      assert.deepEqual(r.onlyOpened.cancelled, { first: "expired", second: "pending_payment" })
    })

    it("a late payment for two shops goes back whole, in the one refund Bachs allows, and each order says so", () => {
      const t = r.together
      assert.deepEqual(t.asked, [{ charge: "chg_together" }], "one refund, of everything (no amount)")
      assert.deepEqual(t.waiting, ["pending", "pending"])
      assert.deepEqual(t.back, ["refunded 2500000", "refunded 2500000"])
      assert.deepEqual(t.emails, ["₦25,000", "₦25,000"])
      assert.equal(one(t.paymentLate, "late-payment email").vars.amount, "₦50,000")
    })

    it("a refund for two shops that Bachs keeps refusing: finance hears about both, once", () => {
      assert.equal(r.together.refusedAsked, 5)
      assert.equal(r.together.refusedTwice.length, 2)
      assert.equal(new Set(r.together.refusedTwice.map((b) => b.href)).size, 2)
    })

    it("a payment that already had its one refund: finance sends the rest by hand, once that refund is through", () => {
      assert.deepEqual(r.together.secondAsked, [{ charge: "chg_second", amount: "25000.00" }], "never asked twice")
      assert.equal(r.together.secondNotYet, 0, "the first one may still fail, and then Yard can send both")
      const b = one(r.together.second, "bell for the second shop's order")
      assert.match(b.title, /^Refund by hand: order YRD-/)
      assert.match(b.body, /₦25,000/)
    })

    it("a new checkout that finds the earlier one just paid is refused when it has the same piece, and nothing is created", () => {
      const said = "409 Your earlier payment just went through, so there's no need to pay again. You'll find it in Your orders."
      assert.equal(r.justPaid.refused, said)
      assert.equal(r.justPaid.first.checkout, "paid")
      one(mail(r.justPaid.first, "order_confirmation"), "confirmation email")
      assert.equal(r.justPaid.checkouts, 1, "only the paid one")
      assert.deepEqual(r.justPaid.retry, { status: 200, same: true, checkout: "paid" }, "the same key still gets its own checkout back")
      assert.deepEqual(r.justPaid.race, { refused: said, checkouts: 1 }, "also when the payment lands at the very last moment")
    })

    it("an earlier payment for other pieces doesn't stop a new checkout, which takes the cart as it is after that", () => {
      assert.deepEqual(r.justPaid.others, { first: "paid", second: "pending_payment", pieces: { v_oa_other: 3 }, subtotal: 3 * 2_500_000 })
    })

    it("after a restart the buyer who has just paid is asked about before the checkouts that ended", () => {
      assert.deepEqual(r.restart, { asked: 40, checkout: "paid" })
    })

    it("a message that can't be written never stops the payment, nor the other messages; it is written later, once", () => {
      assert.equal(r.broken.during.checkout, "paid", r.broken.charge)
      assert.equal(mail(r.broken.during, "order_confirmation").length, 0, "the email is what failed")
      one(bell(r.broken.during, "u_oa_broken", /^order-confirmation:/), "bell, written all the same")
      assert.equal(mail(r.broken.during, "brand_new_order").length, 0)
      one(mail(r.broken.repaired, "order_confirmation"), "confirmation from the safety job")
      assert.equal(mail(r.broken.repaired, "brand_new_order").length, 2)
      assert.equal(r.broken.again.mails.length, r.broken.repaired.mails.length, "running it again adds nothing")
      assert.equal(r.broken.old.mails.length, 0, "an order paid before this shipped is left alone")
      assert.equal(r.broken.old.bells.length, 0)
    })

    it("the same for a late payment and one held for review: what couldn't be written comes later, once", () => {
      const [during, repaired, again] = r.noWord.late
      assert.equal(during.order, "paid/cancelled")
      assert.equal(mail(during, "payment_late").length, 0)
      one(mail(repaired, "payment_late"), "late-payment email from the safety job")
      one(mail(again, "payment_late"), "late-payment email, still one")
      one(bell(again, "u_oa_wordlate", /^payment-late:/), "late-payment bell")
      const [held, told, still] = r.noWord.review
      assert.deepEqual([held.checkout, mail(held, "payment_review").length, bell(held, "u_oa_finance", /^payment-review:/).length], ["review", 0, 0])
      for (const s of [told, still]) {
        one(mail(s, "payment_review"), "review email")
        one(bell(s, "u_oa_wordreview", /^payment-review:/), "review bell")
        one(bell(s, "u_oa_finance", /^payment-review:/), "finance bell")
      }
      assert.equal(mail(r.noWord.cancelled, "payment_late").length, 0, "a paid order the buyer cancelled isn't a late payment")
      one(mail(r.noWord.cancelled, "order_cancelled"), "cancellation email")
    })

    it("a courier order the last release told the shop about (Book the courier pickup) isn't told again", () => {
      assert.equal(r.switched.before.mails.length, 1)
      assert.equal(mail(r.switched.after, "brand_courier_book").length, 1)
      assert.equal(mail(r.switched.after, "brand_new_order").length, 0)
      one(bell(r.switched.after, "b_oa_a", /^new-order:/), "Studio bell, which it never had")
      one(mail(r.switched.after, "order_confirmation"), "confirmation email")
    })

    it("an order that is already on its way: the buyer still gets the confirmation, the shop isn't told to pack it", () => {
      one(mail(r.shipped, "order_confirmation"), "confirmation email")
      assert.equal(mail(r.shipped, "brand_new_order").length, 0)
      assert.equal(bell(r.shipped, "b_oa_a", /^new-order:/).length, 0)
    })

    it("a shop whose people change their addresses isn't sent its last orders again", () => {
      assert.ok(r.moved.before > 0)
      assert.equal(r.moved.after, r.moved.before)
    })

    it("a promo code: the buyer's and the shop's emails say what it took off, also when the safety job writes them, and no VAT", () => {
      for (const s of [r.promo.paid, r.promo.repaired]) {
        const buyer = one(mail(s, "order_confirmation"), "confirmation email")
        const shop = mail(s, "brand_new_order")
        assert.equal(shop.length, 2)
        for (const m of [buyer, ...shop]) {
          const items = JSON.parse(String(m.vars.items)) as { subtotal: string; discount?: string; discountLabel?: string; vat?: string; total: string }
          assert.deepEqual([items.subtotal, items.discountLabel, items.discount, items.vat, items.total], ["₦27,500", "Promo WELCOME10", "₦2,500", undefined, "₦25,000"])
        }
        for (const m of shop) assert.deepEqual([m.vars.promoCode, m.vars.discount, m.vars.total], ["WELCOME10", "₦2,500", "₦25,000"])
      }
      assert.equal(r.promo.texts.length, 3)
      for (const t of r.promo.texts) {
        assert.match(t, /Promo WELCOME10: −₦2,500/)
        assert.doesNotMatch(t, /VAT/)
      }
      assert.equal(r.promo.use, "confirmed")
    })

    it("an account without a usable address: the bell still comes, and the order is paid", () => {
      assert.equal(r.noAddress.checkout, "paid")
      one(bell(r.noAddress, "u_oa_noaddr", /^order-confirmation:/), "bell")
      assert.equal(mail(r.noAddress, "order_confirmation").every((m) => m.status === "failed"), true)
    })

    it("Control Center lists an order's emails, masked, with the plain reason, and sends one again", () => {
      const m = r.messages
      assert.deepEqual(
        m.first.map((x) => [x.to, x.what, x.address, x.status, x.reason, x.canSend]).sort(),
        [
          ["buyer", "Order confirmed", "p•••@buyer.test", "not_sent", "The address Yard sends from isn't verified with the email service.", true],
          ["shop", "New order", "o•••@shop-a.test", "sent", null, true],
          ["shop", "New order", "p•••@shop-a.test", "waiting", "The email service's sending limit is used up.", false],
        ].sort(),
      )
      assert.ok(!JSON.stringify(m.first).includes("paid@"), "no address in full")
      const confirmations = m.again.filter((x) => x.what === "Order confirmed")
      assert.deepEqual(confirmations.map((x) => [x.address, x.status, x.canSend]), [["p•••@buyer.test", "not_sent", false], ["n•••@mail.test", "waiting", false]], "the first try stays on record; the new one goes to the buyer's address of today")
      assert.match(m.row.key, /^order-confirmation:.*:again:1$/)
      assert.equal(m.row.vars.reference, one(mail(r.paid, "order_confirmation"), "confirmation").vars.reference)
      assert.equal(m.twice, "This email is already on its way.")
      assert.equal(m.leftTeam, "That person is no longer in the shop's team.")
      assert.equal(m.otherOrder, "404")
      assert.ok(m.audit.includes("n•••@mail.test") && !m.audit.includes("new@mail.test"), m.audit)
    })

    it("no email service on the server: the email goes by itself later, so it isn't sent again before", () => {
      const { shown, refused, copies, old } = r.messages.noService
      const said = "No email service is set up on the server. This email goes out by itself once there is one."
      const m = one(shown.filter((x) => x.what === "Order confirmed"), "confirmation")
      assert.deepEqual([m.status, m.reason, m.canSend], ["not_sent", said, false])
      assert.equal(refused, said)
      assert.equal(copies, 1)
      assert.equal(old, true, "one too old to go out by itself can be sent")
    })

    it("a deleted buyer's name and city leave the shop's new-order emails", () => {
      assert.equal(r.messages.erased.length, 2)
      for (const keys of r.messages.erased) assert.ok(!keys.includes("customer") && !keys.includes("city") && keys.includes("total"))
    })
  })
} else {
  async function run(): Promise<ChildResult> {
    /* Bachs' API, answered here: checkout sessions by id, and refunds refused as for a Nigerian bank transfer, except those of `refundable` charges. */
    const refundsAsked: Refund[] = []
    const refundable = new Set<string>()
    const sessions = new Map<string, unknown>()
    const asked = new Map<string, number>()
    /** What else happens while Yard waits for the answer about a session. */
    const meanwhile = new Map<string, () => Promise<unknown>>()
    let pages = 0
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url instanceof Request ? url.url : url))
      const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
      const id = /\/v1\/checkout-sessions\/([\w-]+)$/.exec(u.pathname)?.[1]
      if (id && (init?.method ?? "GET") === "GET") {
        asked.set(id, (asked.get(id) ?? 0) + 1)
        await meanwhile.get(id)?.()
        return sessions.has(id) ? reply(200, sessions.get(id)) : reply(404, { error: "not found" })
      }
      if (u.pathname.endsWith("/v1/checkout-sessions")) return reply(200, { checkout_id: `cs_new_${++pages}`, checkout_url: `https://checkout.bachs.test/new-${pages}` })
      if (u.pathname.endsWith("/v1/refunds")) {
        const body = JSON.parse(String(init?.body)) as { charge_id: string; amount?: string }
        refundsAsked.push({ charge: body.charge_id, ...(body.amount ? { amount: body.amount } : {}) })
        if (refundable.has(body.charge_id)) return reply(200, { refund_id: `rfnd_${body.charge_id}`, charge_id: body.charge_id, status: "processing" })
      }
      if (u.pathname.includes("/refunds")) return reply(422, { error_code: "REFUND_NOT_SUPPORTED", detail: "Refunds are not supported for this charge." })
      return reply(503, { error: `no answer for ${u.pathname}` })
    }) as typeof fetch

    const { and, eq, inArray, sql } = await import("drizzle-orm")
    const { db, withTx } = await import("../db")
    const { brandMembers, brands } = await import("../db/schema/brands")
    const { adminMembers, appMeta, users } = await import("../db/schema/people")
    const { cartLines, carts, checkouts, payments, providerEvents, refunds } = await import("../db/schema/payments")
    const { shippingMethods, shippingProfiles, shippingRates, shippingZones } = await import("../db/schema/shipping")
    const { sweepExpiredHolds } = await import("../catalog/stock")
    const { orderRefs } = await import("../db/schema/orders")
    const { orderRefunds, orderStates } = await import("../db/schema/orders-v3")
    const { emailOutbox, studioPushPreferences } = await import("../db/schema/engagement")
    const { catalogCategories, catalogProducts, catalogVariants, stockHolds } = await import("../db/schema/catalog")
    const { applyCharge, processEvent, recordProviderEvent } = await import("../payments/events")
    const { expireCheckouts, startCheckout, startCheckoutBody, verifyPaymentReference } = await import("../payments/checkout")
    const { minorToBachsAmount } = await import("../payments/bachs-core")
    const paymentJobs = (await import("../payments")).jobs as Record<string, ((opts?: { now?: Date }) => Promise<unknown>) | undefined>
    const { eraseCustomerData, jobs: ownJobs, orderMessages, sendMessageAgain } = await import("./index")
    const { yard } = await import("../state")
    const { promoCodes, promoUses } = await import("../db/schema/promo-codes")
    const { takePromoUses } = await import("../promo-codes/uses")
    const { renderEmail } = await import("../email/templates")
    const { auditLog, notifications } = await import("../db/schema/platform")
    const orderJobs = ownJobs as Record<string, (() => Promise<unknown>) | undefined>
    const { createOrdersFromCheckout } = await import("./checkout")
    const { cancelOrder } = await import("./cancel")
    const { completeDue, retryCancelledRefunds } = await import("./jobs")
    const d = await db()

    const buyers = ["wordlate", "wordreview", "changed", "switched", "shipped", "opened", "openedend", "cancelled", "together", "refused", "second", "paid", "courier", "asked", "processing", "declined", "late", "returned", "review", "broken", "old", "noaddr", "promo", "back1", "back2", "back3", "back4", "ended", "ontheway", "justpaid", "otherpieces", "race", "ended40", "restart"]
    await d.insert(users).values([
      ...buyers.map((b) => ({ id: `u_oa_${b}`, kind: "shopper", name: "Ada Obi", email: b === "noaddr" ? "no address" : `${b}@buyer.test`, demo: false })),
      { id: "u_oa_owner", kind: "brand_staff", name: "Tobi", email: "owner@shop-a.test", demo: false },
      { id: "u_oa_packer", kind: "brand_staff", name: "Bola", email: "packer@shop-a.test", demo: false },
      { id: "u_oa_quiet", kind: "brand_staff", name: "Kemi", email: "quiet@shop-a.test", demo: false },
      { id: "u_oa_writer", kind: "brand_staff", name: "Sade", email: "writer@shop-a.test", demo: false },
      { id: "u_oa_finance", kind: "admin", name: "Funmi", email: "finance@yard.test", demo: false },
    ])
    await d.insert(adminMembers).values({ userId: "u_oa_finance", role: "finance" })
    await d.insert(brands).values({ id: "b_oa_a", handle: "b_oa_a", name: "Danfo Studio", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    await d.insert(brands).values({ id: "b_oa_b", handle: "b_oa_b", name: "Harmattan", city: "Abuja", citySlug: "abuja", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    await d.insert(brandMembers).values([
      { id: "bm_oa_1", brandId: "b_oa_a", userId: "u_oa_owner", role: "owner" },
      { id: "bm_oa_2", brandId: "b_oa_a", userId: "u_oa_packer", role: "fulfilment" },
      { id: "bm_oa_3", brandId: "b_oa_a", userId: "u_oa_quiet", role: "fulfilment" },
      { id: "bm_oa_4", brandId: "b_oa_a", userId: "u_oa_writer", role: "designer" },
    ])
    // One member switched "New orders by email" off.
    if ("ordersEmail" in studioPushPreferences) await d.insert(studioPushPreferences).values({ brandId: "b_oa_a", userId: "u_oa_quiet", ordersEmail: false } as never)
    await d.insert(catalogCategories).values({ slug: "tees", name: "Tees" }).onConflictDoNothing()
    await d.insert(catalogProducts).values({ id: "p_oa", brandId: "b_oa_a", slug: "boxy-tee", title: "Boxy Tee", categorySlug: "tees", status: "published", priceMinor: 2_500_000, currency: "NGN" })

    const min = 60_000
    const TOTAL = 2_500_000
    let n = 0
    type Placed = { key: string; checkoutId: string; ref: string; session: string; orders: string[] }

    /** A checkout as CHECKOUT leaves it with Bachs' page open: the orders, the stock hold, the payment waiting. */
    async function place(buyer: string, opts: { openedMinAgo?: number; holdEndsInMin?: number; courier?: boolean; promoId?: string; twoShops?: boolean } = {}): Promise<Placed> {
      const i = ++n
      const key = `oa_${String(i).padStart(3, "0")}`
      const customerId = `u_oa_${buyer}`
      const checkoutId = `co_${key}`
      const opened = new Date(Date.now() - (opts.openedMinAgo ?? 0) * min)
      const variantId = `v_${key}`
      const shipping = opts.courier ? 200_000 : 0
      const courier = opts.courier ? { courier: { provider: "shipbubble", quoteId: `cq_${key}`, courierId: "gigl", serviceCode: "gigl", name: "GIG", amountMinor: shipping, currency: "NGN", eta: null } } : {}
      // With a code the full price is ₦2,500 more and the code takes it off, so the total stays the same.
      const off = opts.promoId ? 250_000 : 0
      const promo = off ? { discountMinor: off, promoCode: "WELCOME10" } : {}
      const groups: ({ brandId: string } & Record<string, unknown>)[] = [{ brandId: "b_oa_a", lines: [{ variantId, productId: "p_oa", title: "Boxy Tee — L", qty: 1, unitMinor: TOTAL - shipping + off, ...(off ? { discountMinor: off } : {}) }], shippingMinor: shipping, shippingService: "standard", subtotalMinor: TOTAL - shipping, totalMinor: TOTAL, ...promo, ...courier }]
      if (opts.twoShops) groups.push({ ...groups[0], brandId: "b_oa_b" })
      const total = TOTAL * groups.length
      const shipTo = { country: "NG", city: "Lagos", name: "Ada Obi", line1: "12 Admiralty Way", phone: "0803 000 0000" }
      await d.insert(catalogVariants).values({ id: variantId, productId: "p_oa", brandId: "b_oa_a", sku: `sku-${key}`, options: { Size: "L" }, onHand: 5, held: 1 })
      const orders = await withTx(async (tx) => {
        await tx.insert(checkouts).values({ id: checkoutId, customerId, idempotencyKey: key, requestHash: "h", status: "pending_payment", currency: "NGN", subtotalMinor: total - shipping, shippingMinor: shipping, totalMinor: total, holdKey: `hold_${key}`, groups, shipTo, createdAt: opened, updatedAt: opened, expiresAt: new Date(Date.now() + (opts.holdEndsInMin ?? 30) * min) })
        const { orderIds } = await createOrdersFromCheckout(tx, { checkoutId, customerId, currency: "NGN", groups: groups as never, shipTo })
        if (opts.promoId) await takePromoUses(tx, { customerId, checkoutId, currency: "NGN", applied: [{ promoId: opts.promoId, brandId: "b_oa_a", code: "WELCOME10", label: "₦2,500 off", discountMinor: off, lines: [{ variantId, discountMinor: off }] }], orderIdByBrand: new Map([["b_oa_a", orderIds[0]]]) })
        await tx.update(checkouts).set({ orderIds }).where(eq(checkouts.id, checkoutId))
        await tx.insert(payments).values({ id: `pay_${key}`, checkoutId, customerId, provider: "bachs", reference: `ref_${key}`, status: "initialized", amountMinor: total, currency: "NGN", accessCode: `cs_${key}`, authorizationUrl: `https://checkout.bachs.test/${key}`, createdAt: opened, updatedAt: opened })
        await tx.insert(stockHolds).values({ id: `sh_${key}`, holdKey: `hold_${key}`, variantId, qty: 1, status: "active", expiresAt: new Date(Date.now() + ((opts.holdEndsInMin ?? 30) + 5) * min) })
        return orderIds
      })
      return { key, checkoutId, ref: `ref_${key}`, session: `cs_${key}`, orders }
    }
    /** What Bachs' API says about a checkout from now on. */
    const bachsSays = (c: Placed, session: string, charge?: { status: string; substatus?: string; amount?: string }) =>
      sessions.set(c.session, { checkout_id: c.session, status: session, payment_status: null, amount: "25000.00", currency: "NGN", reference: c.ref, charge: charge ? { id: `chg_${c.key}`, amount: "25000.00", currency: "NGN", payment_method: "bank_transfer", ...charge, succeeded_at: charge.status === "succeeded" ? new Date().toISOString() : null } : null })
    const paidCharge = (c: Placed) => ({ reference: c.ref, status: "success" as const, providerStatus: "succeeded", amountMinor: TOTAL, currency: "NGN", providerTxnId: `chg_${c.key}`, paidAt: new Date(), channel: "card", reason: null, raw: {} })

    async function shot(c: Placed, buyer: string): Promise<Shot> {
      const [co] = await d.select().from(checkouts).where(eq(checkouts.id, c.checkoutId))
      const [pay] = await d.select().from(payments).where(eq(payments.reference, c.ref))
      const [hold] = await d.select().from(stockHolds).where(eq(stockHolds.holdKey, `hold_${c.key}`))
      const refs = await d.select({ id: orderRefs.id, reference: orderRefs.reference }).from(orderRefs)
      const [state] = await d.select().from(orderStates).where(eq(orderStates.orderRefId, c.orders[0]))
      const [variant] = await d.select({ onHand: catalogVariants.onHand, held: catalogVariants.held }).from(catalogVariants).where(eq(catalogVariants.id, hold?.variantId ?? ""))
      const mine = (key: string) => key.includes(c.checkoutId) || key.includes(`pay_${c.key}`) || c.orders.some((o) => key.includes(o))
      const mails = (await d.select().from(emailOutbox)).filter((m) => mine(m.dedupeKey) || m.toEmail === `${buyer}@buyer.test`).map((m) => ({ key: m.dedupeKey, template: m.template, to: m.toEmail, status: m.status, vars: m.vars as Record<string, string | number> }))
      const bells = (await d.select().from(notifications)).filter((b) => mine(b.eventKey) || b.recipientId === `u_oa_${buyer}`).map((b) => ({ key: b.eventKey, to: b.recipientId, category: b.category, title: b.title, body: b.body, href: b.href }))
      return { checkout: co.status, reason: co.failureReason, payment: pay.status, orders: c.orders, refs: c.orders.map((o) => refs.find((x) => x.id === o)!.reference), order: `${state.paymentStatus}/${state.fulfilmentStatus}`, stock: hold?.status ?? "none", left: variant ? [variant.onHand, variant.held] : [], mails, bells }
    }
    const cancelByBuyer = (orderRefId: string, buyer: string) => withTx((tx) => cancelOrder(tx, { orderRefId, actor: { kind: "shopper", id: `u_oa_${buyer}` }, reason: "Changed my mind", restock: true, idempotencyKey: `cancel-${orderRefId}`, customerId: `u_oa_${buyer}` }))
    const settle = async (now = new Date()) => paymentJobs.settlePending?.({ now })
    const statusOf = async (c: Placed) => (await d.select({ s: checkouts.status }).from(checkouts).where(eq(checkouts.id, c.checkoutId)))[0].s

    // 1 and 2. Paid the ordinary way; and a courier order.
    const c1 = await place("paid")
    await withTx((tx) => applyCharge(tx, paidCharge(c1)))
    const c2 = await place("courier", { courier: true })
    await withTx((tx) => applyCharge(tx, paidCharge(c2)))

    // 3. No webhook, and the buyer never comes back.
    const c3 = await place("asked", { openedMinAgo: 0 })
    bachsSays(c3, "completed", { status: "succeeded" })
    const opened = Date.now()
    await settle(new Date(opened + 0.5 * min))
    const early = await statusOf(c3)
    const calls = [asked.get(c3.session) ?? 0]
    await settle(new Date(opened + 1.2 * min))
    calls.push(asked.get(c3.session) ?? 0)
    const askedPaid = await shot(c3, "asked")
    const before3 = asked.get(c3.session) ?? 0
    await settle(new Date(opened + 3 * min))
    const again3 = (asked.get(c3.session) ?? 0) - before3

    // 4. The transfer is being processed when the hold runs out: Bachs closes the page, the money is on its way.
    const c4 = await place("processing", { openedMinAgo: 31, holdEndsInMin: -1 })
    bachsSays(c4, "expired", { status: "processing" })
    await expireCheckouts()
    const atExpiry = await shot(c4, "processing")
    const [hold4] = await d.select().from(stockHolds).where(eq(stockHolds.holdKey, `hold_${c4.key}`))
    const [co4] = await d.select().from(checkouts).where(eq(checkouts.id, c4.checkoutId))
    const heldFor = Math.round((hold4.expiresAt.getTime() - co4.expiresAt.getTime()) / min)
    const payload = { id: `evt_${c4.key}`, type: "checkout.expired", data: { checkout_id: c4.session, reference: c4.ref } }
    const ev = await recordProviderEvent({ provider: "bachs", source: "webhook", payload, rawBody: JSON.stringify(payload), signatureValid: true })
    const webhook = JSON.stringify(await processEvent(ev.id))
    await expireCheckouts(new Date(Date.now() + 125 * min))
    const tooLate = await shot(c4, "processing")

    // 5. A declined card with the page still open, then a card that works.
    const c5 = await place("declined", { openedMinAgo: 3 })
    bachsSays(c5, "open", { status: "failed" })
    await verifyPaymentReference(c5.ref)
    const still = await shot(c5, "declined")
    bachsSays(c5, "completed", { status: "succeeded" })
    await verifyPaymentReference(c5.ref).catch(() => null)
    const declinedPaid = await shot(c5, "declined")

    // 6. Expired unpaid, and the money lands an hour later with nobody telling Yard. Bachs can't refund it.
    const c6 = await place("late", { openedMinAgo: 31, holdEndsInMin: -1 })
    bachsSays(c6, "expired")
    await expireCheckouts()
    const lateBefore = await shot(c6, "late")
    // The hourly job has closed the unpaid order by then: the late money has to open it again, or nobody would send it back.
    await completeDue(Date.now(), c6.orders)
    bachsSays(c6, "completed", { status: "succeeded" })
    await settle(new Date(Date.now() + 70 * min))
    const latePaid = await shot(c6, "late")
    for (let i = 0; i < 6; i++) await retryCancelledRefunds(c6.orders)
    const [refund6] = await d.select({ s: orderRefunds.status }).from(orderRefunds).where(eq(orderRefunds.orderRefId, c6.orders[0]))
    const adminAfterRefusals = (await d.select().from(notifications).where(and(eq(notifications.recipientId, "u_oa_finance"), sql`${notifications.eventKey} like ${`%${c6.orders[0]}%`}`))).map((b) => ({ key: b.eventKey, to: b.recipientId, category: b.category, title: b.title, body: b.body, href: b.href }))

    // 7. Bachs sent the money straight back.
    const c7 = await place("returned", { openedMinAgo: 3 })
    bachsSays(c7, "completed", { status: "auto_refunded" })
    await verifyPaymentReference(c7.ref).catch(() => null)
    const returned = await shot(c7, "returned")

    // 8. Accepted on other terms: held for a person, then settled in full.
    const c8 = await place("review", { openedMinAgo: 3 })
    bachsSays(c8, "completed", { status: "accepted" })
    await verifyPaymentReference(c8.ref)
    const held = await shot(c8, "review")
    // It takes longer than the stock hold lasts.
    await d.update(stockHolds).set({ expiresAt: new Date(Date.now() - min) }).where(eq(stockHolds.holdKey, `hold_${c8.key}`))
    await sweepExpiredHolds()
    await withTx((tx) => applyCharge(tx, paidCharge(c8)))
    const settled = await shot(c8, "review")

    // 9. The outbox refuses to be written while the payment is recorded.
    await d.execute(sql.raw(`create function oa_no_mail() returns trigger language plpgsql as $$ begin raise exception 'outbox is down'; end $$`))
    await d.execute(sql.raw(`create trigger oa_no_mail before insert on email_outbox for each row execute function oa_no_mail()`))
    const c9 = await place("broken")
    const charge = await withTx((tx) => applyCharge(tx, paidCharge(c9))).then(
      (x) => x.status,
      (e) => `threw: ${(e as Error).message}`,
    )
    const during = await shot(c9, "broken")
    // Late, and held for review, while nothing can be written; the review's bells are lost with its email.
    const w4 = await place("wordlate", { openedMinAgo: 31, holdEndsInMin: -1 })
    bachsSays(w4, "expired")
    await expireCheckouts(new Date(), { checkoutId: w4.checkoutId })
    await withTx((tx) => applyCharge(tx, paidCharge(w4)))
    const wordLate = [await shot(w4, "wordlate")]
    const w5 = await place("wordreview")
    await withTx((tx) => applyCharge(tx, { ...paidCharge(w5), review: "Bachs accepted the payment as accepted" }))
    await d.delete(notifications).where(eq(notifications.eventKey, `payment-review:pay_${w5.key}`))
    const wordReview = [await shot(w5, "wordreview")]
    await d.execute(sql.raw(`drop trigger oa_no_mail on email_outbox`))
    // Paid, then cancelled by the buyer; its refund is under way.
    refundable.add("chg_changed")
    const w6 = await place("changed")
    await withTx((tx) => applyCharge(tx, { ...paidCharge(w6), providerTxnId: "chg_changed" }))
    await cancelByBuyer(w6.orders[0], "changed")
    // Paid under the last release, which told the shop to book the courier; and one already shipped when its messages are looked for.
    const lose = (c: Placed) => Promise.all([d.delete(emailOutbox).where(sql`${emailOutbox.dedupeKey} like ${`%${c.checkoutId}%`} or ${emailOutbox.dedupeKey} like ${`%${c.orders[0]}%`}`), d.delete(notifications).where(sql`${notifications.eventKey} like ${`%${c.checkoutId}%`} or ${notifications.eventKey} like ${`%${c.orders[0]}%`}`)])
    const w7 = await place("switched", { courier: true })
    await withTx((tx) => applyCharge(tx, paidCharge(w7)))
    await lose(w7)
    await d.insert(emailOutbox).values({ id: "em_oa_book", template: "brand_courier_book", category: "orders", toEmail: "owner@shop-a.test", vars: {}, dedupeKey: `brand_courier_book:paid:${w7.orders[0]}:owner@shop-a.test`, status: "sent" })
    const switchedBefore = await shot(w7, "switched")
    const w8 = await place("shipped")
    await withTx((tx) => applyCharge(tx, paidCharge(w8)))
    await lose(w8)
    await d.update(orderStates).set({ fulfilmentStatus: "shipped" }).where(eq(orderStates.orderRefId, w8.orders[0]))
    await d.update(orderRefs).set({ status: "shipped" }).where(eq(orderRefs.id, w8.orders[0]))
    // An order paid before this shipped: its paid time is older than the marker the migration left.
    const old = await place("old")
    await withTx((tx) => applyCharge(tx, paidCharge(old)))
    await d.delete(emailOutbox).where(sql`${emailOutbox.dedupeKey} like ${`%${old.checkoutId}%`} or ${emailOutbox.dedupeKey} like ${`%${old.orders[0]}%`}`)
    await d.delete(notifications).where(sql`${notifications.eventKey} like ${`%${old.checkoutId}%`} or ${notifications.eventKey} like ${`%${old.orders[0]}%`}`)
    const [since] = await d.select().from(appMeta).where(eq(appMeta.key, "order_alerts_since"))
    if (since) await d.update(orderStates).set({ paidAt: new Date(Date.parse(String(since.value)) - 10 * min) }).where(eq(orderStates.checkoutId, old.checkoutId))
    await orderJobs.messages?.()
    const repaired = await shot(c9, "broken")
    wordLate.push(await shot(w4, "wordlate"))
    wordReview.push(await shot(w5, "wordreview"))
    await orderJobs.messages?.()
    const again = await shot(c9, "broken")
    wordLate.push(await shot(w4, "wordlate"))
    wordReview.push(await shot(w5, "wordreview"))
    const noWord = { late: wordLate, review: wordReview, cancelled: await shot(w6, "changed") }
    const switched = { before: switchedBefore, after: await shot(w7, "switched") }
    const shipped = await shot(w8, "shipped")
    const oldShot = await shot(old, "old")

    // 10. An account whose address can't take mail.
    const c10 = await place("noaddr")
    await withTx((tx) => applyCharge(tx, paidCharge(c10)))

    // 10b. An order with a promo code: paid, then its emails lost and written again by the safety job.
    await d.insert(promoCodes).values({ id: "pc_oa", brandId: "b_oa_a", code: "WELCOME10", discountType: "fixed", value: 250_000, currency: "NGN", startsOn: "2026-01-01" })
    const c12 = await place("promo", { promoId: "pc_oa" })
    await withTx((tx) => applyCharge(tx, paidCharge(c12)))
    const promoPaid = await shot(c12, "promo")
    await d.delete(emailOutbox).where(sql`${emailOutbox.dedupeKey} like ${`%${c12.checkoutId}%`} or ${emailOutbox.dedupeKey} like ${`%${c12.orders[0]}%`}`)
    await orderJobs.messages?.()
    const promoRepaired = await shot(c12, "promo")
    const promoTexts = promoRepaired.mails.map((m) => renderEmail(m.template as never, m.vars).text)
    const [promoUse] = await d.select({ s: promoUses.status }).from(promoUses).where(eq(promoUses.checkoutId, c12.checkoutId))

    // 10c. Held for review, and an hour later Bachs says the money went back: the same amount or another, asked for or by itself.
    const sentBack: ChildResult["sentBack"] = []
    for (const [i, [what, amount]] of [["refunded", "25000.00"], ["auto_refunded", "25000.00"], ["refunded", "24900.00"], ["auto_refunded", "24900.00"]].entries()) {
      const buyer = `back${i + 1}`
      const c = await place(buyer, { openedMinAgo: 3, promoId: "pc_oa" })
      bachsSays(c, "completed", { status: "accepted", amount })
      await verifyPaymentReference(c.ref)
      const inReview = await shot(c, buyer)
      bachsSays(c, "completed", { status: what, amount })
      await settle(new Date(Date.now() + 61 * min))
      const [use] = await d.select({ s: promoUses.status }).from(promoUses).where(eq(promoUses.checkoutId, c.checkoutId))
      sentBack.push({ what, amount, held: inReview, back: await shot(c, buyer), use: use.s })
    }

    // An admin replays the first answer about the last of them ("accepted") from Payment events.
    const back4 = (await d.select().from(checkouts).where(eq(checkouts.customerId, "u_oa_back4")))[0]
    const [pay4] = await d.select().from(payments).where(eq(payments.checkoutId, back4.id))
    const old4 = (await d.select().from(providerEvents).where(and(eq(providerEvents.subjectRef, pay4.reference), eq(providerEvents.eventType, "checkout.verified")))).filter((e) => JSON.stringify(e.payload).includes('"accepted"'))
    const said: string[] = []
    for (const e of old4) said.push((await processEvent(e.id, { force: true })).status)
    const replayed: ChildResult["replayed"] = {
      said,
      checkout: (await d.select().from(checkouts).where(eq(checkouts.id, back4.id)))[0].status,
      payment: (await d.select().from(payments).where(eq(payments.id, pay4.id)))[0].status,
      reviews: (await d.select().from(auditLog).where(and(eq(auditLog.action, "payment.review"), eq(auditLog.subjectId, pay4.id)))).length,
    }

    // 10d. Ended unpaid, the money lands on other terms, and Bachs settles it later.
    const c13 = await place("ended", { openedMinAgo: 31, holdEndsInMin: -1 })
    bachsSays(c13, "expired")
    await expireCheckouts()
    bachsSays(c13, "completed", { status: "accepted" })
    await settle(new Date(Date.now() + 70 * min))
    const endedHeld = await shot(c13, "ended")
    bachsSays(c13, "completed", { status: "succeeded" })
    await settle(new Date(Date.now() + 140 * min))
    const endedReview = { held: endedHeld, settled: await shot(c13, "ended") }

    // 10e. The bank says the transfer is on its way, and the buyer places the order again.
    await d.insert(shippingProfiles).values({ brandId: "b_oa_a", originCountry: "NG", originCity: "Lagos", timeZone: "Africa/Lagos", handlingMin: 1, handlingMax: 2, currency: "NGN" })
    await d.insert(shippingZones).values({ id: "sz_oa", brandId: "b_oa_a", name: "Domestic", kind: "domestic", countries: ["NG"] })
    await d.insert(shippingMethods).values({ id: "sm_oa", zoneId: "sz_oa", brandId: "b_oa_a", service: "standard", label: "Standard", transitMin: 1, transitMax: 3 })
    await d.insert(shippingRates).values({ id: "sr_oa", methodId: "sm_oa", minSubtotalMinor: 0, amountMinor: 200_000, currency: "NGN" })
    await d.insert(catalogVariants).values({ id: "v_oa_again", productId: "p_oa", brandId: "b_oa_a", sku: "sku-again", options: { Size: "M" }, onHand: 20 })
    let tries = 0
    const order = async (buyer = "ontheway", variantId = "v_oa_again") => {
      const who = { kind: "shopper" as const, sessionId: "s_oa", userId: `u_oa_${buyer}`, name: "Ada Obi", email: `${buyer}@buyer.test`, status: "active", createdAt: new Date(), demo: false } as Parameters<typeof startCheckout>[0]
      await d.delete(carts).where(eq(carts.customerId, who.userId))
      await d.insert(carts).values({ id: `cart_oa_${++tries}`, customerId: who.userId })
      await d.insert(cartLines).values({ id: `cl_oa_${tries}`, cartId: `cart_oa_${tries}`, variantId, qty: 1 })
      const body = startCheckoutBody.parse({ idempotencyKey: `idem-oa-${tries}`, currency: "NGN", shipTo: { name: "Ada Obi", line1: "12 Admiralty Way", city: "Lagos", country: "NG", phone: "+2348030000000" }, shipping: [{ brandId: "b_oa_a", service: "standard" }] })
      const start = () => startCheckout(who, body, { version: 2, legacyApp: false } as Parameters<typeof startCheckout>[2])
      const { view } = await start()
      const p = view.payment!
      const says = (session: string, status: string, more: { payment?: string; substatus?: string } = {}) => sessions.set(p.accessCode!, { checkout_id: p.accessCode, status: session, payment_status: more.payment ?? null, amount: minorToBachsAmount(view.totalMinor, "NGN"), currency: "NGN", reference: p.reference, charge: { id: `chg_new_${tries}`, amount: minorToBachsAmount(view.totalMinor, "NGN"), currency: "NGN", payment_method: "bank_transfer", status, substatus: more.substatus ?? null, succeeded_at: null } })
      const look = async (): Promise<Shot> => {
        const [hold] = await d.select().from(stockHolds).where(eq(stockHolds.holdKey, view.id))
        const s = await shot({ key: "none", checkoutId: view.id, ref: p.reference, session: p.accessCode!, orders: view.orderIds }, buyer)
        return { ...s, stock: hold.status }
      }
      return { id: view.id, session: p.accessCode!, says, look, start }
    }
    const refusedWith = (p: Promise<unknown>) => p.then(() => "a second checkout", (e) => `${(e as { status?: number }).status} ${(e as Error).message}`)
    const w1 = await order()
    w1.says("open", "processing")
    const refused = await refusedWith(order())
    const w1First = await w1.look()
    w1.says("completed", "succeeded")
    await settle(new Date(Date.now() + 2 * min))
    const w1Paid = await w1.look()
    const w2 = await order()
    w2.says("expired", "processing")
    await d.update(checkouts).set({ expiresAt: new Date(Date.now() - 121 * min) }).where(eq(checkouts.id, w2.id))
    const w3 = await order()
    const onTheWay = { refused, first: w1First, paid: w1Paid, tooLong: { first: (await w2.look()).checkout, second: (await w3.look()).checkout } }

    // 10e1. The buyer opened the bank transfer page and paid nothing: Bachs' `payment_status` is "processing" all the same.
    const transferPage = { payment: "processing", substatus: "awaiting_payment" }
    const o1 = await order("opened")
    o1.says("open", "open", transferPage)
    const o2 = await order("opened")
    const o3 = await order("openedend")
    o3.says("expired", "open", transferPage)
    await d.update(checkouts).set({ expiresAt: new Date(Date.now() - min) }).where(eq(checkouts.id, o3.id))
    await expireCheckouts(new Date(), { checkoutId: o3.id })
    // The money of this one is on its way, but the buyer has cancelled the order.
    const o4 = await order("cancelled")
    o4.says("open", "processing", { payment: "processing" })
    const [ref4] = await d.select({ id: orderStates.orderRefId }).from(orderStates).where(eq(orderStates.checkoutId, o4.id))
    await cancelByBuyer(ref4.id, "cancelled")
    const o5 = await order("cancelled")
    const onlyOpened: ChildResult["onlyOpened"] = { first: (await o1.look()).checkout, second: (await o2.look()).checkout, atHoldEnd: await o3.look(), cancelled: { first: (await o4.look()).checkout, second: (await o5.look()).checkout } }

    // 10e3. A late payment for two shops: Bachs takes one refund per payment.
    const refundPaid = async (charge: string) => {
      const [rf] = await d.select().from(refunds).where(eq(refunds.providerRef, `rfnd_${charge}`))
      const body = { id: `evt_refund_${charge}`, type: "refund.paid", data: { refund_id: `rfnd_${charge}`, charge_id: charge, reference: rf.id, status: "succeeded" } }
      const e = await recordProviderEvent({ provider: "bachs", source: "webhook", payload: body, rawBody: JSON.stringify(body), signatureValid: true })
      await processEvent(e.id)
    }
    const twoPaid = (c: Placed, charge: string) => ({ ...paidCharge(c), amountMinor: 2 * TOTAL, providerTxnId: charge })
    const refundsOf = async (c: Placed) => (await d.select({ s: orderRefunds.status }).from(orderRefunds).where(inArray(orderRefunds.orderRefId, c.orders))).map((x) => x.s)
    const byHand = async (c: Placed) => (await d.select().from(notifications).where(and(eq(notifications.recipientId, "u_oa_finance"), inArray(notifications.eventKey, c.orders.map((o) => `refund-stuck:${o}`))))).map((b) => ({ key: b.eventKey, to: b.recipientId, category: b.category, title: b.title, body: b.body, href: b.href }))
    const askedFor = (charge: string) => refundsAsked.filter((x) => x.charge === charge)
    const late2 = async (buyer: string, charge: string) => {
      const c = await place(buyer, { openedMinAgo: 31, holdEndsInMin: -1, twoShops: true })
      bachsSays(c, "expired")
      await expireCheckouts(new Date(), { checkoutId: c.checkoutId })
      await withTx((tx) => applyCharge(tx, twoPaid(c, charge)))
      return c
    }
    refundable.add("chg_together")
    const t1 = await late2("together", "chg_together")
    const waiting = await refundsOf(t1)
    await retryCancelledRefunds(t1.orders)
    await refundPaid("chg_together")
    const back = (await d.select().from(orderStates).where(inArray(orderStates.orderRefId, t1.orders))).map((x) => `${x.paymentStatus} ${x.refundedMinor}`)
    const t1Mails = (await shot(t1, "together")).mails
    // Bachs refuses every try.
    const t2 = await late2("refused", "chg_refused")
    for (let i = 0; i < 7; i++) await retryCancelledRefunds(t2.orders)
    // The first shop's order was refunded alone (as Yard did before), so nothing is left to ask Bachs for the second.
    refundable.add("chg_second")
    const t3 = await place("second", { twoShops: true })
    await cancelByBuyer(t3.orders[0], "second")
    await withTx((tx) => applyCharge(tx, twoPaid(t3, "chg_second")))
    await d.update(orderStates).set({ fulfilmentStatus: "cancelled" }).where(eq(orderStates.orderRefId, t3.orders[1]))
    await retryCancelledRefunds(t3.orders)
    const secondNotYet = (await byHand(t3)).length
    await refundPaid("chg_second")
    for (let i = 0; i < 2; i++) await retryCancelledRefunds(t3.orders)
    const together: ChildResult["together"] = {
      asked: askedFor("chg_together"),
      waiting,
      back,
      emails: t1Mails.filter((m) => m.template === "refund").map((m) => String(m.vars.amount)),
      paymentLate: t1Mails.filter((m) => m.template === "payment_late"),
      refusedTwice: await byHand(t2),
      refusedAsked: askedFor("chg_refused").length,
      secondNotYet,
      second: await byHand(t3),
      secondAsked: askedFor("chg_second"),
    }

    // 10e2. Paid, but nobody has told Yard yet, and the buyer places the order again: the last piece, so it is theirs already.
    const checkoutsOf = async (buyer: string) => (await d.select({ id: checkouts.id }).from(checkouts).where(eq(checkouts.customerId, `u_oa_${buyer}`))).length
    await d.insert(catalogVariants).values([{ id: "v_oa_last", productId: "p_oa", brandId: "b_oa_a", sku: "sku-last", options: { Size: "S" }, onHand: 1 }, { id: "v_oa_other", productId: "p_oa", brandId: "b_oa_a", sku: "sku-other", options: { Size: "XL" }, onHand: 5 }])
    const j1 = await order("justpaid", "v_oa_last")
    j1.says("completed", "succeeded")
    const paidAlready = await refusedWith(order("justpaid", "v_oa_last"))
    const j1Again = await j1.start()
    // The same with other pieces in the cart, and one more of them put in while Bachs is asked.
    const j2 = await order("otherpieces")
    j2.says("completed", "succeeded")
    meanwhile.set(j2.session, () => d.update(cartLines).set({ qty: 3 }).where(eq(cartLines.variantId, "v_oa_other")))
    const j3 = await order("otherpieces", "v_oa_other")
    const [second] = await d.select().from(checkouts).where(eq(checkouts.id, j3.id))
    // Still unpaid when Bachs is asked, and paid while the new checkout is being written.
    const j4 = await order("race")
    j4.says("open", "failed")
    await d.execute(sql.raw(`create function oa_paid_now() returns trigger language plpgsql as $$ begin update checkouts set status = 'paid' where id = '${j4.id}'; return new; end $$`))
    await d.execute(sql.raw(`create trigger oa_paid_now before insert on checkouts for each row execute function oa_paid_now()`))
    const paidMeanwhile = await refusedWith(order("race"))
    await d.execute(sql.raw(`drop trigger oa_paid_now on checkouts`))
    const justPaid: ChildResult["justPaid"] = {
      refused: paidAlready,
      first: await j1.look(),
      checkouts: await checkoutsOf("justpaid"),
      retry: { status: j1Again.status, same: j1Again.view.id === j1.id, checkout: j1Again.view.status },
      others: { first: (await j2.look()).checkout, second: second.status, pieces: Object.fromEntries((second.groups as { lines: { variantId: string; qty: number }[] }[]).flatMap((g) => g.lines.map((l) => [l.variantId, l.qty]))), subtotal: second.subtotalMinor },
      race: { refused: paidMeanwhile, checkouts: await checkoutsOf("race") },
    }

    // 10f. Everyone at the shop who gets these emails changes their address.
    const newOrderMails = async () => (await d.select({ k: emailOutbox.dedupeKey }).from(emailOutbox).where(eq(emailOutbox.template, "brand_new_order"))).length
    await orderJobs.messages?.()
    const before = await newOrderMails()
    await d.update(users).set({ email: sql`'new-' || ${users.email}` }).where(sql`${users.id} in ('u_oa_owner', 'u_oa_packer')`)
    await orderJobs.messages?.()
    const moved = { before, after: await newOrderMails() }
    await d.update(users).set({ email: sql`substr(${users.email}, 5)` }).where(sql`${users.id} in ('u_oa_owner', 'u_oa_packer')`)

    // 10g. A restart: nothing is known to have been asked, and 60 checkouts that ended today wait with a buyer who paid 2 minutes ago.
    const ago = (m: number) => new Date(Date.now() - m * min)
    const ended = Array.from({ length: 60 }, (_, i) => `co_oa_ended_${i}`)
    await d.insert(checkouts).values(ended.map((id) => ({ id, customerId: "u_oa_ended40", idempotencyKey: id, requestHash: "h", status: "expired", currency: "NGN", subtotalMinor: TOTAL, shippingMinor: 0, totalMinor: TOTAL, holdKey: id, groups: [], shipTo: {}, createdAt: ago(200), updatedAt: ago(150), expiresAt: ago(150) })))
    await d.insert(payments).values(ended.map((id) => ({ id: `pay_${id}`, checkoutId: id, customerId: "u_oa_ended40", provider: "bachs", reference: `ref_${id}`, status: "abandoned", amountMinor: TOTAL, currency: "NGN", accessCode: `cs_${id}`, createdAt: ago(200), updatedAt: ago(150) })))
    const c14 = await place("restart", { openedMinAgo: 2 })
    bachsSays(c14, "completed", { status: "succeeded" })
    ;(yard.slots ??= {}).paymentsAsked = undefined
    const firstRun = (await settle()) as { asked: number }
    const restart = { asked: firstRun.asked, checkout: await statusOf(c14) }

    // 11. The first order in Control Center: one email refused as on a server whose sender isn't
    // verified (a row from before the reason was kept), one sent, one waiting. No delivery run meanwhile.
    const paidShot = await shot(c1, "paid")
    ;(yard.slots ??= {}).emailDelivering = true
    const id = c1.orders[0]
    const byKey = (key: string) => eq(emailOutbox.dedupeKey, key)
    await d.update(emailOutbox).set({ status: "failed", problem: null, lastError: "resend 403: The yardstore.space domain is not verified. Please, add and verify your domain" }).where(byKey(`order-confirmation:${c1.checkoutId}`))
    await d.update(emailOutbox).set({ status: "sent", problem: null, lastError: null, sentAt: new Date() }).where(byKey(`brand_new_order:${id}:owner@shop-a.test`))
    await d.update(emailOutbox).set({ status: "pending", problem: "quota", lastError: "resend 429: quota" }).where(byKey(`brand_new_order:${id}:packer@shop-a.test`))
    const first = await orderMessages(id)
    await d.update(users).set({ email: "new@mail.test" }).where(eq(users.id, "u_oa_paid"))
    const actor = { kind: "admin" as const, id: "u_oa_finance", name: "Funmi", role: "owner" }
    const find = (what: string, start: string) => first.find((m) => m.what === what && m.address.startsWith(start))!.id
    const send = (orderRefId: string, messageId: string) => sendMessageAgain({ orderRefId, messageId, actor }).then(() => "sent", (e) => ((e as { status?: number }).status === 404 ? "404" : (e as Error).message))
    const messagesAgain = await sendMessageAgain({ orderRefId: id, messageId: find("Order confirmed", "p"), actor })
    const twice = await send(id, find("Order confirmed", "p"))
    await d.delete(brandMembers).where(eq(brandMembers.id, "bm_oa_1"))
    const leftTeam = await send(id, find("New order", "o"))
    const otherOrder = await send(c2.orders[0], find("New order", "o"))
    // The same on a server without an email service.
    const confirmation3 = byKey(`order-confirmation:${c3.checkoutId}`)
    await d.update(emailOutbox).set({ status: "stub", problem: null, lastError: null }).where(confirmation3)
    const shown = await orderMessages(c3.orders[0])
    const refusedStub = await send(c3.orders[0], shown.find((m) => m.what === "Order confirmed")!.id)
    const copies = (await d.select().from(emailOutbox).where(sql`${emailOutbox.dedupeKey} like ${`order-confirmation:${c3.checkoutId}%`}`)).length
    await d.update(emailOutbox).set({ createdAt: new Date(Date.now() - 73 * 60 * min) }).where(confirmation3)
    const noService = { shown, refused: refusedStub, copies, old: (await orderMessages(c3.orders[0])).find((m) => m.what === "Order confirmed")!.canSend }
    const [sentRow] = await d.select().from(emailOutbox).where(byKey(`order-confirmation:${c1.checkoutId}:again:1`))
    const audit = JSON.stringify(await d.select().from(auditLog).where(eq(auditLog.action, "order.message_resent")))
    await withTx((tx) => eraseCustomerData(tx, "u_oa_paid"))
    const erased = (await d.select({ vars: emailOutbox.vars }).from(emailOutbox).where(sql`${emailOutbox.dedupeKey} like ${`brand_new_order:${id}:%`}`)).map((x) => Object.keys(x.vars))

    return {
      messages: { first, twice, again: messagesAgain, leftTeam, otherOrder, row: { key: sentRow.dedupeKey, template: sentRow.template, to: sentRow.toEmail, status: sentRow.status, vars: sentRow.vars }, audit, erased, noService },
      paid: paidShot,
      courier: await shot(c2, "courier"),
      asked: { early, paid: askedPaid, calls, again: again3 },
      processing: { atExpiry, heldFor, tooLate, webhook },
      declined: { still, paid: declinedPaid },
      late: { before: lateBefore, paid: latePaid, refunded: refund6?.s ?? "none", adminAfterRefusals },
      returned,
      review: { held, settled },
      sentBack,
      replayed,
      endedReview,
      justPaid,
      onTheWay,
      onlyOpened,
      together,
      noWord,
      switched,
      shipped,
      moved,
      restart,
      broken: { charge, during, repaired, again, old: oldShot },
      noAddress: await shot(c10, "noaddr"),
      promo: { paid: promoPaid, repaired: promoRepaired, texts: promoTexts, use: promoUse.s },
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
