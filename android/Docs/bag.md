# Bag + Checkout (Android, `features/bag/`)

Mirrors `ios/Yard/Features/Bag/` (see `ios/Docs/bag.md`) type for type.

## Files

| iOS | Android |
|---|---|
| BagView.swift | BagView.kt (`BagView()`, `BagView(quotes)`, `BagViewModel`, `BagLineRow`, `BagGroupHeader`, `BagGroupFooter`, `BagNotice`, `BagSkeleton`, shared `BagOptionsMenu`/`BagCountryMenu`, `BagAnimatedPrice`) |
| CheckoutView.swift | CheckoutView.kt (`CheckoutView()`, `CheckoutView(model)`, `CheckoutSection`, `CheckoutTextField`, `CheckoutMenuField`, `CheckoutOptionRow`, `CheckoutBrandShipping`, `CheckoutSummaryRow`, `CheckoutSkeleton`) |
| CheckoutModel.swift | CheckoutModel.kt (`CheckoutModel : ViewModel`, `CheckoutDraft`, `CheckoutShippingBlock`, `CheckoutPart`) |
| PayBarState.swift | PayBarState.kt (`PayBarState`: what the pay bar shows, pure) |
| BagAPI.swift | BagAPI.kt (`BagEstimate`, `BagQuoteOption`, `BagGroupQuote`, `BagQuoteLoader`, `BagCheckoutOptions`, `BagCheckout`, `BagStartCheckoutBody`) |
| BagMarkets.swift | BagMarkets.kt (`BagCountry`, `BagMarkets`, `BagPaymentMethod`) |
| BagPaymentSafariView.swift | BagPaymentTab.kt (`BagPaymentTabEffect`, `BagPaymentTab`, `BagPaymentPage`) |

Tests: `app/src/test/java/space/yardstore/app/features/bag/` — `BagMarketsTest` (phone/postcode/region rules,
charge currency, methods, arrival ranges), `BagAPITest` (DTO decoding from realistic route JSON, option fallback,
body encoding), `CheckoutModelTest` (MockWebServer: validation, quotes/totals, pay → hosted page → verify → paid,
poll settles while open, abandoned, still pending, stub, failed, 409, 400 field mapping, 401, idempotency key reuse,
payments off, promo codes, the pay bar's state and the locked slider's reveal), `PayBarStateTest` (ready / locked / working / done,
lock labels, unchanged messages), `BagQuoteLoaderTest` (MockWebServer: GET /api/cart query + decoding, city cap, keeps last answer on
error; shipping total across brands; tablet column widths).

## Endpoints

Same as iOS: `GET /api/cart?currency=&to=&city=` (CartStore + `BagQuoteLoader`), `PATCH`/`DELETE /api/cart/lines/{variantId}`
(CartStore), `GET /api/checkout/options` (incl. `charges` and `deliveryCountries`, `["NG"]` when absent), `POST /api/shipping/quote` (courier brands, with the
address), `POST /api/checkout` (`shipping[]` = `{ brandId, service, option? }`, `promoCodes?`), `GET /api/checkout/promo` (is it
there?) and `POST /api/checkout/promo` (promo codes, below), `GET /api/checkout/{id}`,
`POST /api/checkout/{id}/verify`.

## Funnel steps

`CheckoutFunnel.kt` tells `POST /api/funnel` how far someone gets (`bag`, `sign_in`, `contact`, `address`, `shipping`, `payment`, `review`, each once in a run) and that something failed (codes only). See [activity.md](activity.md) › Funnel. Tests: `CheckoutFunnelTest`.

## Charges and courier delivery (as iOS, see `ios/Docs/bag.md`)

- `core/models/Charges.kt` ports `src/lib/charges.ts` (tests: `app/src/test/.../core/ChargesTest.kt`, mirroring
  `src/lib/charges.test.ts`): 2% service fee clamped ₦100–₦2,500. Config from `GET /api/checkout/options`
  `charges` (defaults when absent). `vatRateBps` is 0 until the server sends a rate; the calculation stays (on
  items + fee, only for NG + NGN, never on delivery). VAT rows and the VAT note show only with a rate, or on an
  older order that paid VAT; otherwise the word is on no screen.
