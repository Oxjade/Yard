import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { handlingRefundPart } from "../ledger/courier-handling"
import {
  availableBalanceMinor,
  BACHS_PAYOUT_FEE_MINOR,
  courierTopupReference,
  destinationBody,
  findPayoutByReference,
  isBachsReference,
  mapPayoutStatus,
  parseBachsBanks,
  parseBachsDestination,
  parseBachsPayoutObject,
  payoutBody,
  payoutWebhookKeys,
} from "../payments/bachs-payouts-core"
import { courierShopperPrice } from "./courier-core"
import { afterRefusal, FUNDING_FAILED, FUNDING_MESSAGE, fundingPlan, MAX_SEND_ATTEMPTS, PAYOUT_SLOW_MS, pollAction, RECONCILE_AFTER_MS, topupDay, topupRefusal, WALLET_WAIT_MS } from "./courier-topup-core"
import { readCourierConfig } from "./providers/courier-config"

/*
 * Courier wallet top-ups (docs/SHIPPING.md › Courier wallet top-ups): the decision rules (when to
 * top up, the caps, the amount, the reference), the Bachs payout parsing, the handling charge,
 * and the whole flow on a real throwaway database against LOCAL mocks of Shipbubble
 * (scripts/checks/shipbubble-mock.mjs) and the Bachs payout API (below), in a child under the
 * react-server condition because the flow is server-only. Nothing here talks to Bachs or Shipbubble.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.COURIER_TOPUP_CHILD

if (!CHILD) {
  describe("courier handling charge", () => {
    it("defaults to ₦100 and the daily top-up cap to ₦100,000; 0 turns the charge off; bad values are problems", () => {
      const def = readCourierConfig({}, { dev: true })
      assert.equal(def.config.handlingMinor, 10_000)
      assert.equal(def.config.topupDailyMaxMinor, 10_000_000)
      assert.equal(def.config.absorbCapMinor, 100_000, "the absorb cap's code default is unchanged")
      assert.equal(readCourierConfig({ YARD_COURIER_HANDLING_MINOR: "0" }, { dev: true }).config.handlingMinor, 0)
      const bad = readCourierConfig({ YARD_COURIER_HANDLING_MINOR: "-1", YARD_COURIER_TOPUP_DAILY_MAX_MINOR: "lots" }, { dev: true })
      assert.equal(bad.problems.length, 2)
      assert.match(bad.problems.join(" "), /YARD_COURIER_HANDLING_MINOR/)
      assert.match(bad.problems.join(" "), /YARD_COURIER_TOPUP_DAILY_MAX_MINOR/)
    })
    it("the shopper pays one delivery price: the courier's price plus the handling charge", () => {
      assert.equal(courierShopperPrice({ amountMinor: 300_000, handlingMinor: 10_000 }), 310_000)
      assert.equal(courierShopperPrice({ amountMinor: 300_000 }), 300_000, "orders from before the charge")
    })
    it("a shipping refund gives back courier money first, then the handling charge", () => {
      const om = { courierShippingMinor: 310_000, courierShippingRefundedMinor: 0, courierHandlingMinor: 10_000 }
      assert.equal(handlingRefundPart(om, 310_000), 10_000, "all of it on a full refund")
      assert.equal(handlingRefundPart(om, 300_000), 0, "the courier money first")
      assert.equal(handlingRefundPart(om, 305_000), 5_000)
      assert.equal(handlingRefundPart({ ...om, courierShippingRefundedMinor: 305_000 }, 5_000), 5_000, "the rest of it later")
      assert.equal(handlingRefundPart({ courierShippingMinor: 300_000, courierShippingRefundedMinor: 0 }, 300_000), 0, "no handling on old orders")
    })
  })

  describe("when to top up (fundingPlan)", () => {
    const base = { enabled: true, ready: true, walletMinor: 0, collectedMinor: 300_000, marginMinor: 100_000, existing: [] as { status: string; amountMinor: number }[] }
    it("off or not set up: books as before, no money moves", () => {
      assert.deepEqual(fundingPlan({ ...base, enabled: false }), { kind: "book", why: "off" })
      assert.deepEqual(fundingPlan({ ...base, ready: false }), { kind: "book", why: "off" })
    })
    it("a wallet that can't be read is never a reason to send money", () => {
      assert.deepEqual(fundingPlan({ ...base, walletMinor: null }), { kind: "book", why: "wallet_unknown" })
    })
    it("books straight away when the wallet covers the courier money plus the absorb margin", () => {
      assert.deepEqual(fundingPlan({ ...base, walletMinor: 400_000 }), { kind: "book", why: "wallet_covers" })
      assert.equal(fundingPlan({ ...base, walletMinor: 399_999 }).kind, "topup")
      assert.deepEqual(fundingPlan({ ...base, walletMinor: 300_000, marginMinor: 0 }), { kind: "book", why: "wallet_covers" }, "the owner sets the absorb cap to 0")
    })
    it("tops up exactly the courier money collected on the order", () => {
      assert.deepEqual(fundingPlan({ ...base, walletMinor: 250_000 }), { kind: "topup", amountMinor: 300_000, attempt: 1 })
    })
    it("waits for a top-up in flight, refuses after an unconfirmed one, books once it was paid", () => {
      for (const status of ["creating", "unknown", "pending", "processing"]) assert.deepEqual(fundingPlan({ ...base, existing: [{ status, amountMinor: 300_000 }] }), { kind: "wait" }, status)
      assert.equal(fundingPlan({ ...base, existing: [{ status: "needs_review", amountMinor: 300_000 }] }).kind, "refuse")
      assert.deepEqual(fundingPlan({ ...base, existing: [{ status: "completed", amountMinor: 300_000 }] }), { kind: "book", why: "already_funded" })
    })
    it("a new attempt only after the earlier one definitely failed", () => {
      assert.deepEqual(fundingPlan({ ...base, existing: [{ status: "failed", amountMinor: 300_000 }] }), { kind: "topup", amountMinor: 300_000, attempt: 2 })
    })
  })

  describe("the caps (topupRefusal)", () => {
    const ok = { amountMinor: 300_000, collectedMinor: 300_000, alreadySentMinor: 0, dailyUsedMinor: 0, dailyMaxMinor: 10_000_000, availableMinor: 1_000_000, feeMinor: BACHS_PAYOUT_FEE_MINOR }
    it("sends when every check passes", () => assert.equal(topupRefusal(ok), null))
    it("never more than the order's courier money, across attempts", () => {
      assert.equal(topupRefusal({ ...ok, amountMinor: 300_001 })?.code, "per_order_cap")
      assert.equal(topupRefusal({ ...ok, alreadySentMinor: 1 })?.code, "per_order_cap")
    })
    it("the daily cap counts today's top-ups", () => {
      assert.equal(topupRefusal({ ...ok, dailyUsedMinor: 9_700_000 }), null, "exactly at the cap is allowed")
      assert.equal(topupRefusal({ ...ok, dailyUsedMinor: 9_700_001 })?.code, "daily_cap")
    })
    it("the NGN available balance must cover the amount plus the ₦50 fee", () => {
      assert.equal(topupRefusal({ ...ok, availableMinor: 305_000 }), null)
      assert.equal(topupRefusal({ ...ok, availableMinor: 304_999 })?.code, "balance_low")
      assert.equal(topupRefusal({ ...ok, availableMinor: null })?.code, "balance_unknown")
      assert.equal(topupRefusal({ ...ok, amountMinor: 0 })?.code, "amount")
    })
    it("a refused top-up still books when the wallet covers the courier money itself", () => {
      assert.equal(afterRefusal(300_000, 300_000), "book")
      assert.equal(afterRefusal(299_999, 300_000), "fail")
      assert.equal(afterRefusal(null, 300_000), "fail")
    })
  })

  describe("following a payout (pollAction)", () => {
    const t0 = new Date("2026-11-29T10:00:00Z")
    const row = (over: Partial<Parameters<typeof pollAction>[0]>) => ({ status: "unknown", sendAttempts: 1, createdAt: t0, updatedAt: t0, sentAt: null, completedAt: null, ...over })
    const at = (ms: number) => t0.getTime() + ms
    it("an unclear send is left alone for a minute, then looked up by reference; after the retries a person checks", () => {
      assert.equal(pollAction(row({}), at(RECONCILE_AFTER_MS - 1)), "skip")
      assert.equal(pollAction(row({}), at(RECONCILE_AFTER_MS)), "reconcile")
      assert.equal(pollAction(row({ status: "creating", sendAttempts: 0 }), at(RECONCILE_AFTER_MS)), "reconcile")
      assert.equal(pollAction(row({ sendAttempts: MAX_SEND_ATTEMPTS }), at(RECONCILE_AFTER_MS)), "review")
    })
    it("pending payouts are checked, and called slow after 6 hours", () => {
      assert.equal(pollAction(row({ status: "pending", sentAt: t0 }), at(1)), "check_payout")
      assert.equal(pollAction(row({ status: "processing", sentAt: t0 }), at(PAYOUT_SLOW_MS + 1)), "slow")
    })
    it("a paid-out top-up waits up to 2 hours for the wallet", () => {
      assert.equal(pollAction(row({ status: "completed", completedAt: t0 }), at(WALLET_WAIT_MS)), "check_wallet")
      assert.equal(pollAction(row({ status: "completed", completedAt: t0 }), at(WALLET_WAIT_MS + 1)), "wallet_timeout")
      assert.equal(pollAction(row({ status: "failed" }), at(1)), "skip")
    })
    it("the daily cap is per Lagos day", () => {
      assert.equal(topupDay(Date.parse("2026-11-29T23:30:00Z")), "2026-11-30", "00:30 in Lagos")
      assert.equal(topupDay(Date.parse("2026-11-29T22:59:00Z")), "2026-11-29")
    })
  })

  describe("Bachs payouts (bachs-payouts-core)", () => {
    it("the reference (and Idempotency-Key) comes from the shipment id and attempt, in Bachs' charset", () => {
      const r = courierTopupReference("cs_mabc12-X_y", 1)
      assert.equal(r, "yard-courier-cs_mabc12-X_y-1")
      assert.equal(isBachsReference(r), true)
      assert.equal(courierTopupReference("cs_a b/c", 2), "yard-courier-cs_a-b-c-2")
      assert.notEqual(courierTopupReference("cs_1", 1), courierTopupReference("cs_1", 2))
      assert.throws(() => courierTopupReference("cs_1", 0))
    })
    it("payout body: decimal amount string, ≤15-character narration", () => {
      assert.deepEqual(payoutBody({ destinationId: "pd_1", amountMinor: 300_000, currency: "NGN", reference: "yard-courier-cs_1-1" }), { destination: "pd_1", amount: "3000.00", reference: "yard-courier-cs_1-1", narration: "Yard courier" })
      assert.throws(() => payoutBody({ destinationId: "pd_1", amountMinor: 0, currency: "NGN", reference: "r" }))
      assert.throws(() => payoutBody({ destinationId: "pd_1", amountMinor: 1, currency: "NGN", reference: "bad ref" }))
      assert.deepEqual(destinationBody({ bankCode: "035", accountNumber: "0123456789" }), { type: "bank_account", currency: "NGN", bank_code: "035", account_number: "0123456789" })
    })
    it("statuses: only completed is paid, only a failure word is failed, anything else stays pending", () => {
      assert.equal(mapPayoutStatus("completed"), "completed")
      assert.equal(mapPayoutStatus("failed"), "failed")
      assert.equal(mapPayoutStatus("processing"), "processing")
      assert.equal(mapPayoutStatus("pending"), "pending")
      assert.equal(mapPayoutStatus("something_new"), "pending")
      assert.equal(mapPayoutStatus(undefined), "pending")
    })
    it("parses payouts, lists by reference, balances, banks and destinations (never the full number)", () => {
      const p = parseBachsPayoutObject({ id: "pay_1", status: "completed", amount: "3000.00", fee: "50.00", currency: "NGN", reference: "yard-courier-cs_1-1" })
      assert.deepEqual(p, { id: "pay_1", status: "completed", providerStatus: "completed", reference: "yard-courier-cs_1-1", amountMinor: 300_000, feeMinor: 5_000, currency: "NGN", failureReason: null })
      assert.equal(parseBachsPayoutObject({ data: { id: "pay_2", status: "failed", amount: "10.00", failure_reason: "Account closed" } }).failureReason, "Account closed")
      const list = { total: 2, items: [{ id: "pay_x", reference: "other", status: "pending" }, { id: "pay_y", reference: "yard-courier-cs_1-1", status: "pending", amount: "3000.00" }] }
      assert.equal(findPayoutByReference(list, "yard-courier-cs_1-1")?.id, "pay_y")
      assert.equal(findPayoutByReference(list, "nope"), null, "Bachs ignoring the filter never matches another payout")
      assert.equal(findPayoutByReference({ items: [] }, "x"), null)
      assert.equal(availableBalanceMinor({ balances: [{ currency: "USD", available_balance: "5.00" }, { currency: "NGN", available_balance: "12500.50", pending_balance: "0.00" }] }), 1_250_050)
      assert.equal(availableBalanceMinor({ balances: [] }), null)
      assert.deepEqual(parseBachsBanks({ country: "NG", banks: [{ name: "Wema Bank", code: "035" }, { name: "Access Bank", code: "044" }, { name: "dup", code: "035" }, { code: "x" }] }), [
        { name: "Access Bank", code: "044" },
        { name: "Wema Bank", code: "035" },
      ])
      const dest = parseBachsDestination({ id: "pd_9", type: "bank_account", currency: "NGN", bank_code: "035", account_number: "0123456789", account_name: "SHIPBUBBLE / YARD", is_usable: true })
      assert.deepEqual(dest, { id: "pd_9", accountName: "SHIPBUBBLE / YARD", bankCode: "035", bankName: null, accountLast4: "6789", usable: true, currency: "NGN" })
      assert.throws(() => parseBachsDestination({ id: "not_pd" }))
    })
    it("webhooks: payout.paid's reference, and payout.failed read defensively", () => {
      assert.deepEqual(payoutWebhookKeys({ id: "pay_1", reference: "yard-courier-cs_1-1", status: "completed", amount: "3000.00" }), { reference: "yard-courier-cs_1-1", payoutId: "pay_1" })
      assert.deepEqual(payoutWebhookKeys({ payout: { payout_id: "pay_2" } }), { reference: null, payoutId: "pay_2" })
      assert.deepEqual(payoutWebhookKeys(null), { reference: null, payoutId: null })
      assert.deepEqual(payoutWebhookKeys({ id: "evt_1" }), { reference: null, payoutId: null })
    })
  })

  describe("the whole flow on a real database, against local Shipbubble and Bachs mocks", () => {
    let r: FlowResult
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-topup-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, COURIER_TOPUP_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
          encoding: "utf8",
          timeout: 240_000,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("RESULT ")).pop()
        assert.ok(line, `child printed no result:\n${out.slice(-3000)}`)
        r = JSON.parse(line.slice(7)) as FlowResult
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it("checkout money: courier price + ₦100 as one delivery price; the ₦100 is Yard revenue, the rest courier money", () => {
      assert.equal(r.capture.shippingMinor, r.capture.courierMinor + 10_000)
      assert.equal(r.capture.shippingCollected, r.capture.courierMinor)
      assert.equal(r.capture.handling, 10_000)
      assert.equal(r.capture.handlingInOrderMoney, 10_000)
    })

    it("a full refund gives back the courier money and the handling charge", () => {
      assert.deepEqual(r.refunded, { shippingCollected: 0, handling: 0 })
    })

    it("wallet enough: books at once, no money moves", () => {
      assert.equal(r.enough.status, "booked")
      assert.equal(r.enough.payouts, 0)
    })

    it("wallet short: one payout of exactly the courier money, keyed by the shipment; the pickup books itself once the wallet shows it", () => {
      const t = r.topup
      assert.equal(t.first.status, "funding")
      assert.equal(t.first.notice, FUNDING_MESSAGE)
      assert.equal(t.payoutRequests, 1, "a second click sends nothing")
      assert.equal(t.body.amount, (t.courierMinor / 100).toFixed(2))
      assert.equal(t.body.narration, "Yard courier")
      assert.match(t.body.reference, /^yard-courier-cs_[\w-]+-1$/)
      assert.equal(t.idempotencyKey, t.body.reference)
      assert.equal(t.afterPending, "funding")
      assert.equal(t.webhook.matched, true)
      assert.equal(t.afterWebhook.topup, "completed")
      assert.equal(t.afterWebhook.shipment, "funding", "Shipbubble hasn't credited the wallet yet")
      assert.equal(t.final.shipment, "booked")
      assert.equal(t.final.booked, 1)
      assert.equal(t.brandTold, true)
      // Ledger: courier money Bachs balance → courier wallet; the ₦50 fee is Yard's expense.
      assert.equal(t.ledger.topupTx, 1)
      assert.equal(t.ledger.feesMinor, 5_000)
      assert.equal(t.ledger.walletDebits, t.courierMinor)
      assert.equal(t.ledger.clearingCredits, t.courierMinor + 5_000)
      assert.equal(t.ledger.replayDuplicate, true, "a replayed webhook posts nothing twice")
    })

    it("payout failed: back to the brand with a clear message, finance told; a new attempt only after that", () => {
      const f = r.failed
      assert.equal(f.shipment, "failed")
      assert.equal(f.error, FUNDING_FAILED.payout_failed)
      assert.equal(f.topup, "failed")
      assert.equal(f.financeTold, true)
      assert.match(f.secondReference, /-2$/)
    })

    it("wallet not credited within 2 hours: back to the brand, finance told", () => {
      assert.equal(r.notCredited.within, "funding")
      assert.equal(r.notCredited.after, "failed")
      assert.equal(r.notCredited.error, FUNDING_FAILED.wallet_timeout)
      assert.equal(r.notCredited.financeTold, true)
    })

    it("a timeout is reconciled by reference: the payout Bachs made is adopted, one missing is re-sent under the same key", () => {
      assert.equal(r.recovery.createdThenErrored.statusAfterSend, "unknown")
      assert.equal(r.recovery.createdThenErrored.statusAfterPoll, "pending")
      assert.equal(r.recovery.createdThenErrored.payoutsWithRef, 1)
      assert.equal(r.recovery.notCreated.statusAfterSend, "unknown")
      assert.equal(r.recovery.notCreated.statusAfterPoll, "pending")
      assert.equal(r.recovery.notCreated.payoutsWithRef, 1)
      assert.deepEqual(r.recovery.notCreated.keys, [r.recovery.notCreated.reference, r.recovery.notCreated.reference], "the same Idempotency-Key both times")
      assert.equal(r.recovery.lookedUpFirst, true)
    })

    it("caps: the daily limit and a low Bachs balance refuse before anything is sent", () => {
      assert.match(r.caps.daily.error, /couldn't arrange the courier payment/)
      assert.equal(r.caps.daily.shipment, "failed")
      assert.match(r.caps.balance.error, /couldn't arrange the courier payment/)
      assert.equal(r.caps.payoutsSent, 0)
      assert.equal(r.caps.financeTold, true)
    })

    it("Admin: Bachs resolves the funding account and only the pd_ id, bank and last 4 are kept", () => {
      assert.equal(r.admin.destination.accountName, "SHIPBUBBLE FUNDING")
      assert.equal(r.admin.destination.accountLast4, "6789")
      assert.deepEqual(r.admin.banks, ["Access Bank", "Wema Bank"])
    })

    it("every ledger transaction balances", () => assert.equal(r.balanced, true))
  })
}

type FlowResult = {
  capture: { shippingMinor: number; courierMinor: number; shippingCollected: number; handling: number; handlingInOrderMoney: number }
  enough: { status: string; payouts: number }
  topup: {
    courierMinor: number
    first: { status: string; notice: string | null }
    payoutRequests: number
    body: { amount: string; narration: string; reference: string }
    idempotencyKey: string
    afterPending: string
    webhook: { matched: boolean }
    afterWebhook: { topup: string; shipment: string }
    final: { shipment: string; booked: number }
    brandTold: boolean
    ledger: { topupTx: number; feesMinor: number; walletDebits: number; clearingCredits: number; replayDuplicate: boolean }
  }
  failed: { shipment: string; error: string | null; topup: string; financeTold: boolean; secondReference: string }
  notCredited: { within: string; after: string; error: string | null; financeTold: boolean }
  recovery: {
    createdThenErrored: { statusAfterSend: string; statusAfterPoll: string; payoutsWithRef: number }
    notCreated: { statusAfterSend: string; statusAfterPoll: string; payoutsWithRef: number; keys: string[]; reference: string }
    lookedUpFirst: boolean
  }
  caps: { daily: { error: string; shipment: string }; balance: { error: string }; payoutsSent: number; financeTold: boolean }
  admin: { destination: { accountName: string | null; accountLast4: string | null }; banks: string[] }
  refunded: { shippingCollected: number; handling: number }
  balanced: boolean
}

/* ---------- A local mock of the Bachs payout API (shapes from docs.bachs.io) ---------- */

