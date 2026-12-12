# Courier shipping (Shipbubble)

Yard can connect a Nigerian courier aggregator for **live courier rates at checkout, pickup
booking, labels and tracking**. Shipbubble is the one adapter built today; the provider interface
is written so Topship (or another aggregator) can plug in behind it once its API is documented.

Nothing changes until `YARD_SHIPPING_PROVIDER` is set: the default is `off`, and brands keep their
own rates and add tracking by hand, as before.

**Money model: "Yard pays, shopper refunds Yard".** The shopper pays the courier's live price plus
Yard's **courier handling charge** (`YARD_COURIER_HANDLING_MINOR`, ₦100) as one delivery price; there
is no separate line. When the brand books the pickup in Studio, Yard's own courier wallet (Yard's
Shipbubble account) pays the courier. The ledger keeps that shipping money out of the brand's
earnings: it is never paid out to the brand, and Admin sees shipping collected vs shipping spent.
The handling charge is Yard revenue; it pays the ₦50 Bachs fee of the per-order wallet top-up
(below). Delivery, handling included, stays outside the VAT base (src/lib/charges.ts).

Example: a ₦3,000 courier price → the shopper pays ₦3,100 for delivery. With top-ups on and the
wallet short, Bachs sends ₦3,000 to the wallet and charges ₦50 on top; Yard nets ₦50.

## Owner setup

1. **Create the Shipbubble account** at <https://app.shipbubble.com> for Yard's business (not a
   brand's). Shipbubble serves the country the account is registered in only, so register it in
   Nigeria. Finish the business verification Shipbubble asks for: an account has to be verified
   before its wallet can be funded and live labels booked.
2. **Fund the wallet** in the Shipbubble dashboard (Wallet). Every booked pickup is paid from it.
   Either keep enough for a few days of orders (Admin › Delivery shows the balance and warns under
   ₦20,000, `YARD_COURIER_WALLET_LOW`), or let Yard fund it per order from its Bachs balance
   (**Courier wallet top-ups**, below).
3. **Get the API keys** in the Shipbubble dashboard (Settings › API keys & webhooks). There are two:
   `sb_sandbox_…` (test: no courier collects, nothing is charged) and `sb_prod_…` (live). Start with
   the sandbox key, check a full order on staging, then switch to the live key.
4. **Put the key on the server, never in chat, email, a ticket or the repository.** On the server,
   edit `/etc/yard.env` as root and add:

   ```sh
   YARD_SHIPPING_PROVIDER=shipbubble
   SHIPBUBBLE_API_KEY=sb_prod_...          # paste it here, on the server only
   # SHIPBUBBLE_WEBHOOK_SECRET=...         # optional, see below
   # YARD_COURIER_ABSORB_CAP=100000        # optional, kobo: price rises Yard absorbs silently (default ₦1,000)
   # YARD_COURIER_WALLET_LOW=2000000       # optional, kobo: Admin alert line (default ₦20,000)
   # YARD_COURIER_QUOTE_MINUTES=30         # optional: how long a shopper's courier price is held (5–120)
   # YARD_COURIER_HANDLING_MINOR=10000     # optional, kobo: Yard's handling charge on each courier price (default ₦100)
   # YARD_COURIER_TOPUP_DAILY_MAX_MINOR=10000000  # optional, kobo: most the wallet top-ups send a day (default ₦100,000)
   ```

   The owner runs with `YARD_COURIER_ABSORB_CAP=0` (the code default stays ₦1,000): a re-quote that
   costs more than the shopper paid then alerts Admin from the first naira, and "the wallet covers
   it" means exactly the order's courier money.

   Check it before restarting (from the live release, as in docs/DEPLOY.md):

   ```sh
   sudo runuser -u yard -- bash -c 'set -a; . /etc/yard.env; set +a; cd /home/yard/app && node tools/check-env.mjs'
   ```

   A missing or malformed key is listed there (and stops a production start), like the payment
   keys. The startup log says `[yard] shipping: Shipbubble (live)` or `(SANDBOX key …)`.
5. **Set the webhook URL** in the Shipbubble dashboard (Settings › API keys & webhooks › Webhook):

   ```
   https://<domain>/api/webhooks/shipbubble
   ```

   Shipbubble signs each delivery with the **API key** (header `x-ship-signature`), so no extra
   secret is needed. If Shipbubble ever gives the account a separate signing secret, put it in
   `SHIPBUBBLE_WEBHOOK_SECRET`; both are accepted.
6. **Switch it on**: `YARD_SHIPPING_PROVIDER=shipbubble` (step 4), then restart. To turn couriers off
   again, set it to `off` (or remove it) and restart: checkout goes back to the brands' own rates;
   shipments already booked keep their tracking.
