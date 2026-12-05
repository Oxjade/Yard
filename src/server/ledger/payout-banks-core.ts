/**
 * Payout accounts checked with the bank (docs/APP.md › Payout account), pure part: no database,
 * no network and no "server-only", so `tsx --test` unit-tests it. The I/O is payout-banks.ts.
 */
import type { BachsDestination } from "../payments/bachs-payouts-core"

/** Nigerian banks with their CBN codes: the picker when the bank list can't come from Bachs (no key on this deployment). */
export const FALLBACK_NG_BANKS: readonly { code: string; name: string }[] = [
  { code: "044", name: "Access Bank" },
  { code: "011", name: "First Bank" },
  { code: "058", name: "GTBank" },
  { code: "50211", name: "Kuda" },
  { code: "50515", name: "Moniepoint" },
  { code: "999992", name: "OPay" },
  { code: "101", name: "Providus Bank" },
  { code: "221", name: "Stanbic IBTC" },
  { code: "033", name: "UBA" },
  { code: "035", name: "Wema Bank" },
  { code: "057", name: "Zenith Bank" },
]

/** How long a process keeps Bachs' bank list (it changes a few times a year). */
export const BANKS_CACHE_MS = 6 * 3600_000

export const ACCOUNT_NOT_FOUND = "We couldn't find this account at that bank. Check the bank and the 10-digit number."

/**
 * Why a Bachs destination can't be saved as the payout account for `want`, or null when it can:
 * usable, in naira, the same bank and number that were checked, and a name from the bank.
 */
export function destinationRefusal(dest: BachsDestination, want: { bankCode: string; accountNumber: string }): string | null {
  if (!dest.usable) return "The bank couldn't confirm this account for payouts. Check the bank and the number, or use another account."
  if (dest.currency && dest.currency !== "NGN") return "This account doesn't receive naira. Use a Nigerian naira account."
  if (dest.bankCode && dest.bankCode !== want.bankCode) return "This check was for a different bank. Check the account again."
  if (dest.accountLast4 && dest.accountLast4 !== want.accountNumber.slice(-4)) return "This check was for a different account number. Check the account again."
  if (!dest.accountName || dest.accountName.trim().length < 2) return "The bank didn't return a name for this account. Check the number, or try again in a moment."
  return null
}

/** The bank's name for the account, tidied for display ("ADA  OBI " → "ADA OBI"). */
export const bankAccountName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 100)