type MockPayout = { id: string; status: string; amount: string; fee: string; currency: string; reference: string; destination: string; narration: string; failure_reason: string | null; created_at: string }

function startBachsPayoutMock() {
  const state = {
    availableMinor: 100_000_000,
    payouts: new Map<string, MockPayout>(),
    byKey: new Map<string, string>(),
    destinations: new Map<string, Record<string, unknown>>(),
    requests: [] as { method: string; path: string; key: string | null; body: unknown }[],
    /** "error_after_create": the payout is made, the answer is a 502; "error_before_create": a 503, nothing made. */
    mode: "normal" as "normal" | "error_after_create" | "error_before_create",
  }
  let n = 0
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" })
    res.end(JSON.stringify(body))
  }
  const naira = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`
  const server = http.createServer(async (req, res) => {
    let raw = ""
    for await (const c of req) raw += c
    const u = new URL(req.url ?? "/", "http://mock")
    const key = (req.headers["idempotency-key"] as string | undefined) ?? null
    const body = raw ? JSON.parse(raw) : null
    state.requests.push({ method: req.method ?? "", path: u.pathname + u.search, key, body })
    if (req.headers.authorization !== "Bearer sk_sandbox_mock_0123456789abcdef") return send(res, 401, { error_code: "UNAUTHORIZED", detail: "bad key" })
    if (req.method === "GET" && u.pathname === "/v1/reference/banks") return send(res, 200, { country: "NG", banks: [{ name: "Wema Bank", code: "035" }, { name: "Access Bank", code: "044" }] })
    if (req.method === "GET" && u.pathname === "/v1/balances") return send(res, 200, { account_id: "acc_1", balances: [{ currency: "NGN", available_balance: naira(state.availableMinor), pending_balance: "0.00" }] })
    if (req.method === "POST" && u.pathname === "/v1/payouts/destinations") {
      const id = `pd_${++n}`
      const d = { id, type: "bank_account", currency: body.currency, bank_code: body.bank_code, account_number: body.account_number, account_name: "SHIPBUBBLE FUNDING", is_usable: true }
      state.destinations.set(id, d)
      return send(res, 201, d)
    }
    const dm = /^\/v1\/payouts\/destinations\/([\w-]+)$/.exec(u.pathname)
    if (req.method === "GET" && dm) return state.destinations.has(dm[1]) ? send(res, 200, state.destinations.get(dm[1])) : send(res, 404, { error_code: "NOT_FOUND", detail: "no destination" })
    if (req.method === "POST" && u.pathname === "/v1/payouts") {
      if (state.mode === "error_before_create") return send(res, 503, { error_code: "UNAVAILABLE", detail: "try again" })
      if (key && state.byKey.has(key)) return send(res, 200, state.payouts.get(state.byKey.get(key)!))
      if ([...state.payouts.values()].some((p) => p.reference === body.reference)) return send(res, 409, { error_code: "DUPLICATE_REFERENCE", detail: "reference used" })
      if (!/^\d+\.\d{2}$/.test(body.amount) || !state.destinations.has(body.destination)) return send(res, 400, { error_code: "VALIDATION", detail: "bad payout" })
      const id = `pay_${++n}`
      const p: MockPayout = { id, status: "pending", amount: body.amount, fee: "50.00", currency: "NGN", reference: body.reference, destination: body.destination, narration: body.narration, failure_reason: null, created_at: new Date().toISOString() }
      state.payouts.set(id, p)
      if (key) state.byKey.set(key, id)
      if (state.mode === "error_after_create") return send(res, 502, { error_code: "BAD_GATEWAY", detail: "upstream" })
      return send(res, 201, p)
    }
    const pm = /^\/v1\/payouts\/(pay_\w+)$/.exec(u.pathname)
    if (req.method === "GET" && pm) return state.payouts.has(pm[1]) ? send(res, 200, state.payouts.get(pm[1])) : send(res, 404, { error_code: "NOT_FOUND", detail: "no payout" })
    if (req.method === "GET" && u.pathname === "/v1/payouts") {
      const ref = u.searchParams.get("reference")
      const items = [...state.payouts.values()].filter((p) => !ref || p.reference === ref)
      return send(res, 200, { total: items.length, items })
    }
    return send(res, 404, { error_code: "NOT_FOUND", detail: "no route" })
  })
  return new Promise<{ url: string; state: typeof state; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state, close: () => server.close() })),
  )
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = http.createServer()
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port
      s.close(() => resolve(p))
    })
  })

/* ---------- The child: the real flow ---------- */

async function flow(): Promise<FlowResult> {
  const { startShipbubbleMock } = await import("../../../scripts/checks/shipbubble-mock.mjs")
  const ship = await startShipbubbleMock({ port: await freePort(), walletNaira: 150_000 })
  const bachs = await startBachsPayoutMock()
  Object.assign(process.env, {
    YARD_SHIPPING_PROVIDER: "shipbubble",
    SHIPBUBBLE_API_KEY: "sb_sandbox_mock_0123456789abcdef",
    SHIPBUBBLE_API_BASE: ship.apiBase,
    YARD_PAYMENTS: "bachs",
    BACHS_SECRET_KEY: "sk_sandbox_mock_0123456789abcdef",
    BACHS_API_BASE: bachs.url,
    YARD_ALLOW_HTTP: "1",
    YARD_COURIER_HANDLING_MINOR: "10000",
    YARD_COURIER_ABSORB_CAP: "0",
  })
  const { and, eq, sql } = await import("drizzle-orm")
  const { db, withTx } = await import("../db")
  const { brands } = await import("../db/schema/brands")
  const { users, adminMembers } = await import("../db/schema/people")
  const { orderGroups, orderRefs } = await import("../db/schema/orders")
  const { shippingProfiles } = await import("../db/schema/shipping")
  const { courierSettings, courierShipments, courierTopups, courierTopupSettings } = await import("../db/schema/courier")
  const { ledgerAccounts, ledgerOrderMoney, ledgerTransactions } = await import("../db/schema/ledger")
  const { notifications } = await import("../db/schema/platform")
  const { getCourier } = await import("./providers")
  const { quoteFor } = await import("./courier-quote")
  const { loadBrandShipping } = await import("./profile")
  const { bookPickup } = await import("./courier-book")
  const { runCourierTopups, applyPayoutWebhook } = await import("./courier-topup")
  const { configuredBachsPayouts } = await import("../payments/bachs-payouts")
  const { getOrderForMoney } = await import("../orders/checkout")
  const { postPaymentCaptured, postCourierTopup, postRefund } = await import("../ledger/postings")

  const d = await db()
  const provider = getCourier()!
  await d.insert(users).values([
    { id: "u_tp_ada", kind: "shopper", name: "Ada", email: "ada@example.test" },
    { id: "u_tp_owner", kind: "brand_staff", name: "Tobi", email: "tobi@example.test" },
    { id: "u_tp_fin", kind: "admin", name: "Funmi", email: "fin@example.test" },
  ])
  await d.insert(adminMembers).values({ userId: "u_tp_fin", role: "finance" })
  await d.insert(brands).values({ id: "b_tpct", handle: "tpct", name: "Courier Test", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
  await d.insert(shippingProfiles).values({ brandId: "b_tpct", originCountry: "NG", originCity: "Lagos", timeZone: "Africa/Lagos", handlingMin: 1, handlingMax: 2, currency: "NGN" })
  const sender = await provider.validateAddress({ name: "Tobi", email: "tobi@example.test", phone: "+2348000000000", address: "12 Bode Thomas St, Surulere, Lagos", city: "Lagos", state: "Lagos", country: "NG" })
  await d.insert(courierSettings).values({ brandId: "b_tpct", contactName: "Tobi", phone: "+2348000000000", email: "tobi@example.test", address: "12 Bode Thomas St, Surulere", city: "Lagos", state: "Lagos", country: "NG", provider: "shipbubble", providerAddressCode: sender.code, verifiedAt: new Date() })
  const shipping = (await loadBrandShipping("b_tpct", { fresh: true }))!
  const settings = (await d.select().from(courierSettings).where(eq(courierSettings.brandId, "b_tpct")))[0]

  // Admin: the funding account through the client (banks, destination), stored as an admin would.
  const client = configuredBachsPayouts()!
  const banks = (await client.banks("NG")).map((b) => b.name)
  const dest = await client.createDestination({ bankCode: "035", accountNumber: "0123456789" })
  const readBack = await client.destination(dest.id)
  await d.insert(courierTopupSettings).values({ id: "default", enabled: true, destinationId: readBack.id, bankCode: "035", bankName: "Wema Bank", accountLast4: readBack.accountLast4, accountName: readBack.accountName })

  let seq = 0
  async function order() {
    seq++
    const q = await quoteFor(provider, settings, shipping, [{ productId: `p_${seq}`, qty: 1, unitMinor: 500_000, currency: "NGN" }], { name: "Ada", email: "ada@example.test", phone: "+2348011111111", line1: `${seq} Adeola Odeku St`, city: "Lagos", region: "Lagos", country: "NG" }, Date.now())
    const rate = (q.options as { courierId: string; serviceCode: string; courierName: string; amountMinor: number; deliveryEta: string | null }[])[0]
    const choice = { provider: "shipbubble", quoteId: q.id, courierId: rate.courierId, serviceCode: rate.serviceCode, name: rate.courierName, amountMinor: rate.amountMinor, handlingMinor: 10_000, currency: "NGN", eta: rate.deliveryEta }
    const shippingMinor = rate.amountMinor + 10_000
    const id = `or_${seq}`
    await d.insert(orderGroups).values({ id: `og_${seq}`, customerId: "u_tp_ada", reference: `YRD-T${seq}` })
    await d.insert(orderRefs).values({ id, groupId: `og_${seq}`, reference: `YRD-T${seq}-1`, brandId: "b_tpct", customerId: "u_tp_ada", placedAt: new Date(), status: "paid", paid: true, currency: "NGN", subtotalMinor: 500_000, shippingMinor, totalMinor: 500_000 + shippingMinor, items: [{ productId: `p_${seq}`, variantId: `v_${seq}`, name: "Tee", qty: 1, unitMinor: 500_000 }], shipToCountry: "NG", shipToCity: "Lagos", service: "standard", quoted: { price: { amount: shippingMinor, currency: "NGN" }, providerId: "courier:shipbubble", label: rate.courierName, courier: choice }, source: "browser" })
    return { id, courierMinor: rate.amountMinor, shippingMinor }
  }
  const actor = { kind: "brand", sessionId: "s1", userId: "u_tp_owner", name: "Tobi", brandId: "b_tpct", brand: { id: "b_tpct", handle: "tpct", name: "Courier Test" }, role: "owner", permissions: [], demo: false } as unknown as Parameters<typeof bookPickup>[0]
  const book = async (orderId: string) => {
    try {
      return { dto: await bookPickup(actor, orderId, null), error: null as string | null }
    } catch (e) {
      return { dto: null, error: e instanceof Error ? e.message : String(e) }
    }
  }
  const shipmentOf = async (orderId: string) => (await d.select().from(courierShipments).where(eq(courierShipments.orderRefId, orderId)))[0]
  const topupsOf = async (shipmentId: string) => d.select().from(courierTopups).where(eq(courierTopups.shipmentId, shipmentId)).orderBy(courierTopups.attempt)
  const payoutPosts = () => bachs.state.requests.filter((x) => x.method === "POST" && x.path === "/v1/payouts")
  const financeAlerts = async () => (await d.select().from(notifications).where(and(eq(notifications.recipientId, "u_tp_fin"), sql`${notifications.eventKey} like 'courier-topup:%'`))).length
  const platform = async (kind: string) => (await d.select({ b: ledgerAccounts.balanceMinor }).from(ledgerAccounts).where(and(eq(ledgerAccounts.ownerKind, "platform"), eq(ledgerAccounts.kind, kind), eq(ledgerAccounts.currency, "NGN"))))[0]?.b ?? 0

  // Checkout money: the captured payment splits courier money from the handling charge.
  const o1 = await order()
  await withTx(async (tx) => {
    const m = (await getOrderForMoney(tx, o1.id))!
    await postPaymentCaptured(tx, { paymentId: "pay_c1", orderId: o1.id, brandId: m.brandId, currency: "NGN", grossMinor: m.totalMinor, courierShippingMinor: m.courierShippingMinor, courierHandlingMinor: m.courierHandlingMinor, vatMinor: 0, serviceFeeMinor: 0 })
  })
  const [om1] = await d.select().from(ledgerOrderMoney).where(eq(ledgerOrderMoney.orderId, o1.id))
  const capture = { shippingMinor: o1.shippingMinor, courierMinor: o1.courierMinor, shippingCollected: await platform("shipping_collected"), handling: await platform("platform_courier_handling"), handlingInOrderMoney: om1.courierHandlingMinor }

  // A. The wallet covers it: booked at once.
  const a = await book(o1.id)
  const enough = { status: a.dto?.shipment?.status ?? `error: ${a.error}`, payouts: payoutPosts().length }

  // B. The wallet is empty: one top-up, then the pickup books itself.
  ship.state.wallet = 0
  const o2 = await order()
  const b1 = await book(o2.id)
  await book(o2.id)
  const s2 = await shipmentOf(o2.id)
  const post = payoutPosts()[0]
  await runCourierTopups(Date.now())
  const afterPending = (await shipmentOf(o2.id)).status
  const [t2] = await topupsOf(s2.id)
  bachs.state.payouts.get(t2.payoutId!)!.status = "completed"
  const webhook = await applyPayoutWebhook("payout.paid", { id: t2.payoutId, reference: t2.reference, status: "completed", amount: "x" })
  const afterWebhook = { topup: (await topupsOf(s2.id))[0].status, shipment: (await shipmentOf(o2.id)).status }
  ship.state.wallet = o2.courierMinor / 100
  const run2 = await runCourierTopups(Date.now())
  const final = { shipment: (await shipmentOf(o2.id)).status, booked: run2.booked }
  const brandTold = (await d.select().from(notifications).where(and(eq(notifications.recipientId, "b_tpct"), sql`${notifications.eventKey} like ${`courier:${s2.id}:booked`}`))).length === 1
  const topupTxs = await d.select().from(ledgerTransactions).where(eq(ledgerTransactions.kind, "courier_topup"))
  const replay = await withTx(async (tx) => postCourierTopup(tx, { topupId: t2.id, shipmentId: s2.id, orderId: o2.id, brandId: "b_tpct", currency: "NGN", amountMinor: t2.amountMinor, feeMinor: 5_000 }))
  const topup = {
    courierMinor: o2.courierMinor,
    first: { status: b1.dto?.shipment?.status ?? `error: ${b1.error}`, notice: b1.dto?.notice ?? null },
    payoutRequests: payoutPosts().length,
    body: post?.body as { amount: string; narration: string; reference: string },
    idempotencyKey: post?.key ?? "",
    afterPending,
    webhook: { matched: webhook.matched },
    afterWebhook,
    final,
    brandTold,
    ledger: { topupTx: topupTxs.length, feesMinor: await platform("courier_transfer_fees"), walletDebits: t2.amountMinor, clearingCredits: -(await platform("provider_clearing")) + (await d.select().from(ledgerOrderMoney).where(eq(ledgerOrderMoney.orderId, o1.id)))[0].grossMinor, replayDuplicate: replay.duplicate },
  }

  // C. Bachs fails the payout: back to the brand; a new attempt only after that.
  ship.state.wallet = 0
  const o3 = await order()
  await book(o3.id)
  const s3 = await shipmentOf(o3.id)
  const [t3] = await topupsOf(s3.id)
  Object.assign(bachs.state.payouts.get(t3.payoutId!)!, { status: "failed", failure_reason: "Beneficiary account closed" })
  const before3 = await financeAlerts()
  await runCourierTopups(Date.now())
  const s3b = await shipmentOf(o3.id)
  const failedTold = (await financeAlerts()) > before3
  await book(o3.id)
  const t3all = await topupsOf(s3.id)
  Object.assign(bachs.state.payouts.get(t3all[1].payoutId!)!, { status: "failed" })
  await runCourierTopups(Date.now())
  const failed = { shipment: s3b.status, error: s3b.error, topup: t3all[0].status, financeTold: failedTold, secondReference: t3all[1]?.reference ?? "" }

  // D. Paid out, but the wallet never shows it: back to the brand after 2 hours.
  const o4 = await order()
  await book(o4.id)
  const s4 = await shipmentOf(o4.id)
  const [t4] = await topupsOf(s4.id)
  bachs.state.payouts.get(t4.payoutId!)!.status = "completed"
  await runCourierTopups(Date.now())
  const within = (await shipmentOf(o4.id)).status
  const before4 = await financeAlerts()
  await runCourierTopups(Date.now() + 2 * 3600_000 + 60_000)
  const s4b = await shipmentOf(o4.id)
  const notCredited = { within, after: s4b.status, error: s4b.error, financeTold: (await financeAlerts()) > before4 }

  // E. Timeouts: reconciled by reference before anything is sent again.
  bachs.state.mode = "error_after_create"
  const o5 = await order()
  await book(o5.id)
  bachs.state.mode = "normal"
  const s5 = await shipmentOf(o5.id)
  const statusAfterSend5 = (await topupsOf(s5.id))[0].status
  const lookupsBefore = bachs.state.requests.filter((x) => x.method === "GET" && x.path.startsWith("/v1/payouts?reference=")).length
  await runCourierTopups(Date.now() + 61_000)
  const t5 = (await topupsOf(s5.id))[0]
  const lookedUpFirst = bachs.state.requests.filter((x) => x.method === "GET" && x.path.startsWith("/v1/payouts?reference=")).length > lookupsBefore
  bachs.state.mode = "error_before_create"
  const o6 = await order()
  await book(o6.id)
  bachs.state.mode = "normal"
  const s6 = await shipmentOf(o6.id)
  const statusAfterSend6 = (await topupsOf(s6.id))[0].status
  await runCourierTopups(Date.now() + 61_000)
  const t6 = (await topupsOf(s6.id))[0]
  const recovery = {
    createdThenErrored: { statusAfterSend: statusAfterSend5, statusAfterPoll: t5.status, payoutsWithRef: [...bachs.state.payouts.values()].filter((p) => p.reference === t5.reference).length },
    notCreated: { statusAfterSend: statusAfterSend6, statusAfterPoll: t6.status, payoutsWithRef: [...bachs.state.payouts.values()].filter((p) => p.reference === t6.reference).length, keys: payoutPosts().filter((x) => (x.body as { reference?: string })?.reference === t6.reference).map((x) => x.key ?? ""), reference: t6.reference },
    lookedUpFirst,
  }
  // Settle E's payouts as failed so the caps below start from a quiet day.
  for (const t of [t5, t6]) bachs.state.payouts.get(t.payoutId!)!.status = "failed"
  await runCourierTopups(Date.now())

  // F. Caps: the daily limit, then a low Bachs balance.
  const sentBefore = payoutPosts().length
  const before7 = await financeAlerts()
  process.env.YARD_COURIER_TOPUP_DAILY_MAX_MINOR = "1000"
  const o7 = await order()
  const f7 = await book(o7.id)
  delete process.env.YARD_COURIER_TOPUP_DAILY_MAX_MINOR
  bachs.state.availableMinor = 1_000
  const o8 = await order()
  const f8 = await book(o8.id)
  const caps = { daily: { error: f7.error ?? "", shipment: (await shipmentOf(o7.id)).status }, balance: { error: f8.error ?? "" }, payoutsSent: payoutPosts().length - sentBefore, financeTold: (await financeAlerts()) >= before7 + 2 }

  // A full refund of order 1 gives the shopper back the handling charge too.
  await withTx(async (tx) => postRefund(tx, { refundId: "rf_t1", orderId: o1.id, brandId: "b_tpct", currency: "NGN", amountMinor: 500_000 + o1.shippingMinor }))
  const refunded = { shippingCollected: await platform("shipping_collected"), handling: await platform("platform_courier_handling") }

  const sums = await d.execute(sql`select t.id, sum(case when e.direction = 'debit' then e.amount_minor else 0 end) as dr, sum(case when e.direction = 'credit' then e.amount_minor else 0 end) as cr from ledger_transactions t join ledger_entries e on e.transaction_id = t.id group by t.id`)
  const balanced = (sums.rows as { dr: string | number; cr: string | number }[]).every((x) => Number(x.dr) === Number(x.cr))
  ship.close()
  bachs.close()
  return { capture, enough, topup, failed, notCredited, recovery, caps, admin: { destination: { accountName: readBack.accountName, accountLast4: readBack.accountLast4 }, banks: banks.sort() }, refunded, balanced }
}

if (CHILD) {
  flow().then(
    (r) => {
      process.stdout.write(`RESULT ${JSON.stringify(r)}\n`)
      process.exit(0)
    },
    (e) => {
      process.stderr.write(`${String(e?.stack ?? e)}\n${e?.cause ? String(e.cause) : ""}`)
      process.exit(1)
    },
  )
}
