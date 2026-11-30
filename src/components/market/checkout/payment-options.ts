"use client"

import { useMemo } from "react"
import type { CountryCode, CurrencyCode } from "@/config/markets"
import { api } from "@/lib/api/client"
import { DEFAULT_CHARGES, type ChargesConfig } from "@/lib/charges"
import { deliveryCountriesFrom } from "@/lib/delivery-area"
import type { CheckoutOptions } from "@/lib/api/contracts/checkout"
import { useApi } from "@/lib/api/use-api"

/**
 * How this deployment takes payments (GET /api/checkout/options): "stub", "test" or "live".
 * While it loads, and if it fails, this is null, which callers treat like live: test-mode words
 * must never show on a live checkout.
 */
export function usePaymentsMode(): CheckoutOptions["mode"] | null {
  return useCheckoutOptions().mode
}

const useOptions = () => useApi<CheckoutOptions>("checkout.options", () => api<CheckoutOptions>("/api/checkout/options"), { revalidateOnFocus: false })

/** NGN is what every Paystack or Bachs account can charge in: the safe answer until the server says more. */
const SAFE_CURRENCIES: readonly CurrencyCode[] = ["NGN"]

/** Whose hosted page takes the payment: "paystack" or "bachs" (Paystack until the options load or for an older server). */
export type PaymentProviderId = "paystack" | "bachs"

/** The provider's name for the shopper: "Paystack" or "Bachs". */
export const providerDisplayName = (p: PaymentProviderId) => (p === "bachs" ? "Bachs" : "Paystack")

/**
 * The deployment's payment mode, provider and the currencies its provider account can charge in.
 * Until the options load (or if they fail) the mode is null and the currencies are NGN alone, the
 * live-safe answer; the server refuses any other currency anyway. `deliveryCountries` is where Yard
 * delivers (Nigeria alone until the options say more; the server refuses anywhere else anyway).
 * `ready` is true once the request has settled (loaded or failed).
 */
export function useCheckoutOptions(): { mode: CheckoutOptions["mode"] | null; provider: PaymentProviderId; providerName: string; currencies: readonly CurrencyCode[]; charges: ChargesConfig; deliveryCountries: readonly CountryCode[]; ready: boolean } {
  const q = useOptions()
  const data = q.error ? undefined : q.data
  const currencies = data?.currencies?.length ? (data.currencies as CurrencyCode[]) : SAFE_CURRENCIES
  const provider: PaymentProviderId = data?.provider === "bachs" ? "bachs" : "paystack"
  const deliveryKey = (data?.deliveryCountries ?? []).join(",")
  const deliveryCountries = useMemo(() => deliveryCountriesFrom(deliveryKey ? deliveryKey.split(",") : null), [deliveryKey])
  return { mode: data?.mode ?? null, provider, providerName: providerDisplayName(provider), currencies, charges: data?.charges ?? DEFAULT_CHARGES, deliveryCountries, ready: !!data || !!q.error }
}

/**
 * The VAT rate and buyer service fee the server charges (GET /api/checkout/options `charges`).
 * Yard's defaults until it loads; the server re-prices at checkout and refuses a total that differs.
 */
export function useCharges(): ChargesConfig {
  return useCheckoutOptions().charges
}
