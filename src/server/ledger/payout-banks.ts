import "server-only"
import type { PayoutAccountLookupDto, PayoutBanksDto } from "@/lib/api/contracts/payouts"
import type { BrandActor } from "../auth/dal"
import { writeAudit } from "../audit"
import { badRequest, conflict, HttpError, notConfigured } from "../http/errors"
import { log } from "../log"
import { configuredBachsPayouts, type BachsPayoutClient } from "../payments/bachs-payouts"
import type { BachsBank, BachsDestination } from "../payments/bachs-payouts-core"
import { ProviderError } from "../payments/providers"
import { assertBankAccountEditor, assertBrandFinanceView } from "./access"
import { ACCOUNT_NOT_FOUND, BANKS_CACHE_MS, bankAccountName, destinationRefusal, FALLBACK_NG_BANKS } from "./payout-banks-core"

/**
 * Payout accounts checked with the bank (docs/APP.md › Payout account): the bank list and the
 * account-name check, through Bachs payout destinations when payments run on Bachs. Creating a
 * destination resolves the account name with the bank; Bachs charges nothing for it (its fee is
 * per payout). Network I/O: never inside a database transaction.
 */

let banksCache: { at: number; banks: BachsBank[] } | null = null

async function bachsBanks(client: BachsPayoutClient): Promise<BachsBank[]> {
  if (banksCache && Date.now() - banksCache.at < BANKS_CACHE_MS) return banksCache.banks
  try {
    const banks = await client.banks("NG")
    if (banks.length) {
      banksCache = { at: Date.now(), banks }
      return banks
    }
  } catch (e) {
    log.warn(`[yard] payout banks: Bachs banks list failed: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (banksCache) return banksCache.banks
  throw notConfigured("We couldn't load the list of banks. Try again in a moment.")
}

const bankNameFor = (code: string) => banksCache?.banks.find((b) => b.code === code)?.name ?? FALLBACK_NG_BANKS.find((b) => b.code === code)?.name ?? null

/** GET /api/studio/payouts/banks. */
export async function payoutBanks(actor: BrandActor): Promise<PayoutBanksDto> {
  assertBrandFinanceView(actor)
  const client = configuredBachsPayouts()
  if (!client) return { country: "NG", currency: "NGN", lookup: false, banks: [...FALLBACK_NG_BANKS] }
  return { country: "NG", currency: "NGN", lookup: true, banks: await bachsBanks(client) }
}

/** Checks the account with the bank: creates the Bachs destination for it. Refusals are field errors on the number. */
async function checkedDestination(client: BachsPayoutClient, want: { bankCode: string; accountNumber: string }): Promise<BachsDestination> {
  let dest: BachsDestination
  try {
    dest = await client.createDestination({ bankCode: want.bankCode, accountNumber: want.accountNumber })
  } catch (e) {
    if (e instanceof ProviderError && e.definitive) throw badRequest({ accountNumber: ACCOUNT_NOT_FOUND })
    throw notConfigured("The bank check didn't answer. Try again in a moment.")
  }
  return dest
}

/**
 * POST /api/studio/payouts/account/lookup: the owner checks an account before saving it, to see the
 * bank's name for it. Nothing is saved (PUT /api/studio/payouts/account checks it again); each check is audited (bank and last 4 digits only) and rate limited by the route.
 */
export async function lookupPayoutAccount(actor: BrandActor, body: { bankCode: string; accountNumber: string }, ipHash: string | null): Promise<PayoutAccountLookupDto> {
  assertBankAccountEditor(actor)
  const client = configuredBachsPayouts()
  if (!client) throw conflict("Account checks aren't available here. Type the name on the account instead.")
  const audit = (meta: Record<string, unknown>) =>
    writeAudit({
      actor: { kind: "brand", id: actor.userId, name: actor.name, role: actor.role },
      action: "payout_account.checked",
      target: `${bankNameFor(body.bankCode) ?? body.bankCode} ••${body.accountNumber.slice(-4)}`,
      subjectType: "payout_account",
      subjectId: actor.brandId,
      brandId: actor.brandId,
      ipHash,
      meta: { bankCode: body.bankCode, accountLast4: body.accountNumber.slice(-4), ...meta },
    })
  let dest: BachsDestination
  try {
    dest = await checkedDestination(client, body)
  } catch (e) {
    // Every answer from the bank is recorded, a "no such account" too (Bachs didn't answer: nothing to record).
    if (e instanceof HttpError && e.status === 400) await audit({ found: false })
    throw e
  }
  const refusal = destinationRefusal(dest, body)
  await audit({ destinationId: dest.id, usable: dest.usable, found: !refusal })
  if (refusal) throw badRequest({ accountNumber: refusal })
  return {
    destinationId: dest.id,
    accountName: bankAccountName(dest.accountName ?? ""),
    bankCode: body.bankCode,
    bankName: bankNameFor(body.bankCode) ?? dest.bankName ?? body.bankCode,
    accountLast4: body.accountNumber.slice(-4),
  }
}

/**
 * The account to save when Yard checks accounts with the bank, or null when it doesn't (no Bachs
 * key): checks it with the bank again at save time (never the name or a check the app sent) and
 * refuses anything that doesn't match the bank and number being saved.
 */
export async function bankCheckedAccount(input: { currency: string; bankCode: string; accountNumber: string }): Promise<{ provider: "bachs"; recipientCode: string; accountName: string; bankName: string | null } | null> {
  const client = configuredBachsPayouts()
  if (!client) return null
  if (input.currency !== "NGN") throw badRequest({ currency: "Payouts go to a Nigerian naira account." })
  if (!/^\d{10}$/.test(input.accountNumber)) throw badRequest({ accountNumber: "Enter the 10-digit account number." })
  const dest = await checkedDestination(client, input)
  const refusal = destinationRefusal(dest, input)
  if (refusal) throw badRequest({ accountNumber: refusal })
  return { provider: "bachs", recipientCode: dest.id, accountName: bankAccountName(dest.accountName ?? ""), bankName: bankNameFor(input.bankCode) ?? dest.bankName }
}