7. **Brands have no delivery setup to do.** Sign-up asks nothing about delivery, and when Yard
   approves a brand the business address from its application becomes its **pickup address**,
   checked with Shipbubble ([Sign-up and approval](#sign-up-and-approval)). A brand only acts when
   that address isn't verified (it left the street line empty, or Shipbubble refused it): Studio's
   banner asks for it, in **Studio › Shipping & fulfilment › Delivery providers** (or the location
   link). Its shoppers never wait for it: a Nigerian brand without a verified address is priced from
   a stand-in sender ([Brands without a verified pickup address](#brands-without-a-verified-pickup-address)).
   The address is where a rider collects, and booking a pickup needs it verified.

Production rule: staging first. Test with the sandbox key on staging (an order, Book pickup, the
webhook) before the live key goes on production.

## What shoppers, brands and Admin see

In short, with couriers on (`YARD_SHIPPING_PROVIDER=shipbubble`), Yard delivering within Nigeria:

- **Shoppers** always get a courier price for a Nigerian brand, never the brand's own flat rates:
  "Courier delivery from ₦2,700" on product pages (₦4,000 for a shopper in another state), "At
  checkout" in the bag, then at checkout the courier's live Standard (and Express when it's really
  faster) plus Yard's ₦100 handling. When Shipbubble is down or slow, Yard's own courier price
  instead: by default ₦3,500 in the same state, ₦9,000 to other states, plus ₦500 / ₦1,500 a kg
  over 2 kg. An address Shipbubble refuses, or a route with no door-to-door courier, gets no courier
  price (no rider could be booked for it): the shopper is told to check the address, or to choose
  the brand's store pickup if it has one.
- **Brands** set nothing up for delivery. Sign-up has no delivery choices; at approval the business
  address from the application becomes the pickup address (checked with Shipbubble). Until a brand
  has a verified address of its own, its shoppers are priced from Yard's verified city point in its
  state, else Yard's own price, and Studio asks for the address, which booking a rider needs. A new
  address Shipbubble refuses never replaces a verified one. Brands are told to book each paid
  courier order (a push, an email, one reminder from the ship-by day), and a pickup the courier
  cancelled before collecting the parcel can be booked again. A brand that delivers a
  courier-priced parcel itself (it records the shipment, and no Yard pickup was booked) gets the
  courier money, less Yard's handling, when the order completes.
- **A brand's own flat rates** (Studio › Shipping, Zones & rates) are used only if couriers are
  unavailable: couriers off, a brand shipping from outside Nigeria, or a store app build that
  can't buy a courier price (`X-Yard-Client: 1`) on a brand priced from a stand-in. A checkout
  charging in another currency is asked to pay in naira, never given the flat rates.

In detail:

- **Sign-up** (Studio onboarding › Payments and shipping): no delivery choices. The Delivery panel
  is one line: "Courier delivery — shoppers pay the courier's price at checkout. Couriers collect
  from your address." No zones, rates or pickup option to tick. A draft saved before this (Within
  Nigeria / Across West Africa / Worldwide / Pickup, or nothing ticked) passes the step as it is: the
  wizard reads it as courier delivery, and the server stores `payments.delivery` as `["domestic"]`
  whatever an older web draft or app build sends ([Sign-up and approval](#sign-up-and-approval)).
- **Product page** (`GET /api/shipping/estimate`, `productEstimate` in `quote.ts`): a courier
  brand shows **"Courier delivery from ₦2,700"** (`YARD_COURIER_FROM`; `YARD_COURIER_FROM_OTHER_STATE`,
  ₦4,000, when the shopper's city is in another state than the brand's; converted to the shopper's
  currency) with Yard's arrival estimate for the shopper's city (1–3 business days in transit in the
  brand's state, 2–5 elsewhere or when the city is unknown), plus its store pickup if it has one. A
  brand priced by Yard's own price (a `state` stand-in, below) shows that exact price for the
  parcel's weight instead (the same-state one when the city is unknown).
  Never the brand's own Standard/Express prices or "free over". The estimate's one Standard option
  carries `priceFrom: true`; no Shipbubble call is made (cost stays flat with traffic). A brand that
  doesn't ship by courier shows its own rates as before.
- **Cart** (no address yet): a courier brand's parcel is **priced at checkout** (`courierPending`:
  "At checkout" in the bag, "After your address" in the checkout summary), in **every currency**
  (a bag shown in USD no longer falls back to the brand's converted flat rate), plus its store
  pickup if it has one.
- **Checkout › Shipping** (once contact and address are in, signed in): per brand, **Yard picks the
  courier**: at most two options, **Standard** (the cheapest rate; a tie goes to the faster ETA) and
  **Express** (the fastest rate by its ETA; a tie goes to the cheaper), each with its price, the
  courier's ETA words, Yard's arrival estimate and a small "via GIG Logistics" line with the
  courier's logo, plus the brand's store pickup if it offers one. Express is left out when it is
  the same rate as Standard, or not really faster (as fast, or either ETA unreadable). Couriers on
  `YARD_COURIER_EXCLUDE` (ids or names) are dropped before picking. The option key stays the rate's
  own `c:{courierId}:{serviceCode}`, so a held quote always shows the same two options, and the
  order books exactly the courier and service the shopper paid for (`pickCourierTiers` in
  `courier-core.ts`). The order's shipping label reads "Standard · GIG Logistics". The price is held for
  `YARD_COURIER_QUOTE_MINUTES` (30): the checkout charges exactly what was shown. After that, or if
  the option disappears, checkout answers "A delivery option changed. Choose again."
  If Shipbubble is down or slow, refuses the address, or answers with no door-to-door courier,
  the shopper gets **Yard's own courier price** instead (below); checkout never dead-ends on the
  courier and never falls back to the brand's own rates. A brand shipping from Nigeria without a
  verified pickup address of its own is a courier brand too, priced from a stand-in sender
  ([below](#brands-without-a-verified-pickup-address)); only couriers off and brands shipping from
  outside the courier area keep their own rates. Courier prices are charged only when the checkout charges in NGN (Shipbubble prices and
  charges in naira, and the order's courier money must be naira for the ledger): a checkout charging
  another currency gets the brand's own rates.
- **Checkout › Shipping, two or more brands** (website; pure logic in
  `src/components/market/checkout/delivery-plan.ts`, tested): **one choice for the whole order**,
  as option cards. **Standard** sets every brand to its cheapest available parcel option (tie →
  earlier arrival), **Express** to its fastest (tie → cheaper); each shows the delivery total and
  "Everything arrives by {latest day}". Express appears only when some brand really has a faster
  option, with "Kente House ships Standard only" / "2 brands ship Standard only" for the rest.
  When Express doesn't bring the latest day forward (a Standard-only brand still arrives last),
  its line reads "2 parcels arrive sooner, by Fri 11 Dec" (the brands it makes faster, and the
  latest day among them) instead of "Everything arrives by …".
  Store pickup and unavailable options are never set from here. A brand not priced yet makes the
  total "from ₦X" ("Priced parcels arrive by …"). The order starts on **Standard**: a brand the
  shopper hasn't chosen for (or whose stored choice the quote no longer offers) is set to its
  cheapest parcel option; before, the default was the option whose service is `standard`, which
  is the same in practice (a courier brand's Standard is its cheapest rate) and differs only when
  a brand's own Express costs less. Below: **Your parcels**, read-only, brands by expected arrival
  with "from {origin city}" (the quote's `brand.originCity`), the chosen option's arrival words,
  price and "via {courier}", the first and last marked; pickup reads "ready for pickup …" and is
  left out of the range; unpriced reads "arrival shown once priced". **Choose per brand** (or
  "Choose per brand (store pickup available)") expands the per-brand option cards inline; any
  mix there shows as a selected **Custom** card with its total and arrival. A brand that needs the
  shopper (can't ship here, courier unpriced, pickup only) always shows its own card. Single-brand
  carts are unchanged. Client-side only: the keys sent to `POST /api/checkout`, the prices charged
  and every API response are unchanged.
- **Studio › Shipping & fulfilment › Zones & rates**: labelled **"Used only if couriers are
  unavailable"**: with couriers on, parcels from Nigeria to shoppers paying in naira are priced by
  the courier, never by these flat rates; they apply only when couriers are off (or for a store app
  build that can't buy a courier price). Yard delivers within Nigeria only (`YARD_DELIVERY_COUNTRIES`), so a
  zone can be switched on only when it prices a country Yard delivers to (`zoneDelivers` in
  `src/components/studio/shipping/model.ts`, the same first-zone-that-lists-it rule as checkout):
  for a brand shipping from Nigeria that's Domestic. Regional and International show "Yard delivers
  within Nigeria only for now. This zone stays off." with the switch disabled; one already on (a brand
  approved before this, or a seeded one) can be switched off, not back on. **Add a custom zone** is
  hidden while no free country is in the delivery area. Nothing is deleted: the rows stay, and the
  server's save is unchanged (checkout refuses addresses outside Nigeria anyway). The
  `deliveryCountries` list comes with `GET /api/studio/shipping`.
- **Studio › Orders › an order paid with a courier rate**: a **Courier** panel and a **Book pickup**
  button (Fulfilment, Admin or Owner role). Booking pays the courier from Yard's wallet, saves the
  tracking code (and the courier's waybill when Shipbubble returns one), and moves the order to
  **shipped**; the shopper gets the "shipped" notification and email. **Print label** opens Yard's
  100 × 150 mm label (sender, receiver, courier, order, tracking barcode).
  Idempotent: the order's one booking is claimed before Shipbubble is called, so a double click,
  two tabs or two members book once. If the stored rate can't be reused (the token expired after 7
  days, its pickup date passed, or it wasn't quoted from where the rider will go), Yard re-quotes
  from the brand's own verified pickup address and books the same courier, or checkout's Standard
  when it's gone ([Booking a pickup safely](#booking-a-pickup-safely)); a higher price is absorbed
  by Yard, silently up to `YARD_COURIER_ABSORB_CAP`, with an Admin alert above it. The booking goes
  ahead either way, so the brand isn't held up. Without a verified pickup address of its own the
  brand can't book; the panel says what to fix with an **Add pickup address** button.
  If Shipbubble's answer to the booking is lost (timeout, 5xx), the shipment is marked **being
  checked** and is never booked blind a second time; Admin is alerted (check the Shipbubble
  dashboard; the brand can add tracking by hand meanwhile).
- **Tracking**: Shipbubble's webhooks move the order on: picked up → in transit, completed →
  delivered (the return window starts), cancelled → a delivery exception and an Admin alert (the
  brand can book the pickup again). The
  shopper is notified and emailed ("shipped", "delivered"); the brand gets a notification. An hourly
  job also asks Shipbubble about booked shipments with no news for 6 hours (at most 25 a run).
- **Order page › "How far away is your order"** (shopper, `tracking` on the delivery DTO): "Your
  order is about 12 km away" (whole km from 10 km, one decimal below), a straight line to the
  shopper's address, updated as the shipment moves:
  - paid, not shipped: measured from the brand's pickup point ("…at Lagos Static's pickup point");
  - shipped / in transit: from where the courier last reported the parcel when its tracking places
    it ("…(last reported in Ibadan hub)"), else still from the pickup point, and the copy says so;
  - out for delivery: "Out for delivery — on its way to you" (no pickup-point number);
  - delivered, returned, cancelled, unpaid or store pickup: hidden.
  Points, best first: Shipbubble's own coordinates (address validation's `latitude`/`longitude`
  for the pickup address, stored on `courier_settings.pickup_lat/lng`, and for the shopper's
  address, stored on `courier_quotes.receiver_lat/lng` and copied to the order's courier choice;
  a tracking event's coordinates for the parcel), else **Yard's gazetteer**
  (`src/lib/around/gazetteer.ts`, the neighbourhood or city the address or the courier's location
  words name; approximate, "by city"). No paid geocoder is called. When either end is only
  city-level and both are in the same city, it says "in your city" instead of a number. Nothing is
  shown when Yard can't place an end (a town the gazetteer doesn't know). Code:
  `src/server/shipping/order-distance.ts` (pure), `trackingFor` in `orders.ts`; the parcel's last
  place is `courier_shipments.parcel_*` (webhook and hourly poll).
- **Admin › Delivery › Couriers**: the wallet balance (read-only, refreshed at most once a minute),
  shipping collected vs spent (ledger), booked shipments with collected vs cost and any absorbed
  difference, and provider failures (rates, bookings, tracking, wallet, unknown shipments). A low
  wallet raises one Admin notification a day.
- **Admin › Delivery › Courier wallet top-ups** (Owner and Finance roles): the on/off switch, the
  wallet's funding account, today's use against the daily cap and the recent top-ups (below).
- **Admin › Finance** shows "Courier shipping collected / spent" per currency (and "Courier
  handling" / "Courier top-up fees" once there are any), and the Bachs reconciliation counts
  collected courier shipping as money held at Bachs.

## Sign-up and approval

`src/components/studio/onboarding/steps/payments.tsx`, `reviewOnboarding` in
`src/server/catalog/onboarding.ts`, `savePickupFromApplication` in `courier-settings.ts`,
`application-pickup.ts` (pure). A new brand needs no delivery setup, at sign-up or after.

- **Sign-up** collects, in Business info: the country, the **city** (required), the **phone**
  (required), the contact email and an optional **"Studio or warehouse address"** (one street line,
  "used for returns and pickups"); the account step holds the applicant's name. There is no state
  field and no delivery choice (above).
- **When Yard approves the application**, in the same transaction: the starter shipping settings
  (`createStarterShipping`): origin and handling time from the application, the zones that reach a
  country Yard delivers to **on** (the first zone listing it, else International: Domestic for a
  Nigerian brand, Regional for one in Accra, International for one in London), the others created
  **off**, Standard and Express at Yard's flat rates. For a brand shipping from Nigeria those flat
  rates are only the fallback for when couriers are off (or a store app build that can't buy a
  courier price): it is priced by courier.
- **Then, after the approval is committed, in the background** (the approval never waits for
  Shipbubble and never fails on it; neither step throws, failures are logged):
  1. **The application's business address becomes the pickup address**, as the brand's own
     (`source` `brand`, `updated_by` the applicant; audited `shipping.courier_pickup_from_application`
     as "{Brand} (application)", `meta.via` `signup`, `onboardingId`, `approvedBy`). It goes through
     the one save path (`savePickupFor`): the street line as typed, the city, the state read from
     the city (else the street line) with the same rules as Yard's own courier price ("Yaba" or
     "Ikeja, Lagos" → Lagos; never guessed), the phone, the contact email and the applicant's name
     (either left out when the pickup form would refuse it: the owner's fill the gap), Yard's
     default parcel (0.5 kg, 30 × 25 × 10 cm). Shipbubble checks the usual one-line address
     (`courierAddressLine`: street, city, state, country).
     - Verified: the brand is **ready** at once: live courier prices from its own address, and
       Book pickup works.
     - Refused, or Shipbubble didn't answer: **nothing is saved yet** (`onlyVerified`), so Yard's
       city point can still apply (step 2): a rider can be booked from the point at once.
     - Skipped when the brand already has a pickup address (never overwritten), ships from outside
       the courier area, or left the street line empty (a city alone would send the rider to the
       middle of town); `invalid` (a phone the pickup form refuses) is logged and skipped.
  2. **Yard's city pickup point**, when the brand still has no pickup address (no street line in
     its application, or an address Shipbubble didn't verify): `autoApplyCityPoint`
     ([City pickup points](#city-pickup-points)).
  3. **No point in its city**, and the application's address wasn't verified: the address is saved
     **unverified** after all. Nothing blocks; shoppers are priced from a stand-in sender meanwhile,
     and Studio's banner asks the brand to check the address (booking needs it verified).
- **A new address never downgrades a verified one** (`savePickupFor`, for Studio, Admin, the
  location link and this): when the brand already has an address verified with the connected
  service (its own, or Yard's city point) and a new one is refused or can't be checked, the verified
  address and its Shipbubble code stay, so riders still collect there. Only the parcel defaults are
  saved. The notice says so: "The new address isn't confirmed yet, so couriers still collect from
  your verified address (…). {why}" (or "…from Yard's Lagos pickup point."), where {why} is the
  courier's refusal or "Shipbubble couldn't be reached to confirm it. Save again in a few minutes."
  Studio shows it as "New address not confirmed yet" and keeps what was typed in the form; the
  audit row carries `meta.kept`. With no verified address yet, a refused or unchecked address is
  saved unverified with a notice, as before.
- Cost: one Shipbubble address validation per approved brand with a street line (no per-call fee
  documented) and, when no coordinates were given, one geocoder lookup (OpenStreetMap, free,
  cached). It scales with approvals, not with traffic.

## When there's no live courier price

`courier-fallback.ts` (pure), `courierOptionsFor` in `courier-quote.ts`, `courierDelivery` in
`courier-core.ts`. When the shopper's address is in but Shipbubble can't be asked (it errors, is
unavailable or times out, or the request's courier budget ran out), checkout offers **one Standard
courier option at Yard's own price**, plus the brand's store pickup if it has one:

| Brand's pickup and shopper | Price (total, handling included) | Transit |
| - | - | - |
| Same state | `YARD_COURIER_FALLBACK_SAME_STATE`, default ₦3,500, plus `YARD_COURIER_FALLBACK_PER_KG_SAME_STATE` (₦500) a kg over `YARD_COURIER_FALLBACK_INCLUDED_GRAMS` (2 kg) | 1–3 business days |
| Other states, or either state unknown | `YARD_COURIER_FALLBACK_OTHER_STATE`, default ₦9,000, plus `YARD_COURIER_FALLBACK_PER_KG_OTHER_STATE` (₦1,500) a kg over 2 kg | 2–5 business days |

The parcel's weight is the one booking would send (the brand's per-item weights, else its parcel
default); each started kg over the included weight adds the per-kg price (a 4.2 kg parcel to
another state: ₦9,000 + 3 × ₦1,500 = ₦13,500).

**No price at all** (never Yard's): Shipbubble **refused** the shopper's address (a 4xx answer other
than a timeout or rate limit; for a brand priced by state, the address is validated first), or it
answered with rates of which `pickCourierTiers` keeps none (no door-to-door courier: all drop-off,
or excluded). No rider could be booked for either, so charging Yard's price would strand the order.
The group's `reason` is `COURIER_UNPRICED` ("We couldn't get a courier price for this address
right now. Check the address or try again in a moment.") and only its store pickup, if any, is
offered.

- **States** are compared by name: case, a "State" suffix and punctuation don't matter, and FCT,
  Abuja and Federal Capital Territory are one. A missing state is read from the city text: each
  comma-separated part, a gazetteer city, area or alias via `stateForCity`, Yard's list of common
  Lagos, Abuja and other towns and areas in `courier-fallback.ts` ("Ajah", "Gwarinpa", "Sangotedo",
  "Nsukka"), and finally any state or place named inside the words ("12 Herbert Macaulay Way,
  Yaba Lagos"; only when they name exactly one state). Names shared by places in several states
  ("Karu", "Dutse", "Egbeda") are left out. What Yard still can't place ("Springfield" with no
  state) counts as another state: the safer, higher price.
- Measured on prod from a verified Yaba pickup, Shipbubble's cheapest door-to-door
  Standard was about ₦2,515 Lagos→Lagos and ₦7,266 Lagos→Abuja before the ₦100 handling charge, so
  the defaults sit above typical live prices. Never free, no "free over".
- The option's key is `c:auto:fallback`; the DTO carries `courierFallback: true` and no `courier`
  (no courier is named yet), and the group carries `courierNote`: "Yard's courier price for this
  address. We'll book the courier when your order ships." (website: under the option; current apps
  ignore the new fields and show a plain Standard option). It is the price charged, not an
  estimate. `reason` stays empty: nothing blocks the brand.
- The order keeps a courier choice marked as the fallback (`quoteId` "fallback", courier "auto",
  service `fallback`, tier `standard`; the courier money is the price minus the handling charge). Its
  label reads "Standard courier". **Book pickup** always re-quotes it (there's no courier quote
  behind it) from the brand's own verified pickup address and books checkout's Standard
  (`pickCourierTiers`: the cheapest door-to-door rate, never a courier on `YARD_COURIER_EXCLUDE`);
  a dearer courier is absorbed by Yard as for any re-quote (`YARD_COURIER_ABSORB_CAP` alerts Admin
  above the cap), a cheaper one leaves the difference with Yard (no refund). Example: ₦3,500 paid
  (₦3,400 courier money + ₦100 handling) and GIG at ₦3,117.50 on the re-quote: ₦282.50 stays with
  Yard (`price_diff_minor` −28,250).
- **Place order** (`startCheckout` re-quotes every brand; `checkoutOption`): a shopper who chose
  Yard's price keeps it when Shipbubble answers again by then only if no live rate is cheaper than
  it (Yard's price at or above the cheapest live rate: Yard pays the courier from it). When a live
  rate now costs more, the pick answers "A delivery option changed. Choose again." so the shopper
  sees the live prices (a client can't keep paying Yard's lower price on a route Shipbubble prices
  higher). A shopper who chose a live rate gets Yard's price in its place when the re-quote now has no live rate; the
  total check (`expectedTotalMinor`) then answers 409 "Prices or delivery changed" only if the price
  actually changed (without `expectedTotalMinor`, such a swap answers "A delivery option changed.
  Choose again."). A live rate that's gone while other live rates are offered still answers "A
  delivery option changed. Choose again.", as before.
- **A checkout charging a currency other than NGN** (with an address): no courier option and no
  flat rates; the group's `reason` is "This brand's courier delivery is charged in naira. Pay in
  NGN (₦) to order it." (`COURIER_NGN_ONLY`), with its store pickup if it has one. The courier
  money must be naira for the ledger and the courier wallet.
- **Store app builds that send `X-Yard-Client: 1`** can't buy a courier price
  (`legacyCourierRefusal`). A brand priced from a stand-in (no verified address of its own) keeps
  its own rates for them on the cart, quote, product page and Place order, as it did before
  couriers reached it; a brand with its own verified address (or Yard's point) is still refused for
  them, as before.

## Brands without a verified pickup address

`courier-stand-in.ts` (pure), `quoteSenderFor` and `courierOptionsFor` in `courier-quote.ts`,
`shopperPricing` in `src/lib/courier-readiness.ts`. A brand shipping from Nigeria never waits for its
own pickup address before its shoppers get courier prices. While it has no verified address of its
own (readiness `no_profile`, `no_pickup` or `unverified`; `shopperPricing` "stand_in"), checkout
prices it from a **stand-in sender**, with nothing for the brand to do first:

1. **Yard's verified city pickup point in the brand's state** (a verified point: Shipbubble address
   code and verified date, for the connected provider). Checkout quotes Shipbubble **live** from
   that point as the sender, exactly as for a ready brand (Standard and Express, Yard's own price
   when Shipbubble has no usable rate). The point's address code is passed to the quote as a sender
   override: nothing is written to the brand's `courier_settings`, and its readiness doesn't change.
   Several points in the state: the one for the brand's own city (by `cityKey`), else the first by
   city name. Points are read once a minute (memo dropped when a point is saved or removed).
2. **No verified point in the state** (or Yard can't tell the brand's state): **Yard's own courier
   price** ([above](#when-theres-no-live-courier-price)) with the brand's state as the sender's
   state, and no Shipbubble call.

- **The brand's state** comes from the first of its places that names one: its saved pickup
  address (even unverified), its shipping profile's origin city, its brand profile's city, its city
  slug; each read with the same state rules as Yard's own price (comma parts, state names, the
  gazetteer, common Lagos and Abuja areas).
- **Marked on the order**: each option's courier choice carries `standIn` (`{ kind: "city_point",
  cityPointId, state }` or `{ kind: "state", state }`), which `startCheckout` keeps on the order
  (`order_refs.quoted.courier`). **Book pickup** never reuses a stand-in quote's Shipbubble token
  (its sender is Yard's point, so it would send the rider there): it re-quotes from the brand's own
  verified address, and until the brand has one it refuses with what to fix
  ([Booking a pickup safely](#booking-a-pickup-safely)).
- **No shipping settings** (`no_profile`): the first price check (product page, bag or checkout)
  gives a listed brand from the courier area the starter setup an approved application gets
  (`createStarterShipping`, origin from its brand profile's country and city), instead of answering
  "Delivery estimates aren't set up for this brand yet." Couriers off, or a brand from outside the
  area: no setup is made and the 503 stays.
- **Stays on its own rates**: couriers off (`couriers_off`), a brand whose shipping origin (or saved
  pickup country) is outside the courier area, and a store app build that sends `X-Yard-Client: 1`
  (it can't buy a courier price). A checkout charging another currency is asked to pay in naira
  ([above](#when-theres-no-live-courier-price)).
- **A bag of several brands** (`POST /api/shipping/quote`, `quoteGroups` in `quote.ts`) prices every
  brand at once, within `COURIER_QUOTE_BUDGET_MS` (8 s) overall for the courier: a brand whose live
  rates haven't come back by then gets Yard's own price (the late answer is still held, so the
  next check shows it). One brand that can't be priced at all (not selling: "This brand isn't
  selling right now."; no delivery set up: "This brand hasn't set up delivery yet."; an error: "We
  couldn't work out delivery for this brand right now. Try again in a moment.") comes back
  unavailable with that reason while the rest of the bag is priced; only a request where every
  brand failed unexpectedly fails. A brand that failed with an error and ships by courier (couriers
  on, its origin in the courier area) also carries `courierAtCheckout: true`, so the bag reads it as
  a courier brand to retry, never as "doesn't ship to Nigeria". The shopper's address is validated once for the whole bag
  (in-flight validations are shared). Place order (`startCheckout`) already quotes brands at once
  and has no budget: it reuses the held quotes.
- Cost: no new Shipbubble calls per brand beyond today's (one rates call per brand, address and
  parcel per hold period); a brand priced from a point shares the point's address code, and a brand
  priced by state makes none. Reading the points is one database read a minute per server.

## Booking a pickup safely

`courier-book-core.ts` (pure), `bookPickup` and `rateToBook` in `courier-book.ts`,
`courier-book-remind.ts`. Booking a courier never sends a rider somewhere the brand isn't, never
strands an order, and never changes who pays.

- **Where the rider goes**: only the brand's own verified pickup address (set in Studio, by Yard or
  from the location link; verified by the connected courier service), or Yard's city pickup point
  the brand confirmed ([City pickup points](#city-pickup-points)). Never a stand-in sender: that
  only priced the order.
- **No verified pickup address**: Book pickup answers 422 with `fields.pickupAddress` `missing`
  ("Add your pickup address before booking: the rider collects the parcel from it. Open Studio ›
  Shipping › Courier pickup, save your address, then book the pickup here.") or `unverified`
  ("Shipbubble hasn't verified your pickup address yet, so no rider can be sent to it. …"), before
  anything is claimed, quoted or paid, and again right before the courier is quoted (a pickup that
  books itself after a wallet top-up). The Courier panel shows the same words with an **Add pickup
  address** button (`refusalAction` on `GET /api/studio/orders/{id}/courier`, to
  `/studio/shipping#courier-pickup`).
- **When booking re-quotes** instead of reusing the stored quote's Shipbubble token
  (`requoteReason`; the audit's `meta.requoteReason`, `courier_shipments.requoted`):

  | Reason | When |
  | - | - |
  | `fallback` | The order was priced at Yard's own courier price: there's no courier quote. |
  | `stand_in` | Priced from a stand-in sender: its token would send the rider to Yard's point. |
  | `city_point` | The brand ships from Yard's city point: always priced afresh from the point. |
  | `settings_changed` | The brand's pickup settings were saved after the stored quote. |
  | `token` | No usable stored token (gone, another provider, past its pickup date or 7 days). |
  | `courier_gone` | The stored quote doesn't list the shopper's courier and service. |
  | `refused` | Shipbubble refused the stored token at booking (re-quoted once). |

- **What a re-quote books** (`rateForBooking`): the shopper's own courier and service when it's
  still offered; otherwise checkout's pick (`pickCourierTiers` with `YARD_COURIER_EXCLUDE`: door to
  door, a positive price), Standard (the cheapest), or the fastest for an Express order when there
  is one. Only rates in the order's currency count; none: "No door-to-door courier can collect
  this parcel right now", and the shipment is marked failed so the brand can try again.
- **Money**: who pays doesn't change. The shopper paid the delivery price at checkout; nothing is
  charged or refunded at booking. A dearer re-quote is absorbed by Yard (Admin alert above
  `YARD_COURIER_ABSORB_CAP`); a cheaper one leaves the difference with Yard
  (`price_diff_minor` < 0). The ledger posts the booked cost once per booking (Dr shipping_spent,
  Cr courier_wallet), balanced.
- **Booking again**: a pickup the courier cancelled before collecting it, or one that failed, can
  be booked again from the order (`bookRefusal` with the shipment). It reuses the same
  `courier_shipments` row (`attempts` + 1, the parcel's last place, provider order id, tracking,
  label and courier status cleared when it is claimed, so a repeat of the old booking's webhook
  matches nothing), books a new Shipbubble order and records a new `shipped` event with the new
  tracking; the order stays **shipped** throughout (its status rules are unchanged) and the shopper
  gets no second "shipped" email. Not once the brand recorded a shipment itself (a `merchant`
  shipped, in transit, out for delivery or delivered event). **Each booking is posted**: the new
  pickup's cost as its own courier_booked transaction (key `courier:{shipmentId}:{attempt}`, memo
  "Courier pickup booked again (attempt N)"), so the ledger holds every pickup Yard paid for. The
  audit row carries `meta.rebook`, `meta.attempt` and `meta.previousCostMinor` (the cancelled
  booking's cost), and a re-quote above `YARD_COURIER_ABSORB_CAP` alerts Admin again for the new
  attempt. Whether Shipbubble credits the wallet back for a cancelled pickup isn't documented, so
  nothing is reversed: the wallet balance Admin reads from Shipbubble is the real figure.
- **Cancelled after collecting the parcel**: a courier `cancelled` update on a shipment already
  in transit marks it **needs_review**, not cancelled: the parcel is with the courier, so a second
  rider is never booked (booking answers 409). The brand is told Yard is checking with the courier,
  and Admin gets "courier cancelled after collecting the parcel".
- **Delivered by the brand itself**: when a courier-priced order completes (`completeDue`) and the
  brand recorded the shipment itself with no Yard pickup ever booked or under way
  (`courierShippedByHand`: no courier shipment, or one that failed or was cancelled before it was
  booked), the courier money Yard holds for it (less Yard's handling and anything refunded) goes to
  the brand's available balance with no commission (`postOrderCompleted`, a second
  `order_completed` posting keyed `complete:{orderId}:courier_by_hand`: Dr shipping_collected, Cr
  brand_available). Never when Yard paid a courier for the order (any courier_booked posting).
- **Telling the brand to book**:
  - When a courier order is paid, its "New order" Studio push ends "Book the courier pickup when
    it's packed." and opens the order, and `brand_courier_book` ("paid") goes to the members who
    fulfil orders (Owner, Admin, Fulfilment; never Yard setup), once per order each (dedupe key
    `brand_courier_book:paid:{orderId}:{email}`). In a savepoint: an email problem never undoes the
    payment. The email says what to fix first when the brand has no verified address of its own.
  - The hourly late check reminds the brand once per order when a paid courier order still isn't
    shipped and has no live courier pickup (none, or one that failed) on or after its ship-by date
    (the order's first estimate), between 08:00 and 21:00 in the brand's time zone: a Studio
    notification "Order {ref}: book the courier pickup" (`delivery.courier_book_due`, key
    `courier-book-due:{orderId}`, the marker that it was sent), a Studio push, and
    `brand_courier_book` ("due"). The query itself leaves out orders already reminded (that
    notification exists) and orders whose ship-by day hasn't come anywhere yet, newest first, at most
    500 a run, so old unbooked orders can't hold back new ones.
- Cost: no new Shipbubble calls beyond today's (a re-quote is the one rates call a stale token
  already needed); one email per fulfilling member per courier order, and at most one reminder per
  order.

## Courier readiness

A brand is **courier-ready** when couriers collect from its own verified pickup address (or Yard's
city point it was put on): its shoppers get live courier prices from there. A brand shipping from
Nigeria that isn't ready yet (`no_profile`, `no_pickup`, `unverified`) still gets courier prices,
from a stand-in sender ([Brands without a verified pickup address](#brands-without-a-verified-pickup-address));
only couriers off and a brand shipping from outside the courier area get the brand's own fixed
Standard/Express prices (`shopperPricing`). One rule decides it, shared by checkout
(`quoteSenderFor`, `courierBlocker`), Studio's banner and Admin (`src/lib/courier-readiness.ts`
`courierReadiness`), checked in this order:

| State | Admin label | When |
| - | - | - |
| `couriers_off` | Couriers off | No courier service connected (`YARD_SHIPPING_PROVIDER=off`). |
| `no_profile` | No shipping settings | The brand has no shipping profile. |
| `no_pickup` | No pickup address | No `courier_settings` row. |
| `unverified` | Address not verified | No provider address code, no verified date, or verified with another provider (it was saved while the provider was down, or before a provider switch). |
| `outside_area` | Ships from outside provider area | The brand's origin country or the pickup country isn't one the provider collects in (`originCountries`, NG). |
| `city_default` | Using {City} pickup point | Everything above passes, but the address is Yard's pickup point for the brand's city (`courier_settings.source = 'city_default'`, see [City pickup points](#city-pickup-points)). Checkout quotes it exactly like `ready`. |
| `ready` | Ready | Everything above passes, with the brand's own address (`source` `brand`, `yard` or `link`). |

- **Admin › Delivery › Courier readiness** (`shipping.view`): every public brand (listed, the
  storefront rule `brandListedSql`), with status, city, pickup city, last verified date and the last
  reminder. "12 of 18 brands use live courier prices (3 from a city pickup point)" at the top;
  **Not ready** (default; city-point brands aren't in it, their shoppers get live prices) / **City
  point** / **All**.
  One database read when an admin opens the page; no provider calls.
  - **Set pickup address**, for any brand (no brand approval needed): `brands.founding`
    (the Owner role). Opens the brand's tray with Studio's own pickup form, "Use my current location"
    included (`POST /api/geo/reverse?as=admin`), and saves through Studio's save (`savePickupFor` in
    `courier-settings.ts`): the same Shipbubble validation, coordinates and saved-unverified fallback;
    over a verified address, a refused or unchecked one keeps the verified one (and the owner isn't notified).
    Audited as `shipping.courier_pickup_set_by_yard` (Studio's own save stays `shipping.courier_pickup_saved`).
    A brand with no shipping settings (`no_profile`) gets the starter setup first (`createStarterShipping`,
    origin from this address), so checkout quotes couriers at once. A brand with an owner gets a Studio
    notification (`delivery.courier_pickup_set_by_yard`) and can change it in Studio › Shipping.
  - **Remind owner**, for a brand with an owner (claimed founding brands and ordinary brands):
    `brands.email` (Owner, Trust & safety, Support). The reminder is an in-app Studio notification
    (`delivery.courier_pickup_needed`, to `/studio/shipping#courier-pickup`) and an email
    (`brand_courier_pickup`) to the brand's active owners and admins. **One per brand in any 24 hours**,
    whoever sends it (the brand row is locked while the audit log is checked; a second answers 429).
    Audited as `shipping.courier_pickup_reminded`, which Admin › Brands lists in the brand's email history.
    It is an operational message, so it doesn't follow the brand's reminder-email switch.
  - **Send location link** (replaces "Remind owner" while the brand is `no_pickup` or `unverified`):
    see [Location link](#location-link) below. "Remind owner" stays for a brand with an owner but no
    shipping settings (`no_profile`), which a pickup address alone can't fix.
  - **Use {City} pickup point** (tray and row action, `brands.founding`): for a `no_pickup` brand
    whose city has a verified [city pickup point](#city-pickup-points).
  - A brand on a city point keeps **Send location link** / **Copy link** (its exact spot is still
    wanted); the tray says "Ships from Yard's Lagos pickup point (address)".
  - Nothing to do for Ready, Couriers off and outside-area brands (no address fixes those).
- **Studio banner** (Overview and the top of Shipping, members with `shipping.manage`): "Shoppers
  already get courier prices. Add your pickup address so a rider knows where to collect." (for
  `unverified`: "…Your pickup address isn't verified with Shipbubble yet: save it again so a rider
  knows where to collect.") and "Prices are worked out from your area for now. A rider is booked
  from your own address, so add it before your first order ships.", with **Add pickup address**
  (`/studio/shipping#courier-pickup`), while couriers are on and the brand is `no_pickup`,
  `unverified` or `no_profile` and ships from the courier area. Dismissible for the browser session
  (sessionStorage); gone once ready. It reads `GET /api/studio/shipping/courier` (`readiness`,
  `blocker` and `pricing` on the DTO), the request Shipping's pickup form already makes; the same
  sentence shows above Shipping's pickup form. The Admin reminder (`delivery.courier_pickup_needed`,
  `brand_courier_pickup`) says the same: shoppers already get courier prices, the address is for
  the rider.
- On a city point the banner is softer: "Your deliveries start from Yard's {City} pickup point. Set
  your exact pickup spot so riders collect from you." with **Set my pickup spot**, and Studio's
  pickup form starts from empty fields (the saved details are Yard's office) under a note naming the
  point. Saving the form replaces the point for good.
- APIs: `GET /api/admin/delivery/couriers/readiness` (`shipping.view`), `GET`/`PUT
  /api/admin/delivery/couriers/readiness/{brandId}` (`brands.founding`; 403 for a brand with an owner),
  `POST /api/admin/delivery/couriers/readiness/{brandId}/remind` `{}` (`brands.email`; 403 for an
  unclaimed founding brand or one already ready; 429 within 24 hours), and the location-link routes below.
- Cost: the list and the reminder are database reads and writes only. A save calls Shipbubble's
  address validation once, as a Studio save does (no per-call fee documented).

### Location link

The owner taps one button in Admin and the brand sets its pickup address from its phone, at the
shop, without signing in to Studio (`src/server/shipping/pickup-link.ts`).

- **Send location link** (tray action and row action) emails a one-time link to `/pickup/{token}`
  (`brand_pickup_link`, "A shopper wants to order from {Brand} — share your pickup spot") to the
  brand's active owners and admins, or, for a founding brand nobody has claimed, to the address on
  its pending claim link (and the pickup contact email, if one was saved). A brand with an owner also
  gets the Studio notification `delivery.courier_pickup_needed`. **One email per brand in any 24
  hours, shared with Remind owner** (either audit action counts; a second answers 429). No address on
  file: 409, copy the link instead. Audited `shipping.courier_pickup_link_sent` (`meta.emailed`,
  `linkId`, `expiresAt`), listed in Admin › Brands email history. Operational: sent whatever the
  brand's reminder-email switch says.
- **Copy link** makes a new link and returns it once, to send on WhatsApp or by text (Yard stores
  only its hash, so an old link can't be shown again). While a link is live the tray asks first
  (inline: "Make a new link? The link emailed 2 Dec stops working."). No daily window; audited
  `shipping.courier_pickup_link_copied`.
- **Send to all not-ready brands with an email** (above the table): an inline confirm says how many
  brands and people get one and who's left out (emailed in the last 24 hours, no email on file, or a
  founding brand only an Owner can send to); the server applies the same rules per brand.
- The tray shows "Link sent 2 Dec, 14:05 UTC to 2 people · expires 9 Dec" (or copied / used / expired
  or replaced). The **Emailed** column and "Last emailed" show the latest reminder or link email.
- Who: `brands.email` (Owner, Trust & safety, Support); for a founding brand nobody has claimed
  `brands.founding` (Owner), because the link sets an address that is Yard's to set. Copying needs
  the same permission as sending. Offered only for `no_pickup` and `unverified`, and never for a brand
  whose shipping profile ships from outside the courier area (it reads `no_pickup` first, but no
  address fixes it; the row's `shipsFromArea` is false and the server answers 403).

The token: an `auth_tokens` row of purpose `pickup_location` (migration 0042), 32 random bytes
base64url in the URL, only its sha256 stored; `brand_id` binds it to one brand (cascade on delete),
`user_id` records the admin who made it; 7 days; single use (compare-and-set on `used_at`). A new
link, sent or copied, expires the brand's earlier live one (its `expires_at` is set to now, so the
page says "expired or replaced", not "used"). Rows go a day after use or expiry (`purgeTokens`).
The email outbox drops the link from the row once it's sent (`SECRET_TEMPLATES`).

The page, `/pickup/{token}` (no sign-in, no marketplace chrome: the logo and the form; `noindex`,
`Referrer-Policy: no-referrer` from next.config.ts and the page metadata, nothing loaded from
another site):

1. The brand's name and a big **Use my current location** button (the `UseMyLocation` component;
   location is asked for on the tap only). It looks the address up through
   `POST /api/pickup/reverse { token, lat, lng }`: the link authorises it, the same geocoder and cache
   as `/api/geo/reverse`, 10 a minute per IP and per link, 100 a day per link.
2. Street address, city, state (filled from the location, never over what was typed), the contact
   the rider asks for, phone and email, prefilled from the brand's saved pickup settings, else from
   the person the link was emailed to. The phone is always the brand's to type (Yard has none on file).
3. **Save pickup address** → `POST /api/pickup/save { token, contactName, phone, email, address, city,
   state?, country, lat?, lng? }` (same-origin only; 10 a minute per IP, 5 a minute and 30 a day per
   link). It runs `savePickupFor`, Studio's save: Shipbubble validation, the coordinates, the
   saved-unverified fallback; the parcel stays as saved (or Yard's default 0.5 kg, 30×25×10 cm).
   Audited `shipping.courier_pickup_set_by_link` (actor: system, "{Brand} (location link)", `meta.linkId`,
   `meta.linkBy`).
   - Verified (or no courier service connected): the link is used up, the brand's members get
     "Pickup address added" in Studio and admins with `shipping.view` get "{Brand} added its pickup
     address — live courier prices are on". The page says "Done — shoppers now get live courier
     prices for {Brand}."
   - Shipbubble refused the address: saved unverified with a note naming what it wanted; the link
     keeps working. Over an address already verified (or Yard's city point), that one is kept and the
     note says the new one isn't confirmed yet ([Sign-up and approval](#sign-up-and-approval)).
   - Shipbubble didn't answer: saved unverified (or, over a verified address, the verified one is
     kept), "try again in a few minutes with this same link"; the link keeps working.
   - Used, expired, replaced or unknown link (410 / 404 with `fields.link`): a plain message and
     **Ask Yard for a new link** (mailto support).
4. The page reads only the link's own brand: its name and its saved pickup settings. The save body
   has no brand field (strict schema); the brand comes from the token alone.

Cost: emails through the existing provider (one per recipient), database reads and writes, one
Shipbubble address validation per save and one geocoder lookup per tap (cached), as in Studio.

## City pickup points

Brands shouldn't have to set a location before their shoppers see live delivery prices. Yard keeps
**one pickup point per city** (a postal or courier office an admin types in; none is built in), and a
brand with **no pickup address** in that city ships from it until it shares its own spot
(`src/lib/city-points.ts` rules, `src/server/shipping/city-points.ts`). A verified point also prices
every brand in its state that has no verified address of its own, without being applied to it
([Brands without a verified pickup address](#brands-without-a-verified-pickup-address)): removing
the last verified point in a state moves those brands to Yard's own courier price.

- **Admin › Delivery › City pickup points** (read: `shipping.view`; add, edit, remove, apply:
  `brands.founding`, the Owner role). Least privilege: applying writes another brand's courier
  pickup address and emails it a link, which is Yard setting up a brand's delivery (as for unclaimed
  founding brands); no narrower existing permission covers writing a brand's address
  (`shipping.resolve` is for delivery issues, `brands.email` only sends mail). The table lists each
  city, its address, verified or not, and how many brands ship from it. **Add city** opens the tray
  form (no dialogs): city (any city in the courier area; one point per city by its matching key, so
  "Ikeja" counts as Lagos), street address, state, the contact the rider asks for, phone, email, and
  optional latitude/longitude. Saved through the same Shipbubble address validation as a brand's
  address (`validatePickupAddress` in `courier-settings.ts`; Shipbubble's adapter retries once
  without the coordinates when it refuses them): a refusal is a field error on the address; the
  service down saves it unverified, and **no brand is put on an unverified point**. Editing a point
  moves every brand on it once the new address verifies (they keep the last verified one until
  then). Removing a point is refused while any brand ships from it. Audited
  `shipping.city_point_saved` / `shipping.city_point_deleted`.
- **Which brands** (`cityDefaultDecision`): listed, not suspended or closed, not a sample brand, with
  shipping settings in the courier area and **no `courier_settings` row at all**. A brand-set
  (`brand`), Yard-set (`yard`) or link-set (`link`) address is never overwritten: the rule skips it
  and the copy is an `insert … on conflict do nothing`, so even a race can't replace it. The city is
  the shipping profile's origin city, else the brand profile's city / city slug, read through the
  gazetteer (`cityKey`: "Lagos", "Eko", "Ikeja", "Lekki Phase 1" → lagos; "FCT", "Wuse 2" → abuja;
  anything else as its own slug). No point for the city: skipped, never guessed.
- **Applying** copies the point into the brand's `courier_settings` (address, contact, Shipbubble
  address code, verified date, coordinates; Studio's parcel defaults), `source = 'city_default'`,
  `city_point_id`. Readiness becomes `city_default`: live courier prices at checkout at once.
  - **Use city pickup points for brands without an address** (above the table): shows "4 brands with
    no pickup address can use one now (Lagos: 3 brands · Abuja: 1 brand)" first, then an inline
    confirm; `POST /api/admin/delivery/couriers/city-points/apply {}` answers per city and why the
    rest were left (`no_point`, `point_unverified`, `outside_area`, `no_profile`).
  - **Use {City} pickup point** on one brand in the readiness tray:
    `POST /api/admin/delivery/couriers/readiness/{brandId}/city-point {}` (409 when it has an address).
  - **Automatically** (`autoApplyCityPoint`, never fails the action that triggered it): when an
    application is approved (after commit, after the application's business address was saved as
    the brand's pickup address, so only for a brand whose application had no street line), when
    Yard creates a founding brand, and when a founding brand is claimed (a brand already on a point
    since Yard ran it: the new owner gets the email).
- **The email** (`brand_pickup_city_default`, "Shoppers can now order from {Brand} with live delivery
  prices", docs/BRAND-EMAILS.md) goes to the location link's recipients (active owners and admins; an
  unclaimed founding brand's claim-link address; never the point's own contact, which is Yard's)
  with a **fresh location link** (the brand's earlier link stops working), plus the Studio
  notification `delivery.courier_city_default`. **Cooldown decision:** this first notice is sent
  even inside the one-email-a-day window shared with Remind owner and Send location link, because
  it tells the brand where riders now collect and can't wait a day; it is audited
  `shipping.courier_pickup_city_default`, which counts toward that window, so no reminder or link
  email follows within 24 hours. Nobody to email: the brand still sees the Studio notice and the
  admin can Copy link.
- **The brand's exact spot replaces it**: saving from the link, Studio › Shipping, or (unclaimed
  founding) Admin's form sets `source` to `link`, `brand` or `yard` and clears `city_point_id` for
  good (audited with `meta.replacedCityPoint`), once Shipbubble verifies it: an address it refuses or
  can't check leaves the point in place, with a notice. The link page and Studio's form start from empty
  fields, never Yard's office details, and say where riders collect now.
- **Booking safety**: `GET /api/studio/orders/{id}/courier` returns `pickupFrom { city, address,
  version }` while the brand ships from a city point. The Courier panel shows "The courier collects
  this parcel from Yard's Lagos pickup point, not from you", the address and "Take the parcel there
  before the rider arrives", with **Book pickup from the Lagos point** and **Use my exact location
  instead** (Studio › Shipping's pickup form). The header's Book pickup scrolls to that panel instead
  of booking. The server refuses a booking from a city point without `{ cityPoint: version }`
  matching the current settings (409 `fields.pickupPoint`; checked before the booking is claimed), so
  a rider is never booked to an address the brand didn't see, including after the point moved.
- Data: migration `0043_city_pickup_points` adds `courier_city_points` (unique per country and city
  slug) and `courier_settings.source` (`brand` default for existing rows; `brand | yard | link |
  city_default`) and `city_point_id` (FK, no cascade; a check keeps the two consistent).
- Cost: database reads and writes, one Shipbubble address validation per point save (no per-call
  fee documented) and one email per recipient through the existing provider. Nothing runs on a
  schedule.

## Courier wallet top-ups

Yard is cash-constrained, so the Shipbubble wallet can be funded **per order, just in time**, from
Yard's Bachs balance (which holds the shoppers' delivery money). **Off by default.**

Set up (Admin › Delivery › Courier wallet top-ups, Owner or Finance, authenticator code asked):

1. In the Shipbubble dashboard, find the wallet's **bank account for funding by transfer**.
2. **Add funding account**: pick the bank (Bachs' list, `GET /v1/reference/banks?country=NG`),
   enter the 10-digit account number, **Check account**: Bachs creates the payout destination
   (`POST /v1/payouts/destinations`) and shows the account name it resolved. **Save this account**
   only if it's the Shipbubble funding account. Yard keeps Bachs' `pd_…` id, the bank, the last 4
   digits and the account name, never the full number. Bachs pays out only to destinations it marks
   usable (docs/BACHS.md: payouts go to the account holder's own accounts); if Bachs says the
   account can't receive payouts, it can't be saved.
3. **Turn on top-ups.** It needs `YARD_PAYMENTS=bachs` with `BACHS_SECRET_KEY` (and its
   `payouts:write`, `payouts:read` and `balance:read` scopes) and a courier wallet Yard can read.

What happens on **Book pickup** with top-ups on:

| Case | What happens |
| - | - |
| The wallet covers the order's courier money (+ `YARD_COURIER_ABSORB_CAP`) | Booked at once, as before. No money moves. |
| It doesn't | ONE Bachs payout (`POST /v1/payouts`) of exactly the courier money collected on that order to the funding account; reference and `Idempotency-Key` `yard-courier-{shipment}-{attempt}`, narration "Yard courier". The shipment waits in **funding**; Studio says "Arranging courier payment — pickup books automatically in a few minutes". |
| Payout completed (`payout.paid` webhook, checked with `GET /v1/payouts/{id}`, or the 3-minute job) | Ledger posted. Once the wallet shows the money (Shipbubble credits transfers with a delay; Yard keeps checking for up to **2 hours**), the pickup books itself with the stored rate (re-quote rules as above); the brand is notified. |
| Payout failed (`payout.failed` or Bachs' status) | The shipment goes back to the brand ("Yard couldn't complete the courier payment…"; Book pickup again), Owner and Finance admins are notified. A new attempt (new reference `…-2`) only after a definite failure. |
| Wallet not credited within 2 hours | Back to the brand ("The courier payment hasn't reached the courier yet…"), admins notified. The money is in the wallet's way: a later Book pickup doesn't send it again (it books once the wallet shows it). |
| No clear answer from Bachs (timeout, 5xx, 409) | The top-up is **unknown**: after a minute the job looks the payout up by reference (`GET /v1/payouts?reference=…`), adopts it if Bachs has it, and only otherwise sends it again under the **same** reference and key. After 3 sends with no payout found it's **needs review** (back to the brand, admins notified; check the Bachs dashboard). |
| Daily cap reached, Bachs NGN available < amount + ₦50, or the balance unreadable | Nothing is sent; admins are notified. If the wallet still covers the courier money itself, the pickup is booked; otherwise it goes back to the brand ("Yard couldn't arrange the courier payment right now…"). |

Safety: the switch is stored in the database (`courier_topup_settings`, default off); at most
`YARD_COURIER_TOPUP_DAILY_MAX_MINOR` (₦100,000) per Lagos day across top-ups that didn't fail; never
more than the courier money collected on that order across all its attempts; the Bachs NGN
available balance must cover the amount plus the ₦50 fee. Every top-up is a `courier_topups` row
(shipment, order, amount, fee, reference, payout id, status, timestamps). Bachs' webhook endpoint
should also send `payout.paid` and `payout.failed` (docs/BACHS.md); without them the 3-minute job
still follows every payout.

## Ledger

| Event | Entries |
| - | - |
| Payment captured, order with a courier rate S | Dr provider_clearing gross; Cr **shipping_collected** S; Cr platform_commission c; Cr brand_pending / brand_reserve (gross − S − c). Commission is taken on the brand's part only (gross − S). |
| Payment captured, courier price S with handling charge H (shopper paid S + H) | Cr **shipping_collected** S (courier money); Cr **platform_courier_handling** H (Yard revenue). The rest as above. |
| Pickup booked, cost C | Dr **shipping_spent** C; Cr **courier_wallet** C. No brand account and no provider_clearing entry. Idempotent per booking: the first by shipment (`courier:{shipmentId}`), each booking again after the courier cancelled by shipment and attempt (`courier:{shipmentId}:{attempt}`). |
| Wallet top-up paid out, amount A, Bachs fee F (₦50) | Dr **courier_wallet** A; Dr **courier_transfer_fees** F (Yard expense, paid by the handling charge); Cr **provider_clearing** A + F (Yard's Bachs balance). Idempotent per top-up. |
| Refund R | The brand's part first (commission back pro rata); only what is left above the brand's part comes out of **shipping_collected** (then **platform_courier_handling**), so a full refund returns the courier shipping and the handling charge too. |
| Order completed, courier-priced parcel the brand delivered itself (no courier_booked posting) | Besides pending → available: Dr **shipping_collected** S (less any of it refunded); Cr **brand_available** the same, no commission (key `complete:{orderId}:courier_by_hand`). The order's `courier_shipping_minor` drops to H, so a later refund takes S back from the brand. |

`ledger_order_money.courier_shipping_minor` records the delivery paid (S + H) per order and
`courier_handling_minor` the H part of it. A brand's owed balance (pending +
available + reserve + in payout) never includes S, so payouts can't include it. `courier_wallet` is
debit-normal: top-ups Yard sends from Bachs raise it, pickups lower it; top-ups made by hand in
Shipbubble happen outside Yard, so it can go negative. The real balance is the one Admin reads from
Shipbubble. Orders on a brand's own (manual) rates are
unchanged: their shipping is the brand's, as before.

## Configuration reference

| Variable | Default | |
| - | - | - |
| `YARD_SHIPPING_PROVIDER` | `off` | `off`, `shipbubble`, or `topship` (refused: no adapter yet, see below). |
| `SHIPBUBBLE_API_KEY` | | Required for `shipbubble`. `sb_prod_…` or `sb_sandbox_…`; anything else is refused at boot. |
| `SHIPBUBBLE_WEBHOOK_SECRET` | | Optional extra signing key; the API key always counts. At least 16 characters. |
| `SHIPBUBBLE_API_BASE` | `https://api.shipbubble.com/v1` | Only for the local mock. `https://` required in production unless `YARD_ALLOW_HTTP=1`. |
| `YARD_COURIER_ABSORB_CAP` | `100000` (₦1,000) | Kobo. A re-quote dearer than this over what the shopper paid alerts Admin. |
| `YARD_COURIER_WALLET_LOW` | `2000000` (₦20,000) | Kobo. Admin alert line for the wallet. |
| `YARD_COURIER_QUOTE_MINUTES` | `30` | 5–120. How long a shopper's courier price is held. |
| `YARD_GEOCODER` | `nominatim` | "Use my current location" address lookup (`POST /api/geo/reverse`, docs/APP.md): `nominatim` (OpenStreetMap, free, at most 1 request/second for the server, cached per ~50 m cell, User-Agent names Yard and `YARD_SUPPORT_EMAIL`) or `off` (Yard's gazetteer only: city and neighbourhood, no third party asked). |
| `YARD_COURIER_HANDLING_MINOR` | `10000` (₦100) | Kobo, 0–10,000,000. Yard's handling charge added to every live courier price (one delivery price). `0` turns it off. |
| `YARD_COURIER_EXCLUDE` | | Couriers Yard never offers: comma-separated courier ids or names, case-insensitive (`gigl, DHL Express`). Up to 50; letters, digits, spaces and `. _ & ' ( ) -` only (anything else is refused at boot). Applied before Standard/Express are picked. |
| `YARD_COURIER_TOPUP_DAILY_MAX_MINOR` | `10000000` (₦100,000) | Kobo. The most the automatic wallet top-ups send from Bachs per Lagos day. The on/off switch itself is in Admin (default off). |
| `YARD_COURIER_FALLBACK_SAME_STATE` | `350000` (₦3,500) | Kobo, 1–100,000,000, at least `YARD_COURIER_HANDLING_MINOR`. [Yard's own courier price](#when-theres-no-live-courier-price) when Shipbubble can't be asked, pickup and shopper in the same state: the total the shopper pays, handling included, for a parcel up to the included weight. 1–3 days. |
| `YARD_COURIER_FALLBACK_OTHER_STATE` | `900000` (₦9,000) | Kobo, 1–100,000,000, at least the same-state price. The same for other states, or a state Yard can't tell. 2–5 days. |
| `YARD_COURIER_FALLBACK_INCLUDED_GRAMS` | `2000` (2 kg) | Grams, 0–1,000,000. The parcel weight the two prices above cover. |
| `YARD_COURIER_FALLBACK_PER_KG_SAME_STATE` | `50000` (₦500) | Kobo, 0–100,000,000. Added to the same-state price per started kg above the included weight. |
| `YARD_COURIER_FALLBACK_PER_KG_OTHER_STATE` | `150000` (₦1,500) | Kobo, 0–100,000,000. The same for the other-state price. |
| `YARD_COURIER_FROM` | `270000` (₦2,700) | Kobo, 1–100,000,000. The "from" price a courier brand's product page shows before the address is known, for a shopper in the brand's state or a city Yard can't place (converted to the shopper's currency). |
| `YARD_COURIER_FROM_OTHER_STATE` | `400000` (₦4,000) | Kobo, 1–100,000,000, at least `YARD_COURIER_FROM`. The same for a shopper in another state. |

Keys are read from the environment only, checked at boot (`src/server/shipping/providers/courier-config.ts`,
called from `src/server/env.ts`), never logged, never sent to the browser, and only the provider in
use is ever called.

## Shipbubble API: what it offers (and doesn't)

Read from the public docs at <https://docs.shipbubble.com> on 2026-11-24. The adapter follows the
documented shapes; where a doc page was unclear, the parsing is defensive (noted below).

| Need | Shipbubble | Source |
| - | - | - |
| Authentication | `Authorization: Bearer <API key>` on every request. Test keys start `sb_sandbox_`, live keys `sb_prod_`. | [Authentication](https://docs.shipbubble.com/get-started/authentication) |
| Sandbox vs live | Same base URL, `https://api.shipbubble.com/v1`; the key decides. | [Get started](https://docs.shipbubble.com/get-started), [Shipbubble API](https://docs.shipbubble.com/) |
| Address validation | `POST /shipping/address/validate` `{name, email, phone, address}` (lat/long optional; Yard sends `latitude`/`longitude` when the shopper or brand filled the address from their device location; if that call is refused, it retries once without them and logs "address check refused coordinates" once) → `data.address_code`. Also list/get/edit saved addresses. | [Validate address](https://docs.shipbubble.com/api-reference/addresses/validate-address-global), [Get validated addresses](https://docs.shipbubble.com/api-reference/addresses/get-validated-addresses), [Single address](https://docs.shipbubble.com/api-reference/addresses/get-single-address-details) |
| Package categories | `GET /shipping/labels/categories` → `[{category_id, category}]` ("Fashion wears", …). Yard picks a fashion one. | [Package categories](https://docs.shipbubble.com/api-reference/package-categories) |
| Package dimensions | `GET /shipping/labels/boxes` → standard boxes (height, width, length, max weight). Yard uses the brand's own box size instead. | [Package dimensions](https://docs.shipbubble.com/api-reference/package-dimensions) |
| Rates | `POST /shipping/fetch_rates` `{sender_address_code, reciever_address_code (sic), pickup_date (yyyy-mm-dd, ≤ 7 days ahead), category_id, package_items[{name, description, unit_weight (kg), unit_amount (₦), quantity}], package_dimension{length, width, height}}` → `request_token`, `couriers[]` (courier_id, courier_name, service_code, rate_card_amount, vat, total, currency, pickup/delivery ETA…), cheapest/fastest. `POST /shipping/fetch_rates/:service_codes` limits it to chosen couriers. `PATCH …/request_token` edits sender/receiver on a token. | [Request shipping rates](https://docs.shipbubble.com/api-reference/rates/request-shipping-rates), [Selected couriers](https://docs.shipbubble.com/api-reference/rates/request-shipping-rates-from-selected-couriers), [Edit request token](https://docs.shipbubble.com/api-reference/rates/edit-request-token-details) |
| Rate token life | "A rate request token expires after 7 days of generation." | [Rates](https://docs.shipbubble.com/api-reference/rates) |
| Create shipment / label | `POST /shipping/labels` `{request_token, service_code, courier_id}` (+ optional `insurance_code`) → `order_id`, `courier{name, tracking_code, …}`, `status`, `payment{shipping_fee, type, status, currency}`, `tracking_url`. Some couriers need a waybill: `waybill_document` (a URL) appears on the shipment. | [Create shipment](https://docs.shipbubble.com/api-reference/shipments/create-shipment) |
| Cancel | `POST /shipping/labels/cancel/:order_id`, only for shipments scheduled for a future date. Yard doesn't use it (no cancel button). | [Cancel shipment](https://docs.shipbubble.com/api-reference/shipments/cancel-shipment) |
| Tracking | `GET /shipping/labels` (all) and `GET /shipping/labels/list/:order_ids` → `results[]` with `status`, `package_status[]`, `events[]`, `tracking_url`, `waybill_document`. Statuses: `pending`, `confirmed`, `picked_up`, `in_transit`, `completed`, `cancelled`. | [Get shipments](https://docs.shipbubble.com/api-reference/tracking/get-shipments), [Multiple shipments](https://docs.shipbubble.com/api-reference/tracking/get-multiple-specific-shipments) |
| Webhooks | Events `shipment.label.created`, `shipment.status.changed`, `shipment.cancelled`, `shipment.waybill.updated`, `shipment.cod.remitted`, `shipment.sla.updated`. Header `x-ship-signature` = HMAC-SHA512 of the body keyed with the API key. A 200 is expected within 15 s; failures are retried every 5 minutes, 5 times. The sandbox has a webhook simulator. | [Webhooks](https://docs.shipbubble.com/api-reference/webhooks), [Webhook simulator](https://docs.shipbubble.com/api-reference/webhooks/webhook-simulator-sandbox) |
| Wallet / funding | Shipments are paid from the account's **prepaid NGN wallet** (`payment.type: "wallet"`). `GET /shipping/wallet/balance` → `{balance, currency}`. There is also a "request wallet fund" endpoint; Yard doesn't use it (top-ups stay in the dashboard). | [Wallet](https://docs.shipbubble.com/api-reference/wallet), [Wallet balance](https://docs.shipbubble.com/api-reference/wallet/get-shipping-wallet-balance), [Request wallet fund](https://docs.shipbubble.com/api-reference/wallet/request-wallet-fund) |
| International | "Shipbubble APIs currently only support shipping from your account's country of origin"; another origin country needs another account and key. Destinations abroad are priced by the couriers that serve them (e.g. DHL); Yard offers couriers only to brands shipping from Nigeria. A duties calculator exists (beta), not used. | [Get started](https://docs.shipbubble.com/get-started) |
| Returns, insurance, COD | Return rates (`POST /shipping/returns/:order_id/fetch_rates`), insurance rates and cash on delivery exist; not used. | [Return rates](https://docs.shipbubble.com/api-reference/returns/get-rates-for-a-return-shipment-request), [Insurance](https://docs.shipbubble.com/api-reference/insurance/get-insurance-rates), [COD](https://docs.shipbubble.com/api-reference/cash-on-delivery) |
| Idempotency keys | **Not documented** for creating shipments. Yard's own claim row makes "Book pickup" book once; a lost answer is never retried blind. | — |
| A printable label PDF | **Not documented** beyond `waybill_document` for couriers that need one. Yard prints its own label; the waybill is linked when present. | — |

**Where the docs were unclear, and how the code copes** (`src/server/shipping/providers/shipbubble-core.ts`):

- *Which amount is charged.* The docs describe the courier amount "displayed to your customer" and
  "charged from your shipping wallet"; the examples' `total` is `rate_card_amount + vat − discount`.
  Yard prices with `total` (falling back to `rate_card_amount`) and records the booking's own
  `payment.shipping_fee` as the cost when the booking returns it.
- *ETA fields.* `delivery_eta` is words ("Within 2 - 4 working days"); some answers carry
  `delivery_eta_time` instead. Yard shows the words and reads days or hours from them; when they
  can't be read, the brand's standard transit days are used for the estimate.
- *Webhook status.* The documented example sends a flat shipment with `status`; one integration
  reports that the top-level status can lag behind the newest `package_status` entry. Yard takes the
  furthest step among both, and never moves a shipment backwards.
- *Webhook ids.* No event id is documented; a delivery is deduplicated by a SHA-256 of its body (a
  retry resends the same body).
- *Amounts* arrive as numbers or numeric strings in naira; both are converted to kobo exactly.
- Some doc pages are older than others (their own dates), so field names are re-checked against
  the sandbox before going live (step 3 above).

## Topship

**No adapter.** Topship's API documentation isn't public: a 2022 blog post announces the
door-to-door delivery API and says API keys and docs are requested from tech@topship.africa; no
endpoint reference could be found ([Topship blog: the Topship API](https://blog.topship.africa/topship-api/)).
Building an adapter without documented formats would mean inventing fields, so
`YARD_SHIPPING_PROVIDER=topship` is refused at boot with that reason. To add it: get the docs from
Topship, write `providers/topship-core.ts` (parsing, signature) and `providers/topship.ts` (HTTP)
implementing `CourierProvider` (`providers/courier-types.ts`), register it in `providers/courier.ts`
and `courier-config.ts` (`TOPSHIP_API_KEY`), and add a mock like `scripts/checks/shipbubble-mock.mjs`.

## Code map

| Area | Files |
| - | - |
| Provider interface, config, adapter | `src/server/shipping/providers/courier-types.ts`, `courier-config.ts`, `courier.ts`, `shipbubble-core.ts` (pure), `shipbubble.ts` (HTTP) |
| Rules (pure) | `src/server/shipping/courier-core.ts` (incl. `pickCourierTiers`, `parseCourierExclude`), `order-distance.ts` (the order page's distance) |
| Live rates, price hold, fallback | `src/server/shipping/courier-quote.ts` (`quoteSenderFor`, `courierOptionsFor`), `quote.ts` (`quoteBrand`, `quoteGroups`), `courier-fallback.ts` (Yard's own courier price, states, Place order's choice; pure), `courier-stand-in.ts` (the stand-in sender for a brand without a verified address; pure), `startCheckout` in `src/server/payments/checkout.ts` |
| Pickup address | `src/server/shipping/courier-settings.ts` (`savePickupFor`, `savePickupFromApplication`), `application-pickup.ts` (the application's address, pure), `PUT /api/studio/shipping/courier`, `src/components/studio/shipping/courier-pickup.tsx` |
| Sign-up and approval | `src/components/studio/onboarding/steps/payments.tsx` (the Delivery line), `remote.ts` / `validation.ts` (older drafts), `onboardingStepSchemas.payments` in `src/server/catalog/contracts.ts`, `reviewOnboarding` in `src/server/catalog/onboarding.ts`, `createStarterShipping` in `src/server/shipping/profile.ts`, Studio's zones in `src/components/studio/shipping/shipping-view.tsx` and `model.ts` (`zoneDelivers`) |
| Book pickup, tracking, label | `src/server/shipping/courier-book-core.ts` (pure booking rules: pickup, re-quote, rate, reminder), `courier-book.ts`, `courier-book-remind.ts` (telling the brand to book), `courier-label.ts`, `POST /api/studio/orders/{id}/courier/book`, `GET …/courier`, `GET …/courier/label`, `src/components/studio/shipping/order-courier-panel.tsx` |
| Webhook | `POST /api/webhooks/shipbubble`, `src/server/shipping/courier-webhook.ts` |
| Admin | `GET /api/admin/delivery/couriers`, `src/server/shipping/courier-admin.ts`, `src/components/admin/trust/couriers-panel.tsx` |
| Courier readiness | `src/lib/courier-readiness.ts` (the rule and who may act, pure), `src/server/shipping/courier-readiness.ts`, `GET /api/admin/delivery/couriers/readiness`, `GET`/`PUT …/readiness/{brandId}`, `POST …/readiness/{brandId}/remind`, `src/components/admin/trust/courier-readiness-panel.tsx`, `src/components/studio/shipping/courier-ready-banner.tsx` |
| City pickup points | `src/lib/city-points.ts` (rules, pure), `src/server/shipping/city-points.ts`, `GET`/`POST /api/admin/delivery/couriers/city-points`, `PUT`/`DELETE …/city-points/{id}`, `POST …/city-points/apply`, `POST …/readiness/{brandId}/city-point`, `src/components/admin/trust/city-points-panel.tsx`; tests `src/lib/city-points.test.ts`, `src/server/shipping/city-points.test.ts` |
| Location link | `src/server/shipping/pickup-link.ts`, `POST …/readiness/{brandId}/link`, `POST …/readiness/links`, `POST /api/pickup/reverse`, `POST /api/pickup/save`, `src/app/pickup/[token]/page.tsx`, `src/components/pickup/pickup-link-form.tsx` |
| Wallet top-ups | `src/server/shipping/courier-topup-core.ts` (pure rules), `courier-topup.ts`, `src/server/payments/bachs-payouts-core.ts` (pure), `bachs-payouts.ts` (HTTP), `GET`/`PUT /api/admin/delivery/couriers/topups`, `GET …/topups/banks`, `POST …/topups/destination`, `src/components/admin/trust/courier-topups-panel.tsx`, Bachs `payout.*` events in `src/server/payments/events.ts` |
| Ledger | `postPaymentCaptured` (courierShippingMinor, courierHandlingMinor), `postRefund`, `postCourierBooked`, `postCourierTopup` in `src/server/ledger/postings.ts` |
| Data | `drizzle/0036_courier_shipping.sql`: `courier_settings`, `courier_quotes`, `courier_shipments`, `courier_events`, `catalog_products.weight_grams`, ledger account and transaction kinds, `ledger_order_money.courier_shipping_*` |
| Data (top-ups) | `drizzle/0040_courier_topups.sql`: `courier_topup_settings`, `courier_topups`, shipment state `funding`, ledger kinds `platform_courier_handling`, `courier_transfer_fees`, `courier_topup`, `ledger_order_money.courier_handling_minor` |
| Data (distance) | `drizzle/0041_courier_distance.sql`: `courier_settings.pickup_lat/lng`, `courier_quotes.receiver_lat/lng`, `courier_shipments.parcel_location/lat/lng/precise/seen_at` |
| Jobs | `shipping.courierHourly` (tracking poll, wallet alert, old quotes purge), `shipping.courierTopups` (every 3 minutes: payouts in flight, pickups waiting for the wallet) |
| Tests and mock | `src/server/shipping/signup-pickup.test.ts` (the application's address, older drafts, Studio's zones, and approval, a refused or unchecked address over a verified one and Shipbubble down against the mock), `src/server/shipping/courier.test.ts`, `courier-fallback.test.ts` (Yard's own price: the rules, and live / down / refused / no door-to-door, the bag and the product page against the mock), `courier-stand-in.test.ts` (the stand-in rules, and brands with no address, unverified or no shipping settings, outside the area, couriers off, and a bag of several brands against the mock), `courier-readiness.test.ts` (the rule, permissions, and the admin save and reminder against the mock), `courier-topup.test.ts` (rules, and the whole top-up flow against local Shipbubble and Bachs payout mocks), `courier-book.test.ts` (booking rules, and a fallback-priced order booked by re-quote, stand-in, changed settings, city point, courier gone, no address, booking again and the brand's reminders against the mock), `scripts/checks/shipbubble-mock.mjs`, `scripts/checks/shipping-e2e.mjs` |

## Costs

Shipbubble documents no per-call fee for addresses, rates, tracking or the wallet balance; the
money that moves is the courier price of each booked pickup, from the prepaid wallet, which the
shopper has already paid. Yard's own courier price and the product page's "from" price are computed
locally (no call). An order placed at Yard's price can cost Yard the gap when the courier booked
later is dearer (absorbed like any re-quote); the defaults sit above the measured live prices. Yard calls Shipbubble only from checkout for signed-in shoppers with a
full address (cached: one rates call per brand, address and parcel per hold period), on Book
pickup, on webhooks, from the hourly job (at most 25 tracking reads and one wallet read), on a
pickup address save, and once per approved brand whose application has a street line (one address
validation, [Sign-up and approval](#sign-up-and-approval)).

Wallet top-ups: each costs Bachs' ₦50 payout fee, which the ₦100 handling charge pays for. The
3-minute job is two indexed database queries when nothing is in flight; it calls Bachs and
Shipbubble only while a top-up is in flight (one payout read each, one wallet read a run).

## Local runs

```sh
node scripts/checks/shipbubble-mock.mjs 3249 --webhook-url http://localhost:3247/api/webhooks/shipbubble
# server env: YARD_SHIPPING_PROVIDER=shipbubble SHIPBUBBLE_API_KEY=sb_sandbox_mock_0123456789abcdef SHIPBUBBLE_API_BASE=http://127.0.0.1:3249/v1
node scripts/checks/shipping-e2e.mjs      # starts its own Shipbubble and Bachs mocks; see its header for the server env
```
