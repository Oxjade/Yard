# Bag + Checkout (`ios/Yard/Features/Bag/`)

Steps and errors for Yard's funnel report (`bag` to `review`, codes only): activity.md.

## Screens

- **BagView()** (tab root Bag, `.bag`): lines grouped by brand (each brand ships its own parcel),
  per row photo, title, variant, line price, `QuantityStepper` (0 removes), swipe to remove; per-brand
  subtotal, shipping price and "Est. arrival" from the server quote; delivery-country menu; cart
  `issues` notice; a Summary section (Subtotal, Shipping, Service fee; VAT only while the server has a rate);
  bottom bar with the Total (or "Before delivery" = items + fee while a brand's delivery isn't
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
  Order summary (rows, promo code line, Subtotal / Promo CODE / Shipping / Service fee / Total) and a bottom **Slide to pay**
  bar (below).
  Courier brands: "ships by courier, priced once your address is in" until contact + address pass
  the local rules; then POST /api/shipping/quote with the address (debounced, refreshed every 20 min)
  and Yard's courier picks replace the brand's own rates: at most **Standard** and **Express**
  (title = the option's `label`; arrival estimate + the courier's ETA; price incl. Yard's handling
  charge; "via GIG Logistics" small with the courier's 16 pt logo, left out if it fails to load),
  store pickup stays. Pay sends the option's `key` (it decides); 409 "A delivery option changed.
  Choose again." → the message, a re-quote, and a stale choice falls back so the shopper picks again. No courier price → store pickup chosen with the server's
  reason + Retry, or the brand is blocked with the reason + Retry; a failed request → Retry. Signed out → sign-in
  gate (the Sign in sheet opens by itself only when the server said nobody is signed in, never after
  a failed session read). Payments off → the server's "Payments open soon…" notice, the slider
  locked. Stub mode → notice; the checkout goes straight to the confirmation (nothing charged).
- **Pay bar** (`payBar`, state from `PayBarState.swift`, pure, tests `YardTests/PayBarStateTests.swift`): the
  progress row, the red error or neutral notice and "View order status" as before, then (only when the
  country, currency and provider offer more than one method) "Paying with Card · Change", which scrolls to
  Payment (kept, inactive, while the payment runs so the bar doesn't jump), then the shared
  `SlideToConfirm`, full width, dark track and white knob (no yellow), with
  `celebratesOnComplete: false`, `idleHint: true`, `locksWhenDisabled: true`:
  - **ready** (the total is known): "Slide to pay · ₦30,412" (`Formatters.price`; VoiceOver "Pay ₦30,412",
    double-tap pays). Idle: the knob's » chevrons light in turn, the knob nudges 4 pt right and back, the
    label's sheen sweeps (2.7 s loop; all off under Reduce Motion). Sliding: fill behind the knob, the label
    fades, rising ticks, an early release springs back. At the end: one medium tap, the knob holds with a
    spinner while starting / paying / confirming; if `pay()` starts nothing (form errors, a shipping block)
    the knob springs back with a warning and the error shows as before. No success from the slider: the
    screen's own success haptic on `completedCheckoutId` stays. Field errors don't lock it: sliding shows them.
  - **locked** (no total, a shipping block, options loading): dimmed knob with a lock, not draggable,
    a short label ("Add your delivery address to see the total", "Getting delivery prices…", "Remove
    unavailable pieces to pay", …: `CheckoutShippingBlock.lockLabel`; the full `shippingBlock` messages are
    unchanged). A courier brand waits for contact and address both, so its label names what is still
    missing (`PayBarState.lockMessage`): the address, else "Add your name and phone to see the total".
    A tap or the VoiceOver action runs `revealPayProblems()`: Pay's checks without paying
    (field errors show, Pay's message), a warning haptic, and the first problem scrolled into view.
    Payments paused → "Payments are paused right now", no action.
  - The stage pills show **Pay** once the slider is ready (Details before).
- **Multi-brand delivery** (2+ brands; `DeliveryPlan.swift`, pure; tests `YardTests/DeliveryPlanTests.swift`): ONE
  delivery choice for the order instead of per-brand selection. **Standard** = each brand's cheapest parcel option
  (tie → sooner), **Express** = each brand's fastest (tie → cheaper), shown only when it differs, with "Kente House
  ships Standard only" / "2 brands ship Standard only"; when Express doesn't bring the order's last day forward its
  subtitle reads "2 parcels arrive sooner, by Fri 11 Dec" (`expressDetail`); each row has the order's delivery total and "Everything
  arrives by Fri 18 Dec" (pickup left out; no total → "After your address" / "—" like the summary). Never store
  pickup or an unavailable option. Default = Standard (`CheckoutModel.orderDelivery`; `choiceKey(for:)` = the
  shopper's per-brand pick, else the order-level pick). A per-brand change that matches neither shows a selected
  **Custom** row. Below: **Your parcels** (read-only: brand, "from {city}" from the quote's `brand.originCity`, the
  chosen option's arrival, price, "via {courier}", "arrives first" / "arrives last"; pickup → "ready for pickup";
  unpriced → "arrival shown once priced"). Then **Choose per brand** ("(store pickup available)" when any brand
  offers it), collapsed by default, opens the per-brand blocks inline; a brand needing attention (courier waiting /
  failed, doesn't ship here, pickup-only fallback) shows its block anyway. Pay is unchanged (same `shipping[]`).
- Payment: the provider's hosted page (`payment.authorizationUrl`, Paystack or Bachs) opens in
  `SFSafariViewController` (full-screen cover). While it is open the app polls the checkout; on
  Done it verifies and polls ~30 s. Paid/review → `router.pop()` + `.orderConfirmation(checkoutId:)`
  (OrderConfirmationView belongs to the orders agent) and the cart is reloaded. Failed / expired /
  "abandoned" / still pending → a message (nothing charged) and, when still pending, "View order status".

## Endpoints

- `GET /api/cart?currency=&to=&city=` (via `CartStore` for lines; again via `BagQuoteLoader` for the
  per-brand quote with estimates — the shared `ShippingOption` has no `estimate`)
- `PATCH /api/cart/lines/{variantId}`, `DELETE /api/cart/lines/{variantId}` (through `CartStore`)
- `GET /api/checkout/options` (mode, provider, charge currencies, `charges`: service fee config and VAT rate,
  `deliveryCountries`: where Yard delivers, `["NG"]` when absent — see DeliveryArea.swift)
- `POST /api/shipping/quote` (to, city, currency, groups[] of the courier brands, `address` = the
  same name/phone/line1/city/postcode Pay sends as `shipTo`, so the courier price held is the one charged)
- `POST /api/checkout` (idempotencyKey, currency, shipTo, shipping[] = { brandId, service, option? }
  with `option` = the courier option key "c:{courier}:{service}", expectedTotalMinor = items +
  shipping + service fee (+ any VAT), paymentMethod). The key stays the same for the same details, so a retry
  returns the checkout it started; "the same" is compared with sorted keys (`CheckoutModel.signature`), as
  `JSONEncoder` doesn't promise an order. "View order status" of an earlier checkout stays until the server answers.
- `POST /api/checkout/promo` { currency, codes } → { applied, refused, discountMinor } (Promo codes, below);
  `POST /api/checkout` then takes `promoCodes` (left out when no code is on)
- `GET /api/checkout/{id}`, `POST /api/checkout/{id}/verify`

## Charges (buyer service fee; no VAT)

`Core/Models/Charges.swift` is a port of the website's `src/lib/charges.ts` (tests:
`YardTests/ChargesTests.swift`, mirroring `src/lib/charges.test.ts`): fee = 2% of the items,
clamped ₦100–₦2,500 (bounds converted with the static FX for other currencies). Config from
`GET /api/checkout/options` `charges` (defaults when absent). Every request sends
`X-Yard-Client: 2` (`APIClient.clientVersion`): the server gives legacy "1" apps no fee.
Order detail and the confirmation ticket show "Service fee" when the DTOs carry one.

VAT is 0, in the server's default and in the app's own fallback. The calculation stays: if the
server's `charges.vatRateBps` is above 0, bag and checkout show a "VAT (7.5%)" row and note again
(delivery in NG charged in NGN, on items + fee, never on delivery). An older order that paid VAT
keeps its VAT row. With no rate and no VAT on the order, the word VAT is on no screen.

## Promo codes

`PromoCodes.swift` (rules + answers), `CheckoutModel` (state), `CheckoutPromoLine` / `CheckoutPromoRow` in
`CheckoutView.swift`. Tests: `YardTests/PromoCodeTests.swift`, and paying with codes on a stand-in server in
`YardTests/CheckoutPayTests.swift`. Checkout only, never in the bag.

- The shop pays: the discount comes off its pieces, never off delivery. The service fee is worked out on
  the pieces **after** the discount (`CheckoutModel.itemsMinor`), as the server does, so the slider's amount and
  `expectedTotalMinor` are the server's total. The Subtotal row is the pieces before it, then "Promo CODE  −₦x".
- "Add promo code" ("Add another promo code" with one on) opens the field with Apply. A code that works closes it and gets its row with a remove
  button; one that doesn't keeps the field open with the server's sentence under it. One code per shop, codes
  of several shops in one checkout (at most 10): the line goes once every shop in the bag has one. A better code
  just takes the place of the other of its shop. The same word at two shops is one row with both added up
  (`PromoCodes.rows`), and is sent once.
- A code is cleaned before it is sent (capitals, no spaces). What can't be a code (3–20 letters and digits) gets
  "That code doesn't work for the shops in your cart." without asking: guesses are limited (20 a minute).
- Asked again when the pieces, quantities or currency change (`promoKey`), after a 409, and before paying. If the
  total is then not the one on the slider, nothing is sent: the new total and the reason show first. A code left
  in the field without Apply is tried when they slide. A retry of the same checkout doesn't ask: it has its codes
  already, and if it was paid meanwhile the cart is empty and they would be refused.
- The codes are kept in memory while the person goes back to the bag, and let go once the order is placed.
- A code with no price for this bag yet (`promosPending`: just back in checkout, or the check failed) keeps its row
  without an amount. If the check failed, "Your promo code couldn't be checked. Try again, or remove it." shows
  under it with Retry. Pay asks again first, and doesn't place the order until the code is priced or removed. A
  code that is priced isn't held up by a failed check: the server checks it, and the total, when the order is placed.
- Which servers have it: `GET /api/checkout/promo` once per app start. 405 = it is there (only POST is taken),
  404 = an older server (it looks for a checkout called "promo"): no line. POST on an older server is 405 too.
- In every DTO `subtotalMinor` is the pieces **after** the discount and `discountMinor` what came off; both
  new fields (`discountMinor`, `promoCode` / `promoCodes`) are optional.

## Files

`PromoCodes.swift`, `BagView.swift`, `CheckoutView.swift`, `CheckoutModel.swift` (form, validation, pay + polling),
`BagAPI.swift` (quote/checkout models, `BagQuoteLoader`), `DeliveryPlan.swift` (order-level delivery + Your parcels), `BagMarkets.swift` (countries, phone /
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
