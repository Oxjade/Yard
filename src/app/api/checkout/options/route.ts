import { chargesConfigForClient } from "@/server/http/client-protocol"
import { route } from "@/server/http/route"
import { chargeCurrencies, chargesConfig, paymentsConfig, paymentsMode } from "@/server/payments/config"

/**
 * GET /api/checkout/options (public). How this deployment takes payments, so the checkout shows the
 * right words and methods: `mode` is "off" (no provider yet: checkout is closed, "Payments open
 * soon"), "stub" (nothing is charged), "test" (Paystack test / Bachs sandbox keys) or "live";
 * `provider` is "paystack", "bachs", "stub" or "off" (which hosted page the shopper pays on, so the
 * checkout offers that provider's methods for the charge currency); `currencies` lists the
 * currencies the provider account can charge in (chargeCurrencies: NGN alone with a key unless
 * PAYSTACK_CHARGE_CURRENCIES / BACHS_CHARGE_CURRENCIES say more); `charges` is the VAT rate and
 * buyer service fee (src/lib/charges.ts) the bag and checkout price with, so the total they show
 * is the one the server charges (all zero for the shipped apps, X-Yard-Client: 1, which are charged
 * none: src/server/http/client-protocol.ts). Never exposes a key.
 */
export const GET = route({ auth: "public", rate: { key: "checkout.options", limit: 120, windowSec: 60, anonGlobal: 3000 } }, async ({ client }) => ({
  mode: paymentsMode(),
  provider: paymentsConfig().provider,
  currencies: chargeCurrencies(),
  charges: chargesConfigForClient(chargesConfig(), client),
}))