- Bag: Summary card (Subtotal, Shipping, Service fee) on phones, the same rows in the tablet panel;
  "Before delivery" total (items + fee) until every brand is priced; courier brands read
  "Courier, priced at checkout" / "At checkout".
- Checkout: `CheckoutModel.loadCourierQuotes()` asks `POST /api/shipping/quote` with the address once contact +
  address pass the rules (debounced 600 ms, refreshed every 20 min); Yard's courier picks replace the
  brand's own rates: at most **Standard** and **Express** (title = `label`; arrival estimate + the courier's ETA;
  price; "via {courier}" small with its 16 dp logo, left out if it fails to load — `CourierVia`), store pickup
  stays; Pay sends `{ brandId, service, option: key }` and a 409 "A delivery option changed. Choose again." shows
  the message and re-quotes, a stale key falling back so the shopper chooses again; no price → pickup with the reason + Retry, or blocked with the reason +
  Retry; request failure → Retry. `expectedTotalMinor` = items + shipping + fee (+ any VAT). Order detail and the
  confirmation ticket show the Service fee line. Every request sends `X-Yard-Client: 2` (`APIClient.CLIENT_VERSION`).
- Tests: `CheckoutModelTest` courier cases (waiting for address, the request body, courier options and keys sent at
  Pay, address change, no price → pickup, blocked, request failure → retry, no courier brand never asks, delivery
  option changed → re-quote), `CourierOptionMappingTest` (titles, via line, ETA fallback, the placed choice).

## Promo codes (as iOS, see `ios/Docs/bag.md`)

A shop's own codes; the shop pays for the discount. Checkout only, never in the bag. How a code and its row are
written: `core/models/PromoCodes.kt`; the wire: `BagPromoBody` / `BagPromoCheck` in `BagAPI.kt`; the state:
`CheckoutModel` › Promo codes; the screen: `CheckoutPromoLine` in the order summary, under Subtotal.

- **Money**: `discountMinor` comes off the pieces, never off delivery, and the service fee is on the pieces **after** it
  (`CheckoutModel.charges`), as the server works it out; so the slider's amount and `expectedTotalMinor` are the server's
  total. Subtotal shows the pieces before the discount, then "Promo WELCOME10  −₦6,840". From the server
  `subtotalMinor` is always the pieces after the discount (`PromoCodes.beforeDiscount` puts it back for the Subtotal row).
