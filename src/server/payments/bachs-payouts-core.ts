/**
 * Bachs payouts (https://docs.bachs.io › Payouts), pure part: request bodies, references and the
 * parsing of what Bachs answers. No database, no network and no "server-only", so `tsx --test`
 * unit-tests it. The HTTP side is bachs-payouts.ts; Yard uses payouts only to fund its courier
 * wallet, one order at a time (src/server/shipping/courier-topup.ts).
 *
 *   GET  /v1/reference/banks?country=NG     → { country, banks: [{ name, code }] }
 *   POST /v1/payouts/destinations           { type: "bank_account", currency, bank_code, account_number }
 *                                           → destination pd_… with account_name, is_usable
 *   GET  /v1/payouts/destinations/{id}
 *   POST /v1/payouts  (Idempotency-Key)     { destination, amount: "9000.00", reference, narration }
 *                                           → payout pay_…, status pending | processing | completed | failed
 *   GET  /v1/payouts/{id}, GET /v1/payouts?reference=…
 *   GET  /v1/balances                       → balances [{ currency, available_balance, pending_balance }]
 * The ₦50 payout fee is charged on top of the amount, from the available balance.
 */
import { bachsAmountToMinor, minorToBachsAmount } from "./bachs-core"

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : null)

/** Bachs' documented NGN payout fee (₦50), charged on top of the amount from the available balance. */
export const BACHS_PAYOUT_FEE_MINOR = 5_000

/** What Yard sends as the payout's narration (Bachs advises 15 characters or fewer). */
export const COURIER_TOPUP_NARRATION = "Yard courier"

export class BachsPayoutShapeError extends Error {
  constructor(message: string) {
    super(`Bachs payout answer unreadable: ${message}`)
    this.name = "BachsPayoutShapeError"
  }
}

/** An object answer, unwrapped from `{ data: … }` when Bachs wraps it. */
function unwrap(json: unknown): Obj {
  if (isObj(json) && isObj(json.data) && !("id" in json)) return json.data
  if (isObj(json)) return json
  throw new BachsPayoutShapeError("not an object")
}

/** A list answer: `{ items }`, `{ data: [] }`, `{ payouts: [] }`, `{ banks: [] }` or a bare array. */
function listOf(json: unknown, ...keys: string[]): Obj[] {
  if (Array.isArray(json)) return json.filter(isObj)
  if (isObj(json)) {
    for (const k of [...keys, "items", "data"]) {
      const v = json[k]
      if (Array.isArray(v)) return v.filter(isObj)
      if (isObj(v) && Array.isArray(v.items)) return v.items.filter(isObj)
    }
  }
  throw new BachsPayoutShapeError("expected a list")
}

/* ---------- Banks and destinations ---------- */

export type BachsBank = { name: string; code: string }

