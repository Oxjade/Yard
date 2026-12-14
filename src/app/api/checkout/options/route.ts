import { chargesConfigForClient } from "@/server/http/client-protocol"
import { route } from "@/server/http/route"
import { chargeCurrencies, chargesConfig, legacyAppCheckout, paymentsConfig, paymentsMode } from "@/server/payments/config"
import { deliveryCountries } from "@/server/shipping/delivery-area"

/**
 * GET /api/checkout/options (public). How this deployment takes payments, so the checkout shows the
 * right words and methods: `mode` is "off" (no provider yet: checkout is closed, "Payments open
 * soon"), "stub" (nothing is charged), "test" (Paystack test / Bachs sandbox keys) or "live";
 * `provider` is "paystack", "bachs", "stub" or "off" (which hosted page the shopper pays on, so the
 * checkout offers that provider's methods for the charge currency); `currencies` lists the
 * currencies the provider account can charge in (chargeCurrencies: NGN alone with a key unless
 * PAYSTACK_CHARGE_CURRENCIES / BACHS_CHARGE_CURRENCIES say more); `charges` is the VAT rate and
 * buyer service fee (src/lib/charges.ts) the bag and checkout price with, so the total they show
 * is the one the server charges (all zero for the shipped apps, X-Yard-Client: 1, only while the
 * owner waives the charges for them, YARD_LEGACY_APP_CHECKOUT=waive: src/server/http/client-protocol.ts);
 * `deliveryCountries` is where Yard delivers (YARD_DELIVERY_COUNTRIES, default ["NG"]): checkout
 * offers only these countries, and quotes and checkouts anywhere else are refused with "Yard
 * delivers within Nigeria only for now." (an older server leaves it out: treat that as ["NG"]).
 * Never exposes a key.
 */
export const GET = route({ auth: "public", rate: { key: "checkout.options", limit: 120, windowSec: 60, anonGlobal: 3000 } }, async ({ client }) => ({
  mode: paymentsMode(),
  provider: paymentsConfig().provider,
  currencies: chargeCurrencies(),
  charges: chargesConfigForClient(chargesConfig(), client, legacyAppCheckout()),
  deliveryCountries: deliveryCountries(),
}))