- "Add promo code" ("Add another promo code" with one on) opens the field with Apply (`CheckoutTextField`'s `trailing`). A code that counts closes it and gets a
  row with a remove button, as tall as the line it replaces; one that doesn't keeps the field open with the server's
  sentence under it. One code per shop (the server keeps the one that saves more), at most 10 in a checkout: the line
  goes once every shop in the bag has one. The same word at two shops is one row with both added up (`BagPromoCheck.rows`).
- A code is cleaned as it is typed (`PromoCodes.clean`: A–Z, 0–9, capitals, at most 20). Fewer than 3 characters get "That code
  doesn't work for the shops in your cart." without asking: guesses are limited (20 a minute, 100 a day).
- The codes in use are asked about again when the pieces, quantities or currency change (`promoKey`), after a 409, and right
  before a new checkout is placed; if the total is then not the one on the slider, nothing is sent and the reason
  shows. A code typed but never applied is tried then too. A retry of the same checkout doesn't ask: that checkout holds the code's use already.
- The codes are kept in memory (`BagPromoCheck.kept`) while the shopper goes back to the bag, and let go once the order is placed.
- A code with no price for this bag yet (`promosPending`: just back in checkout, or the check failed) keeps its row
  without an amount. If the check failed, "Your promo code couldn't be checked. Try again, or remove it." shows under it
  with Retry. Pay asks again first, and doesn't place the order until the code is priced or removed. A code that is
  priced isn't held up by a failed check: the server checks it, and the total, when the order is placed.
- Which servers have it: `GET /api/checkout/promo`, once per app start. 405 = it is there (only POST is taken); 404 = an older
  server: no line. POST on an older server is 405 too, and hides it.
- Tests: `CheckoutModelTest` (Promo codes), `core/PromoCodesTest`; screenshots `CheckoutPromoScreenshotTest` →
  `build/outputs/roborazzi/checkout-promo-*.png`.

## Multi-brand delivery (as iOS, see `ios/Docs/bag.md`)

`DeliveryPlan.kt` (pure; `DeliveryPlanTest`) mirrors `DeliveryPlan.swift`: for 2+ brands one order-level choice
(`CheckoutOrderDelivery`: Standard / Express / Custom rows; Express's subtitle from `expressDetail`), **Your parcels** (`CheckoutParcelsSummary`) and a
collapsed **Choose per brand** link (`CheckoutPerBrandLink`) opening the per-brand blocks inline. Model: `orderDelivery`
(Standard by default), `chooseOrderDelivery()`, `choiceKey()`, `perBrandOpen`, `deliveryBrands`,
`deliveryNeedsAttention()`. "from Lagos" = the quote's `brand.originCity` (`BagGroupQuote.originCity`; `brand` is kept
as raw JSON so an odd value never fails the cart). Screenshots: `CheckoutDeliveryScreenshotTest` →
`build/outputs/roborazzi/checkout-3-brands[-express|-per-brand]-<dark|light>.png` (fixture `checkoutThreeBrandsPreviewModel()`).

## Differences from iOS

- **Hosted payment**: `payment.authorizationUrl` opens in a Custom Tab (`WebPages.open`). Custom Tabs have no
  "Done" callback, so the app treats "our activity resumed after the tab took the foreground" as Done and calls
  `paymentPageClosed()` (verify now, then poll every 2 s for ~30 s), exactly like the Swift model. While the tab is
  open the model polls every 3 s (verify every 5th round). When the poll settles/fails while the tab still covers the
  app, `BagPaymentTab.close` restarts the (singleTask) `MainActivity` with CLEAR_TOP, which finishes the tab — the
  iOS equivalent of dismissing the Safari sheet.
- If the website ever verifies `assetlinks.json`, the provider's redirect to `https://yardstore.space/checkout/confirmation?…`
  may open the app via `MainActivity.handleLink` and push a confirmation itself, alongside the model's own push.
  The foundation owns that link handling.
- Swipe to remove = `SwipeToDismissBox` (end to start; snaps back if the DELETE fails). Pull to refresh =
  `PullToRefreshBox` with Yard colours. Menus/pickers = `DropdownMenu` in Yard colours.
- Persisted values (`yard.bag.shipTo`, `yard.bag.shipToCity`, `yard.checkout.draft` as JSON) live in the app's
  SharedPreferences (`Config.preferences`) instead of UserDefaults.
- The bag tab root stays composed while hidden, so it reloads the cart (and re-reads the ship-to country) whenever it
  comes on screen instead of on every `.task`.
- No text-field autofill content types (iOS `textContentType`); keyboard types/capitalisation/IME "Next" are set.
- Not mirrored on either platform: "Saved for later" strip, landmark field (see iOS doc).

## Tablet & large screens (Android only; iOS has no iPad layout)

- **Bag**: Compact = phone layout. Medium = one column capped at `contentMaxWidth` (the bottom bar's content is
  capped too, its background stays full width). Expanded = `AdaptiveContent` row: the lines (header, notices,
  brand groups, taxes note; pull to refresh) on the left, and `BagSummaryPanel` on the right (340–380dp, its own
  scroll): "Order summary" card with Subtotal, Shipping (same words as the checkout summary), total, the
  unavailable-pieces warning and a full-width Checkout. The bottom bar is not shown on Expanded.
- **Checkout**: Compact = phone. Medium = one column capped at `contentMaxWidth`, pay bar content capped.
  Expanded = the form (contact, address, shipping, payment, notes) at reading width on the left and a side
  column (360–400dp, own scroll) with the order summary, payment status/errors/"View order status" and the
  same full-width "Slide to pay" slider (below); no bottom pay bar.
- Skeletons and the empty bag header follow `adaptiveContentWidth()`. `@YardTabletPreviews` on both screens.
- The bag's "Delivering to" pill stays 32dp tall but has a 48dp touch target.

## Slide to pay (the pay bar; as iOS, see `ios/Docs/bag.md`)

The Pay pill is gone. The pay bar (phones and Medium: the bottom bar; Expanded: the side column) keeps
`CheckoutPayStatus` (progress, the error or notice, "View order status") exactly as before, and under it the
shared `SlideToComplete` at full width, in its Dark style (dark track, white knob, dark chevrons: the owner's
"no yellow" sliders of 2026-12-05) with the checkout's opt-ins:

- **Label** "Slide to pay · ₦30,412" (`Formatters.price` of `totalMinor`); the separate Total row is gone because
  the amount is in the label, which shrinks to fit one line (down to 0.8×, like iOS's `minimumScaleFactor(0.8)`)
  rather than cut off the amount at large font sizes. TalkBack reads one element, "Pay ₦30,412", a button whose double-tap pays through
  the same `model.pay()`. 64dp tall (touch target well over 48dp).
- **Idle hint** (`idleHint`): the knob carries "»", whose two chevrons light up in turn while the knob nudges 4dp
  right and back and the label's sheen sweeps, on one 2.7 s loop. Off under reduced motion (a still label).
- **Drag**: the fill grows behind the knob, the label fades, rising `slideTick`s, an early release springs back.
- **Completion without celebrating** (`celebrate = false`): one `YardHaptics.impact()` at the end and the knob holds
  there with a spinner while the model is starting / paying / confirming. If `pay()` starts nothing (form errors,
  a shipping block) the knob springs back after 400 ms with `reject()` and the error shows above as before. No
  check mark; the success haptic stays on `completedCheckoutId`. The old Pay tap haptic is gone.
- **No long-press shortcut** (`longPressCompletes = false`) for a payment.
- **Locked** (`PayBarState.Locked`, `locksWhenDisabled`): until the total is known, while a shipping block stands or
  the options load, the slider is dimmed with a lock on the knob, can't be dragged and says what is missing
  ("Add your delivery address to see the total", "Getting delivery prices…", the block's short `lockLabel`). The
  courier is asked only once contact and address both pass, so while it waits the label names the part still
  missing (`PayBarState.lockMessage`, with `localErrors.keys`): the address if any address field fails, else "Add
  your name and phone to see the total", else "Delivery isn't priced yet". A
  tap or TalkBack's action runs `CheckoutModel.revealPayProblems()`: Pay's checks without paying (every field's
  error shows, the same message Pay would show), a `reject()` haptic, and the first part with a problem
  (`firstPayProblemPart`) is brought into view, top edge first (`BringIntoViewRequester` on the Contact, Address,
  Shipping and Payment sections; a section taller than the screen shows its start, not its end). Payments paused: "Payments are paused right now", no action. Once the total is known the
  slider is enabled even with field errors; sliding runs `pay()`, whose checks show them (and the knob springs back).
- **"Paying with Card · Change"** above the slider when the market offers more than one method (`methods.size > 1`,
  idle, payments open); it brings the Payment section into view.
- The decision is `PayBarState.make(phase, paymentsClosed, optionsReady, shippingBlock, totalMinor, currency,
  missingFields)` (pure). The "left without paying" note now says "Slide to pay to go back to it."

## Premium pass, round 2
- Checkout stages are numbered (1 Contact, 2 Delivery address, 3 Shipping, 4 Payment); a stage's number turns into
  an acid check when its fields pass the form's own rules (`localErrors`) or, for shipping, when every brand has a
  priced option (`shippingMinor`). Reduced-motion aware.

## Delivery area (Nigeria only for now)

`DeliveryArea.kt` ports the website's `src/lib/delivery-area.ts`. Outside `deliveryCountries` the bag
and product page show "Delivers within Nigeria only for now" (shipping "At checkout", never "Doesn't ship
to …" or "Remove its pieces"); checkout offers only the area's countries — one country is a fixed
"Nigeria" with "Yard delivers within Nigeria only for now." under it. A brand's own gap inside the area
keeps "Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue."