/** GET /v1/reference/banks?country=NG: banks with a name and a code, sorted by name, one per code. */
export function parseBachsBanks(json: unknown): BachsBank[] {
  const seen = new Set<string>()
  const out: BachsBank[] = []
  for (const b of listOf(json, "banks")) {
    const name = str(b.name)
    const code = str(b.code)
    if (!name || !code || seen.has(code)) continue
    seen.add(code)
    out.push({ name: name.slice(0, 120), code: code.slice(0, 40) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** A bank account number as Nigerian banks issue it (NUBAN: 10 digits). */
export const isAccountNumber = (v: string) => /^\d{10}$/.test(v)

export function destinationBody(input: { bankCode: string; accountNumber: string; currency?: string }) {
  return { type: "bank_account", currency: input.currency ?? "NGN", bank_code: input.bankCode, account_number: input.accountNumber }
}

export type BachsDestination = { id: string; accountName: string | null; bankCode: string | null; bankName: string | null; accountLast4: string | null; usable: boolean; currency: string | null }

/** A payout destination (POST /v1/payouts/destinations, GET /v1/payouts/destinations/{id}). Never keeps the full account number. */
export function parseBachsDestination(json: unknown): BachsDestination {
  const d = unwrap(json)
  const id = str(d.id) ?? str(d.destination_id)
  if (!id || !/^pd_[\w-]{1,80}$/.test(id)) throw new BachsPayoutShapeError("destination id missing")
  const details = isObj(d.bank_account) ? d.bank_account : isObj(d.details) ? d.details : d
  const number = str(details.account_number) ?? str(d.account_number) ?? str(details.last4) ?? str(d.last4)
  const digits = number?.replace(/\D/g, "") ?? ""
  return {
    id,
    accountName: (str(details.account_name) ?? str(d.account_name))?.slice(0, 120) ?? null,
    bankCode: str(details.bank_code) ?? str(d.bank_code),
    bankName: (str(details.bank_name) ?? str(d.bank_name))?.slice(0, 120) ?? null,
    accountLast4: digits.length >= 4 ? digits.slice(-4) : null,
    usable: d.is_usable === true || d.usable === true,
    currency: str(d.currency)?.toUpperCase() ?? null,
  }
}

/* ---------- Payouts ---------- */

/**
 * The payout reference (and Idempotency-Key) for a courier top-up: derived from the shipment id and
 * the attempt number, so a retry after a timeout is the same payout at Bachs. Letters, digits and
 * . - _ only, as Bachs requires.
 */
export function courierTopupReference(shipmentId: string, attempt: number): string {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 99) throw new Error("attempt must be 1–99")
  const id = shipmentId.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80)
  if (!id) throw new Error("shipment id missing")
  return `yard-courier-${id}-${attempt}`
}

export const isBachsReference = (r: string) => /^[A-Za-z0-9._-]{1,100}$/.test(r)

export function payoutBody(input: { destinationId: string; amountMinor: number; currency: string; reference: string; narration?: string }) {
  if (!isBachsReference(input.reference)) throw new Error("invalid payout reference")
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new Error("payout amount must be a positive whole number of minor units")
  return { destination: input.destinationId, amount: minorToBachsAmount(input.amountMinor, input.currency), reference: input.reference, narration: (input.narration ?? COURIER_TOPUP_NARRATION).slice(0, 15) }
}

export type PayoutStatus = "pending" | "processing" | "completed" | "failed"

/** Bachs' payout status → Yard's four. Unknown words stay "pending" (never read as paid or failed). */
export function mapPayoutStatus(raw: unknown): PayoutStatus {
  const s = (str(raw) ?? "").toLowerCase()
  if (["completed", "complete", "paid", "succeeded", "success", "successful"].includes(s)) return "completed"
  if (["failed", "failure", "reversed", "returned", "rejected", "cancelled", "canceled", "declined"].includes(s)) return "failed"
  if (["processing", "in_progress", "in_transit", "sent"].includes(s)) return "processing"
  return "pending"
}

export type BachsPayout = { id: string; status: PayoutStatus; providerStatus: string | null; reference: string | null; amountMinor: number | null; feeMinor: number | null; currency: string | null; failureReason: string | null }

/** A payout object (POST /v1/payouts, GET /v1/payouts/{id}, an item of GET /v1/payouts, or a webhook's data). */
export function parseBachsPayoutObject(json: unknown, fallbackCurrency = "NGN"): BachsPayout {
  const p = unwrap(json)
  const id = str(p.id) ?? str(p.payout_id)
  if (!id) throw new BachsPayoutShapeError("payout id missing")
  const currency = (str(p.currency) ?? fallbackCurrency).toUpperCase()
  const feeCurrency = (str(p.source_currency) ?? currency).toUpperCase()
  const minor = (v: unknown, c: string) => {
    if (v === null || v === undefined) return null
    try {
      return bachsAmountToMinor(v, c)
    } catch {
      return null
    }
  }
  const providerStatus = str(p.status)?.slice(0, 40) ?? null
  return {
    id: id.slice(0, 80),
    status: mapPayoutStatus(providerStatus),
    providerStatus,
    reference: str(p.reference),
    amountMinor: minor(p.amount, currency),
    feeMinor: minor(p.fee, feeCurrency),
    currency,
    failureReason: (str(p.failure_reason) ?? str(p.reason) ?? str(p.failure_message))?.slice(0, 300) ?? null,
  }
}

/** GET /v1/payouts?reference=…: the payout with exactly that reference, or null (Bachs may ignore the filter, so it's checked here). */
export function findPayoutByReference(json: unknown, reference: string): BachsPayout | null {
  for (const row of listOf(json, "payouts")) {
    if (str(row.reference) !== reference) continue
    try {
      return parseBachsPayoutObject(row)
    } catch {
      continue
    }
  }
  return null
}

/** NGN (or `currency`) available balance in minor units from GET /v1/balances, or null when Bachs doesn't list it. */
export function availableBalanceMinor(json: unknown, currency = "NGN"): number | null {
  const rows = isObj(json) && Array.isArray(json.balances) ? json.balances.filter(isObj) : null
  if (!rows) throw new BachsPayoutShapeError("balances missing")
  const row = rows.find((r) => str(r.currency)?.toUpperCase() === currency)
  if (!row) return null
  const raw = str(row.available_balance)
  if (!raw) return null
  if (raw.startsWith("-")) return -bachsAmountToMinor(raw.slice(1), currency)
  return bachsAmountToMinor(raw, currency)
}

/** The fields Yard reads from a payout.paid / payout.failed webhook (payout.failed isn't documented: everything is optional). */
export function payoutWebhookKeys(data: unknown): { reference: string | null; payoutId: string | null } {
  const d = isObj(data) ? (isObj(data.payout) ? data.payout : data) : {}
  const id = str(d.payout_id) ?? str(d.id)
  return { reference: str(d.reference), payoutId: id && !id.startsWith("evt_") ? id.slice(0, 80) : null }
}
