# Bag + Checkout (`ios/Yard/Features/Bag/`)

## Screens

- **BagView()** (tab root Bag, `.bag`): lines grouped by brand (each brand ships its own parcel),
  per row photo, title, variant, line price, `QuantityStepper` (0 removes), swipe to remove; per-brand
  subtotal, shipping price and "Est. arrival" from the server quote; delivery-country menu; cart
  `issues` notice; a Summary section (Subtotal, Shipping, Service fee, VAT (7.5%) + the VAT note);
  bottom bar with the Total (or "Before delivery" = items + fee + VAT while a brand's delivery isn't
  priced) and the Checkout pill (signed out → Sign in sheet). A brand that ships by courier
  (`courierPending` on its cart quote) reads "Courier, priced at checkout" / "At checkout", and
  Shipping in the summary reads "At checkout".
  Empty state "Your bag is empty" → "Discover brands" (`.brandsDirectory`). Skeleton while loading,
  `EmptyState.error` on failure, pull to refresh.
- **CheckoutView()** (`.checkout`): one scrolling page: Contact (name, phone with per-country
  validation), Delivery address (country, street, apartment, city, state/region picker or field,
  postcode — rules ported from `src/components/market/checkout/rules.ts`), Shipping per brand
  (options from the quote, with price and arrival; "doesn't ship here" → remove that brand's pieces),
  Payment method (card / bank transfer / USSD / mobile money, by country + charge currency + provider),
  Order summary (rows + Subtotal / Shipping / Service fee / VAT / Total) and a bottom **Pay** pill.
  Courier brands: "ships by courier, priced once your address is in" until contact + address pass
  the local rules; then POST /api/shipping/quote with the address (debounced, refreshed every 20 min)
  and Yard's courier picks replace the brand's own rates: at most **Standard** and **Express**
  (title = the option's `label`; arrival estimate + the courier's ETA; price incl. Yard's handling
  charge; "via GIG Logistics" small with the courier's 16 pt logo, left out if it fails to load),
  store pickup stays. Pay sends the option's `key` (it decides); 409 "A delivery option changed.
  Choose again." → the message, a re-quote, and a stale choice falls back so the shopper picks again. No courier price → store pickup chosen with the server's
  reason + Retry, or the brand is blocked with the reason + Retry; a failed request → Retry. Signed out → sign-in
  gate + Sign in sheet. Payments off → the server's "Payments open soon…" notice, Pay disabled.
  Stub mode → notice; the checkout goes straight to the confirmation (nothing charged).
- **Multi-brand delivery** (`DeliveryPlan.swift`, pure; tests `YardTests/DeliveryPlanTests.swift`): with 2+ brands
  that each have 2+ parcel options, a **Set all** `SegmentedPill` (Cheapest / Fastest) sits above the per-brand
  choices. Cheapest = lowest charged price per brand (tie → sooner), Fastest = earliest arrival (tie → cheaper);
  never store pickup or an unavailable option. The other segment shows the delivery difference ("Fastest +₦6,800").
  Neither segment is on until tapped, nor after a per-brand change (`CheckoutModel.choose`); the default
  preselection is unchanged. Below the choices, **Your parcels** (2+ brands): "Everything arrives between Thu 10 and
  Fri 18 Dec" (earliest start → latest end of the chosen dated options; omitted when none), then brands in arrival
  order with the range, "arrives first" / "arrives last"; pickup → "ready for pickup" (outside the range), no
  price/estimate → "arrival shown once priced". "from Lagos" from the quote's `brand.originCity` (GET /api/cart's
  group quote and the courier quote both carry it; decoded leniently, empty → left out). Pay is unchanged: it sends the choices as before.
- Payment: the provider's hosted page (`payment.authorizationUrl`, Paystack or Bachs) opens in
  `SFSafariViewController` (full-screen cover). While it is open the app polls the checkout; on
  Done it verifies and polls ~30 s. Paid/review → `router.pop()` + `.orderConfirmation(checkoutId:)`
  (OrderConfirmationView belongs to the orders agent) and the cart is reloaded. Failed / expired /
  "abandoned" / still pending → a message (nothing charged) and, when still pending, "View order status".

## Endpoints

- `GET /api/cart?currency=&to=&city=` (via `CartStore` for lines; again via `BagQuoteLoader` for the
  per-brand quote with estimates — the shared `ShippingOption` has no `estimate`)
- `PATCH /api/cart/lines/{variantId}`, `DELETE /api/cart/lines/{variantId}` (through `CartStore`)
- `GET /api/checkout/options` (mode, provider, charge currencies, `charges`: VAT + service fee config,
  `deliveryCountries`: where Yard delivers, `["NG"]` when absent — see DeliveryArea.swift)
- `POST /api/shipping/quote` (to, city, currency, groups[] of the courier brands, `address` = the
  same name/phone/line1/city/postcode Pay sends as `shipTo`, so the courier price held is the one charged)
- `POST /api/checkout` (idempotencyKey, currency, shipTo, shipping[] = { brandId, service, option? }
  with `option` = the courier option key "c:{courier}:{service}", expectedTotalMinor = items +
  shipping + service fee + VAT, paymentMethod)
- `GET /api/checkout/{id}`, `POST /api/checkout/{id}/verify`

## Charges (VAT 7.5% + buyer service fee)

`Core/Models/Charges.swift` is a port of the website's `src/lib/charges.ts` (tests:
`YardTests/ChargesTests.swift`, mirroring `src/lib/charges.test.ts`): fee = 2% of the items,
clamped ₦100–₦2,500 (bounds converted with the static FX for other currencies); VAT = 7.5% of
items + fee, only for delivery in NG charged in NGN; delivery is never in the VAT base. Config
from `GET /api/checkout/options` `charges` (defaults when absent). Every request sends
`X-Yard-Client: 2` (`APIClient.clientVersion`): the server gives legacy "1" apps no fee/VAT.
Order detail and the confirmation ticket show "Service fee" and "VAT (7.5%)" when the DTOs carry them.

## Files

`BagView.swift`, `CheckoutView.swift`, `CheckoutModel.swift` (form, validation, pay + polling),
`BagAPI.swift` (quote/checkout models, `BagQuoteLoader`), `DeliveryPlan.swift` (Set all + Your parcels), `BagMarkets.swift` (countries, phone /
postcode rules, charge currency, payment methods, arrival formatting, persisted ship-to),
`BagPaymentSafariView.swift`. Private helpers are prefixed `Bag…` / `Checkout…`.

## Notes / unfinished

- The checkout charges in the provider's currency (`chargeCurrency`), so the checkout re-reads the
  cart in that currency; prices there can differ from the bag's display currency (a notice says so).
- Delivery details are remembered on the device (`yard.checkout.draft`); there is no address API to
  share with You › Addresses.
- No "Saved for later" strip under the bag (website has one) and no landmark field (not sent to the server).
- Paystack's callback is an https page, so `ASWebAuthenticationSession` can't auto-close on iOS 17.0;
  SFSafariViewController + polling is used instead.

## Delivery area (Nigeria only for now)

`DeliveryArea.swift` ports the website's `src/lib/delivery-area.ts`. Outside `deliveryCountries` the bag
and product page show "Delivers within Nigeria only for now" (shipping "At checkout", never "Doesn't ship
to …" or "Remove its pieces"); checkout offers only the area's countries — one country is a fixed
"Nigeria" with "Yard delivers within Nigeria only for now." under it. A brand's own gap inside the area
keeps "Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue."
