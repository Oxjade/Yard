# Yard apps: the server contract

The Android app (`space.yardstore.app`) talks to the same Route Handlers as the website. iOS will
use the same endpoints with `client=ios`. Every write sends `Origin: <site origin>`,
`X-Yard-Client: 1` and `Content-Type: application/json` (src/server/http/csrf.ts).

**Client protocol (`X-Yard-Client`).** The header's value is the client's protocol version
(src/server/http/client-protocol.ts). `1` is what the first apps sent: they predate Yard's buyer
service fee. By default (`YARD_LEGACY_APP_CHECKOUT=refuse`, docs/DEPLOY.md) a native
`POST /api/checkout` with `1` is refused with 409 "Yard now adds a service fee at checkout.
Update the Yard app to place your order." While the owner sets `waive`, it is priced **without**
it instead (items + delivery, and `GET /api/checkout/options` answers `charges` all 0). Choosing
`standard`/`express` for a brand that delivers by courier is refused with 409 "This brand now
prices delivery by courier — update the Yard app to order from it." An app build that shows the
service fee, sends it in `expectedTotalMinor` and picks courier options by `option` key sends
**`X-Yard-Client: 2`** on every request. The website sends `2`. VAT is off: `charges.vatRateBps` is 0,
and a client shows a VAT line only when it is above 0.

## Delivery area: Nigeria only for now

Yard delivers only inside one list of countries, set on the server (`YARD_DELIVERY_COUNTRIES`,
default `NG`; docs/DEPLOY.md › Delivery area). Browsing, the bag, wishlists and follows work for
every market; only the **delivery address** has to be inside the area.

- **`GET /api/checkout/options` → `deliveryCountries: ["NG"]`.** The checkout's country picker offers
  only these. One country: show it as a fixed value ("Nigeria") with the note **"Yard delivers within
  Nigeria only for now."** under it, never a one-item dropdown. Several: a picker with just those.
  An older server leaves the field out: treat it as `["NG"]`. When the shopper's own country
  (their market setting) isn't in the list, checkout starts on the first one; their market and
  currency elsewhere stay as they were.
- **Quotes and estimates outside the area** (`POST /api/shipping/quote`, `GET /api/shipping/estimate`,
  `GET /api/cart?to=`) answer every brand with `unavailable: true`, `reason: "Yard delivers within
  Nigeria only for now."` and **`outsideDelivery: { countries: ["NG"] }`**. Show it as information,
  not as a broken bag: the bag, bag drawer and product page read **"Delivers within Nigeria only for
  now"**, shipping shows "At checkout", and Checkout stays enabled (the shopper may be buying for
  someone in Nigeria). No "Remove its pieces" and no red error for it.
- **A brand's own gap inside the area** is unchanged: no `outsideDelivery`, `reason` "Doesn't ship
  to Nigeria", and the brand blocks checkout ("Lagos Uniform doesn't ship to Nigeria. Remove its
  pieces to continue.").
- **`POST /api/checkout`** (and `POST /api/orders/register`) with `shipTo.country` outside the area:
  **409 `conflict`**, message "Yard delivers within Nigeria only for now.", `fields["shipTo.country"]`
  the same. Refused before anything is priced, held or charged.
- The words come from the list: one country → "within Nigeria"; several → "to Nigeria and Ghana"
  (src/lib/delivery-area.ts).

## Courier delivery: Standard / Express, and "how far away is your order"

**Checkout options (`POST /api/shipping/quote` → `groups[].options[]`).** For a brand that ships by
courier, Yard now picks the courier: each group has **at most two courier options** plus the
brand's store pickup, if any (docs/SHIPPING.md):

| Option | `service` | `label` | Picked as |
|---|---|---|---|
| Standard | `"standard"` | `"Standard"` | the cheapest rate (tie → faster ETA) |
| Express | `"express"` | `"Express"` | the fastest rate by ETA (tie → cheaper); absent when it would be the same rate as Standard, or not really faster |

Each courier option keeps `key: "c:{courierId}:{serviceCode}"` (stable for a given quote: the same
held quote always gives the same two keys) and `courier: { name, image, eta, expiresAt }`. Show
`label` as the title, then the arrival estimate (`estimate`), `courier.eta`, the price, and
`courier.name` small as secondary information ("via GIG Logistics", with `courier.image` as a
small logo when it loads). Do not show a list of couriers: there is none any more. Order with the
option's key: `POST /api/checkout` `shipping: [{ brandId, service: <option.service>, option: <option.key> }]`
(the key decides; the price charged is the option's `price`, courier price plus Yard's handling
charge). A key that is no longer offered answers 409 "A delivery option changed. Choose again."
Legacy apps (`X-Yard-Client: 1`) choosing `standard`/`express` without a courier key for a courier
brand are still refused with 409 "This brand now prices delivery by courier — update the Yard app to
order from it." (store pickup still works). The order's shipping label reads "Standard · GIG Logistics".

**Tracking distance (`GET /api/orders/{id}/delivery` and `GET /api/orders/{id}` → `order.delivery`).**
`DeliveryDto` gains `tracking` (shopper only; `null` for brands, and whenever there's nothing to
show; absent from older servers, so treat a missing field as `null`):

```json
"tracking": {
  "stage": "preparing" | "on_the_way" | "out_for_delivery",
  "distanceKm": 12 | 4.3 | null,          // straight line to the shopper's address; < 10 km to 0.1, else whole km
  "distanceFrom": "pickup" | "parcel" | null,
  "approximate": true,                     // an end is a neighbourhood / city centre, not a geocoded address
  "sameCity": false,                       // true: show "in your city", not a number (distanceKm is null)
  "parcelLocation": "Ibadan hub" | null,   // the courier's words, when distanceFrom is "parcel"
  "message": "Your order is about 12 km away, at Lagos Static's pickup point"
}
```

What it says: paid but not shipped → from the brand's pickup point; shipped / in transit → from
where the courier last reported the parcel when its tracking places it (`distanceFrom: "parcel"`),
else still the pickup point; out for delivery → "Out for delivery — on its way to you"
(`distanceKm` only if the courier gave a position); delivered, returned, cancelled, unpaid or store
pickup → `tracking: null`. It is never a live GPS position: when `distanceFrom` is `"pickup"`, say so
(the website adds "As the crow flies from the pickup point. Updates when the courier reports where
it is."), and say "about" when `approximate`. `message` is the website's sentence; show it as is or
build your own from the fields. It refreshes with the delivery (the `order.estimate` realtime event,
or a re-read). The Live Activity payload is unchanged.

## "Use my current location" for addresses

Checkout's delivery address and Studio's courier pickup address have a **Use my current location**
button. Ask for the location **only when it is tapped** (never on screen load), with high accuracy
and a ~10 s timeout, then:

**Reverse geocode: `POST /api/geo/reverse?as=shopper|brand|admin`** (signed in: the shopper session, a
member of the active brand, or, on the web Control Center only, an admin with `brands.founding` setting
a founding brand's pickup address; same headers as every write). Body, strict:

```json
{ "lat": 6.4969, "lng": 3.3537 }   // WGS84 decimal degrees, JSON numbers, finite, -90..90 / -180..180, not 0,0
```

200:

```json
{
  "line1": "12 Bode Thomas Street, Surulere" | null,  // street and number, then the area; null when unknown
  "city": "Lagos" | null,
  "region": "Lagos" | null,          // state / region as the address forms list it ("Federal Capital Territory")
  "postcode": "101283" | null,
  "country": "NG" | null,            // ISO 3166-1 alpha-2
  "approximate": false               // true: no street known (area or city only) — ask the person to type the street
}
```

Errors: 400 `validation` (bad coordinates, `fields.lat`/`fields.lng`), 401, 404 `not_found` "We
couldn't find an address at your location. Type your address instead.", 429 (10 a minute and 100 a
day per person). Fill **only empty fields** and say so ("Filled from your location — check it."),
never overwrite what the person typed. If `country` differs from the chosen delivery country, don't
fill: tell them. Show the states: asking permission, locating, looking up, denied ("Location is off
— type your address instead."), failed, filled.

**Send the coordinates with the address** (optional; both or neither, same validation as above), so
the courier places it exactly — that is what gets local bike couriers offered:

- `POST /api/shipping/quote` → `address.lat`, `address.lng`;
- `POST /api/checkout` → `shipTo.lat`, `shipTo.lng` (send exactly what the quote sent, or the held
  courier price isn't found again);
- `PUT /api/studio/shipping/courier` → `lat`, `lng` (the pickup point); `GET` returns
  `settings.lat`/`settings.lng` (null when unknown) — send them back on a re-save unless the city changed.
  `GET` also returns `readiness` (optional; `ready` | `city_default` | `no_pickup` | `unverified` |
  `no_profile` | `outside_area` | `couriers_off`, docs/SHIPPING.md › Courier readiness): show "Add your
  pickup address so shoppers get live courier prices at checkout." when `available` is true and
  `readiness` is `no_pickup`, `unverified` or `no_profile`, to members with `shipping.manage`.
  `city_default` (docs/SHIPPING.md › City pickup points): live courier prices are on from Yard's
  pickup point for the brand's city; `settings.source` is `"city_default"` and `settings.cityPoint`
  `{ id, city, address }` names it. The other `settings` fields are then Yard's office, not the
  brand's: don't prefill the brand's form with them. Show "Your deliveries start from Yard's {City}
  pickup point. Set your exact pickup spot so riders collect from you." `settings.source` is
  otherwise `brand`, `yard` or `link`.
- `GET /api/studio/orders/{id}/courier` → `pickupFrom { city, address, version }` (or null) while
  the brand ships from Yard's city point: the courier collects there, not at the brand. Show the
  address and book with `POST …/courier/book { cityPoint: pickupFrom.version }`; without it (or a
  stale one) the booking is refused (409, `fields.pickupPoint = "unconfirmed"`), nothing booked.
  Offer "Use my exact location instead" (the pickup form) next to it.

A brand's **location link** (`https://<host>/pickup/{token}`, emailed by Yard) is a web page, not an
app screen: open it in the browser. It uses `POST /api/pickup/reverse { token, lat, lng }` and
`POST /api/pickup/save { token, … }` (same-origin only, no session; docs/SHIPPING.md › Courier
readiness › Location link), so apps don't call these.

Drop the coordinates when the person changes the city or clears the street afterwards. Older
servers refuse unknown fields with 400, so only send them to a server that has this endpoint.

**Privacy.** The device location is used only when the person taps the button. The server sends
an approximate point (snapped to a ~50 m grid) to OpenStreetMap Nominatim to look up the address
words (`YARD_GEOCODER=off` turns this off; Yard's own city list answers instead), caches the answer
per grid cell, and doesn't store or log the coordinates with the person. Coordinates sent with an
address go to the courier service (Shipbubble) with that address, and are kept only where courier
delivery needs them: the courier quote (`courier_quotes.receiver_lat/lng`) and the order's courier
choice for the shopper; `courier_settings.pickup_lat/lng` for a brand's pickup point. The order's
stored delivery address doesn't include them.

## Promo codes

A shop makes a code in Studio › Promotions and **pays for the discount itself**: it comes off the
shop's pieces, so the shop's sale, Yard's commission and the shop's earnings are all on the lower
price. Yard pays nothing. Delivery is never discounted, and a free-delivery limit is judged on the
price before the code. Yard's service fee is worked out on the pieces after it.

**The money rule.** `subtotalMinor` is always the pieces **after** the code, `discountMinor` is what
came off them, and `unitMinor` stays the full price. So
`totalMinor = subtotalMinor + shippingMinor + serviceFeeMinor + vatMinor` is still true, and for the
lines of an order `sum(qty × unitMinor − line.discountMinor) = subtotalMinor`. On screen: "Subtotal" is
`subtotalMinor + discountMinor`, and under it, only when `discountMinor > 0`, "Promo WELCOME10 −₦2,500".

- A code is 3 to 20 letters and numbers. Case and spaces don't matter when a shopper types it.
- **Percentage** (1–90): per line, rounded half up. **Fixed amount**: in the shop's currency (converted
  to the checkout's), at most 90% of the lines it covers, shared over them. It covers all the shop's
  products, one collection, or chosen products.
- **One code per shop** in a checkout: with two for the same shop, the one that saves more counts. A
  bag from several shops can use one from each (10 codes at most).

### `POST /api/checkout/promo` (shopper session)

What codes take off the shopper's bag (the server's copy of it, so save the bag first, as for a
delivery quote). Nothing is taken or stored. 20 a minute and 100 a day per person, then 429: ask when
the shopper taps Apply, when the bag changed and once before paying, not on every key.

```json
{ "currency": "NGN", "codes": ["WELCOME10"] }
→ 200 { "applied": [ { "brandId": "b_…", "brandName": "Danfo Studio", "code": "WELCOME10", "label": "10% off",
                      "discountMinor": 250000, "lines": [ { "variantId": "v_…", "discountMinor": 250000 } ] } ],
        "refused": [ { "code": "SAVE5", "message": "Only one code per shop. WELCOME10 saves you more." } ],
        "discountMinor": 250000 }
```

- `code` comes back in capitals without spaces: keep that. `discountMinor` is all the codes together;
  take it off the items subtotal **before** working out the service fee (and VAT).
- `refused[].message` is a finished sentence to show under the field: "That code doesn't work for the
  shops in your cart." (unknown, another shop's, paused or deleted) · "This code starts on 4 January." ·
  "This code has ended." · "This code has been used up." · "You've already used this code." · "This code
  isn't for the pieces in your cart." · "Only one code per shop. SAVE20 saves you more."
- A server without promo codes answers 404: hide the field.

### Placing the order

`POST /api/checkout` takes an optional `promoCodes: string[]`. Leave it out, or send `[]`, for none:
an app that doesn't know codes changes nothing. `expectedTotalMinor` is the total with the discount.
The codes are part of what `idempotencyKey` stands for: use a new key after adding or removing one.

If a code can't be used any more, the answer is 409 `conflict` with the sentence above in `message` and
in `fields.promoCodes`, and nothing is created, held or charged: take the code off, show the sentence
and the new total. (A code that a stronger one of the same shop beats is only left out.) 409 with
`fields.promoCodes` "A promo code changed since you last looked. Check the new total and try again."
means the shop changed it that very moment: ask for the preview again.

A shopper whose last payment is still on its way (docs/BACHS.md) can't start another checkout: 409
`conflict` "Your earlier payment is still being confirmed, so there's no need to pay again. You'll find it
in Your orders.", without `fields`. Show it as it is. When Yard finds that payment just made, and it was
for a piece that is in this cart too, the 409 says "Your earlier payment just went through, so there's no
need to pay again. You'll find it in Your orders.": show it as it is too, and load the cart again (the
pieces paid for are out of it).

The checkout in the answer (and in `GET /api/checkout/{id}`) has `discountMinor` and `promoCodes: string[]`.
Every order, in lists and in detail, for the shopper, Studio and Control Center, has `discountMinor`
(0 without a code) and `promoCode: string | null`; its `lines[]` have `discountMinor`. Decode all of
them as optional.

### When a use counts

A use is taken when the checkout starts, so two people can't both take the last one. It is kept when
the payment lands, and given back when the checkout fails, expires or is replaced by a newer one, or
when the whole order is cancelled. Returns don't give it back.

A return gives back what was paid for those pieces: the line's discount is shared over its pieces, so
all the returns together give back exactly what was paid. A cancelled order gives back its whole total.

### Studio: `/api/studio/promotions` (brand session)

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/promotions` | any | – | 200 `{ promotions: PromotionDto[], canEdit: boolean }`, newest first |
| POST | `/api/studio/promotions` | owner, admin | `PromotionCreateRequest` | 201 `{ promotion }` |
| PATCH | `/api/studio/promotions/{id}` | owner, admin | only what changes; `{ "paused": true }` pauses | 200 `{ promotion }` |
| DELETE | `/api/studio/promotions/{id}` | owner, admin | – | 200 `{ "ok": true }` |

```json
// PromotionCreateRequest: code, discountType, value and startsOn are needed, the rest have these defaults
{ "code": "WELCOME10", "discountType": "percentage" | "fixed", "value": 10, "startsOn": "2027-01-04",
  "note": "", "scope": "all" | "collection" | "products", "collectionIds": [], "productIds": [],
  "endsOn": null, "usageLimit": null, "oncePerCustomer": false, "paused": false }
// PromotionDto = the same fields and
{ "id": "pc_…", "used": 12, "savedMinor": 300000, "salesMinor": 2700000, "currency": "NGN",
  "status": "scheduled" | "active" | "ended" | "used_up" | "paused", "createdAt": "2027-01-02T09:00:00.000Z" }
```

- `value`: a whole percentage from 1 to 90, or minor units of the shop's currency. `startsOn` and `endsOn`
  are days where the shop is, both included. `scope: "collection"` takes exactly one of the shop's
  collections, `"products"` at least one of its products (500 at most).
- `used`: paid orders, the ones being paid right now and those whose payment is being checked.
  `savedMinor` (what it took off) and `salesMinor` (what those pieces sold for after it): paid orders
  only, before refunds.
- 400 `validation` with the sentence per field (`fields.code`, `fields.value`, `fields["endsOn"]` …). 409
  `fields.code` "You already have a promotion with this code." (another shop may have the same word, and
  a deleted code's word is free again).
- **Once a code has been used**, `code`, `discountType`, `value`, `scope`, `collectionIds` and `productIds`
  can't change (409 with the field; sending the same value is fine), and `usageLimit` can't go below
  `used`. The note, the dates, the limits and pausing can. Deleting keeps past orders as they are.
- Every change is in the audit log (`promotion.created`, `.updated`, `.paused`, `.resumed`, `.deleted`).

Code: `src/lib/promos.ts` (the rules, shared with the website), `src/server/promo-codes` (`uses.ts`,
`preview.ts`, `studio.ts`), `src/lib/api/contracts/promotions.ts` (the types and field sentences), tables
`promo_codes` and `promo_uses`. `src/server/promos` is something else: Yard's own promotional pushes.

## Google / Apple / Auth0 sign-in (Custom Tab hand-off)

Google refuses OAuth inside embedded WebViews, so the app signs in through a Custom Tab, whose
cookies are not the app's. Code: `src/server/auth/oauth/app-core.ts` (pure), `flow.ts`, `app-exchange.ts`.

1. The app makes `verifier` = base64url (no padding) of 32 random bytes and
   `challenge` = base64url(sha256(verifier)) (43 characters).
2. It opens a Custom Tab at
   `GET /api/auth/oauth/{google|apple|auth0}/app-start?client=android&challenge=<challenge>&mode=signin&actor=shopper|brand[&connection=<auth0 connection>]`
   - 302 to the provider (same start as `POST …/start`: state row, `yard_oauth` binding cookie on the Custom Tab, PKCE with the provider);
   - 302 `yard://auth/complete?result=not_configured&provider=<p>&message=…` when the provider has no keys;
   - 302 `yard://auth/complete?result=rate_limited&provider=<p>&message=…` after too many starts from one address;
   - 302 `yard://auth/complete?result=error&provider=<p>&message=…` for any other refusal (e.g. an unknown connection);
   - 400 JSON for bad parameters (client not android|ios, challenge not `/^[A-Za-z0-9_-]{43}$/`, mode not signin).
3. The provider returns to the usual `/api/auth/oauth/{provider}/callback`. For an app flow it opens
   no session in the Custom Tab; it stores a single-use hand-off code (sha256 only, 120 s) and redirects:
   - success: `yard://auth/complete?code=<43 chars>&result=signed_in&provider=<p>&mode=signin&actor=<a>`
   - failure: `yard://auth/complete?result=<result>&provider=<p>&message=<words>` (no code). `message` is
     the sentence the website shows for that result (URL-encoded). Show the app's own words for the
     results below; for any result the app doesn't know, show `message` as it is (and if it is
     missing, "Sign-in could not be completed."). Never show the raw result code.

     Every sign-in start (website and app, Google and Auth0) shows the provider's account chooser:
     Google gets `prompt=select_account`, Auth0 `prompt=login` (so its session cookie in the Custom
     Tab is never silently reused; see docs/AUTH0.md for the Google chooser behind Auth0). A refused
     sign-in can therefore always be retried with another account.

     | `result` | Words (same as /auth/complete; source: src/lib/auth/oauth-results.ts) |
     |---|---|
     | `cancelled` | Sign-in was cancelled. |
     | `invalid_state` | This sign-in link expired or could not be verified. Start again. |
     | `error` | The provider couldn’t complete sign-in. Try again. |
     | `not_configured` | This sign-in provider isn’t configured on Yard yet. |
     | `rate_limited` | Too many sign-in attempts. Wait a few minutes, then try again. |
     | `link_required` | Sign in with your password before connecting this provider. |
     | `email_required` | The provider didn’t share an email address. Try another sign-in method. |
     | `email_unverified` | That account’s email address isn’t verified with the provider. Verify it there, or sign in another way. |
     | `no_brand` (brand only) | This account doesn’t have a brand workspace yet. Apply to sell on Yard to open one, or sign in with the account your brand uses. |
     | `suspended` | This account is currently unavailable. |
     | `team_account` (shopper) | This is a Yard team account, so it can’t shop. Sign in with a different account. |
     | `account_unavailable` | This Yard account is being deleted or is no longer available. Sign in with a different account. |

     `team_account`: the provider account belongs to a Yard team (admin) account, which can't hold a
     shopper session. `account_unavailable`: the Yard account linked to the identity (or, for a new
     identity, the one with its verified email) is gone or its deletion is pending. Neither links anything: an identity is only linked to an existing account after it
     passed the checks for this sign-in. Each refusal is logged on the server as one line,
     `[yard] auth: <provider> <mode>/<actor> refused: <result> (<reason>)`. When an exception caused
     it (state lookup, code exchange, an unexpected throw), a separate `log.error` diagnostic with the
     stack precedes that line.
4. The app calls `POST /api/auth/oauth/app-exchange` `{ code, verifier }`:
   - 200 `{ status: "signed_in", result: "signed_in", isNew, provider, actor, profile }` and the session
     cookie (`yard_s` for a shopper, `yard_b` for a brand; `__Host-` prefixed on https). `profile` is the
     narrow profile GET /api/session returns for that actor; call GET /api/session for the full picture.
     `isNew: true` means this sign-in created the account: ask "shop or sell" (shop → home/welcome,
     sell → /studio/onboarding), as the website's /auth/complete does.
   - 400 `{ error: { code: "invalid_code" } }`: unknown, used, expired, or the verifier doesn't match
     (a wrong verifier doesn't spend the code). 403 `csrf` without the headers above. 429 when rate limited.
   - These app sign-ins are shopper or brand only, which never need MFA. This exchange refuses admin
     hand-offs (`invalid_code`); Admin has its own hand-off, next section.

## Admin sign-in (Control Center on the website, hand-off back to the app)

`yard://admin` opens Admin. An admin signs in on the website with the Control Center's own sign-in
(email + password, then the authenticator code or a recovery code: no Google/Apple), confirms on the
website that the app should be signed in, then lands back in the app signed in. Code:
`src/lib/auth/admin-app.ts` (pure rules), `src/server/auth/admin-app.ts`, routes under
`src/app/api/auth/admin/`, page `src/app/admin/sign-in/`.

The code comes back through a **verified https link**, never a custom scheme: any app can register
`yard://`, so any app could have started the flow and received the code. The callback is
`https://<site>/app/admin/complete?code=…|result=…` (`<site>` = `YARD_PUBLIC_URL`'s host, https;
`https://yardstore.space` in production), and only the real Yard app receives it:

- **iOS** (17.4 or later): `ASWebAuthenticationSession(url:callback: .https(host: "<site host>", path:
  "/app/admin/complete"))`, `prefersEphemeralWebBrowserSession = true`. The app carries the Associated
  Domains entitlement `applinks:<site host>` and `webcredentials:<site host>`; the server serves
  `/.well-known/apple-app-site-association` from `YARD_IOS_APP_IDS` or the Team ID it already has for
  pushes (below); while that file names no app, iOS closes the session at once and reports it as
  cancelled (docs/DEPLOY.md "Admin sign-in in the apps says cancelled / couldn't open"). Below iOS 17.4
  the app says "Update to iOS 17.4 or later to use Yard Admin" and doesn't start (no `yard://` fallback).
- **Android**: an `android:autoVerify="true"` intent filter for `https://<site host>/app/admin/complete`
  on `MainActivity`; the server serves `/.well-known/assetlinks.json` from `YARD_ANDROID_CERT_SHA256`.
  The sign-in runs in a Custom Tab; the tap on **Open the Yard app** goes to app-complete (same origin),
  whose 302 to the callback Chrome hands to the verified app. Chrome keeps a same-host navigation in
  the tab only when it adds no new app to the ones that handle the current page, so **the app must not
  handle `/admin/*`** (it doesn't). Other browsers behave alike in practice, but only Chrome's rule is
  checked (components/external_intents ExternalNavigationHandler `shouldStayWithinHost`).
- Android verifies App Links **when the app is installed or updated**, by fetching `assetlinks.json`:
  install (or reinstall) the app **after** the server serves the right fingerprints. On Android 12+ a
  non-verified https filter (another app's, or this app's when verification failed) doesn't open by
  default: the link stays in the browser. On Android 11 and below an unverified filter may show a
  chooser, so verification matters there too. Check with `adb shell pm get-app-links space.yardstore.app`
  (`verified`) and re-run it with `adb shell pm verify-app-links --re-verify space.yardstore.app`.
- Opened anywhere else (no app, a computer, a link that isn't verified yet) the callback is a page:
  "Open this on the phone where the Yard app is installed." It never shows or echoes the code (it drops
  the query from the address with `history.replaceState`), is `noindex` and sends no Referer.
- `yard://admin/complete` is gone: the server never redirects to it and the apps no longer accept it.
  `yard://admin` still opens Admin's neutral sign-in screen. The shopper / brand hand-off
  (`yard://auth/complete`) is unchanged.

The start URL and the exchange request and response are unchanged.

1. Same verifier / challenge as above: `verifier` = base64url (no padding) of 32 random bytes,
   `challenge` = base64url(sha256(verifier)) (43 characters). Keep the verifier in memory only.
2. Open the in-app browser (Custom Tab / `ASWebAuthenticationSession` with the https callback above) at
   `GET /api/auth/admin/app-start?client=android|ios&challenge=<challenge>`
   - It remembers `{ client, challenge }` and the time for this browser for 10 minutes (a server row
     named by an httpOnly, SameSite=Lax cookie `yard_admin_app`, `__Host-` prefixed on https) and **always**
     302s to `/admin/sign-in?next=/api/auth/admin/app-complete` (app hand-off mode). That is the only
     return path the sign-in page accepts outside `/admin`, and only exactly that (no query, no fragment).
   - It never skips the sign-in page and never signs the browser out: an admin session this browser
     already holds is left alone (a GET changes no session).
   - 302 `https://<site>/app/admin/complete?result=rate_limited` after too many starts from one address
     (shares the 30 per IP per 10 minutes budget with the OAuth starts).
   - 400 JSON for bad parameters (client not android|ios, challenge not `/^[A-Za-z0-9_-]{43}$/`, any other parameter).
3. The sign-in page in app hand-off mode:
   - always shows the email + password form, then the authenticator step (or recovery code; first-time
     enrolment as usual), **even when this browser is already signed in to the Control Center**. It
     never forwards by itself. The new sign-in replaces the browser's admin session;
   - after the sign-in, shows **"Open Yard Admin on your phone?"** ("The Yard app will be signed in to
     Admin with this account.") with **Open the Yard app** and **Cancel** (Cancel goes to `/admin`, still
     signed in on the website);
   - only the tap on **Open the Yard app** navigates to `GET /api/auth/admin/app-complete`. The tap is the
     consent, and the user gesture the browser needs before it hands the https callback to the app.
4. `GET /api/auth/admin/app-complete` always 302s to the https callback, and to nothing else (no
   parameter chooses the target; never `yard://`). It
   needs the start from step 2 in this browser and a live admin session that is a website sign-in
   (method `password`; not demo, not an app session) whose authenticator code was passed **during this
   flow**: at or after the start, and at most 10 minutes ago. A navigation from another site is refused.
   - success: `https://<site>/app/admin/complete?code=<43 chars>&result=signed_in`. The code is single use, lives
     2 minutes and is bound to the challenge and to the approving browser session; audit
     `admin.app_handoff_issued` (client, hand-off id, source session id, start id).
   - refusal: `https://<site>/app/admin/complete?result=<result>` (no code, no `message`: the apps show
     their own words for each result, and a generic failure for one they don't know).

     | `result` | Meaning |
     |---|---|
     | `expired` | Nothing remembered for this browser: app-start wasn't opened in it, more than 10 minutes passed, or it was already used. |
     | `not_signed_in` | No Control Center session when app-complete ran (or it was opened from another site). |
     | `reauth_required` | The session's authenticator code wasn't passed during this flow, or is more than 10 minutes old. |
     | `not_allowed` | A demo, suspended, removed or deleting admin account, or a session that isn't a website sign-in. |
     | `rate_limited` | Too many starts (from step 2). |
     | `error` | Anything else (logged on the server). |

     Each refusal is logged: `[yard] auth: admin app sign-in refused: <result> (<reason>)`, and audited
     as `admin.app_handoff_refused` when it follows a real start. The remembered start is used up whatever
     the outcome: start again from step 1.
5. The app calls `POST /api/auth/admin/app-exchange` `{ code, verifier }` (the same `Origin`,
   `X-Yard-Client: 1` and `Content-Type: application/json` as every app POST):
   - 200 `{ status: "signed_in", actor: "admin", profile }` and **`Set-Cookie: yard_a`** (`__Host-yard_a`
     on https; httpOnly, SameSite=Strict, 12 h idle, renewed hourly). It is a NEW admin session for the
     app (the browser keeps its own), recorded with method `admin_app`. It **carries the approving browser
     session's** authenticator and re-confirm times (it does not reset them to now), and its absolute
     expiry is the browser session's (at most 7 days), never later. So a sensitive action in the app asks
     for the authenticator code like it would on the website, and a hand-off can't extend a session.
     `profile` is the admin profile `GET /api/session` returns (`{ id, name, role, permissions, demo,
     photoSrc }`); call `GET /api/session` for the full picture. Audit `admin.signed_in` (method
     `admin_app`) and `admin.app_sign_in`, both with the hand-off id and the source session id.
   - 400 `{ error: { code: "invalid_code" } }`: unknown, used, expired, not an admin code (a shopper/brand
     code from `yard://auth/complete` never works here, nor an admin code at `/api/auth/oauth/app-exchange`),
     the verifier doesn't match (a wrong verifier doesn't spend the code), the approving browser session
     has ended or expired, or the account stopped being an active, non-demo admin. Every refusal is counted
     (`auth.app_exchange_fail.admin`). 403 `csrf` without the headers. 429 when rate limited (30 per IP per
     10 minutes).
   - The session then works on every admin API (`?as=admin` where an endpoint serves several actors). It
     ends like any admin session (sign-out, idle/absolute expiry, MFA reset, password change or reset,
     suspension). Unused codes are deleted when the browser session that approved them ends, and on a
     password change or reset, an MFA reset, a suspension or an account deletion.

## Admin home: `GET /api/admin/overview`

Admin session with permission `abuse.view` (roles owner, trust & safety, support; others get 403
`forbidden`), 120 a minute. The Control Center's own figures (`OverviewStats` in
`src/server/admin/overview-stats.ts`), demo accounts and sample brands left out in production. Money
is integer minor units per currency; days are UTC calendar days, `YYYY-MM-DD`.

```json
{ "accounts": { "total": 120, "today": 2, "last7": 9, "last30": 31 },
  "brands": { "listed": 14, "pendingReview": 3, "total": 19 },
  "products": { "published": 212 },
  "orders": { "total": 480, "last30": 64, "paid30": 58 },
  "sales30": [ { "currency": "NGN", "minor": 1950000 } ],
  "daily": [ { "day": "2026-11-04", "signups": 1, "orders": 2 }, … 30 points … ],
  "salesDaily": [ { "day": "2026-11-04", "currency": "NGN", "minor": 300000 },
                  { "day": "2026-12-03", "currency": "NGN", "minor": 1650000 } ] }
```

- `daily`: exactly 30 points, oldest first, today (UTC) last, zeros included. `signups` counts
  shopper accounts, `orders` every order placed that day.
- `sales30`: paid sales (payment `paid`, `partially_refunded` or `refunded`; the order total) since
  midnight UTC 29 days ago, one entry per currency.
- `salesDaily`: the same sales split by UTC day and currency over `daily`'s 30 days, oldest day
  first, then by currency, one entry per day and currency. **A day without paid sales has no
  entry**: treat it as 0. Per currency the entries add up to `sales30`.
- `salesDaily` was added in December 2026. An older server doesn't send it, so decode it as optional
  and, when it's missing, show only what the other fields give (no per-day sales).

## Bot protection (sign-up, password reset, magic link, brand application)

`POST /api/auth/sign-up`, `/api/auth/password/forgot`, `/api/auth/magic-link`, `/api/studio/apply`,
`/api/studio/onboarding/submit` and, signed out, `/api/feedback` accept three **optional** fields the website adds (src/server/http/human-check.ts):
`turnstileToken` (Cloudflare Turnstile), `hp` (a honeypot the website hides; any value marks a bot) and
`formStartedAt` (ms since epoch, for a minimum fill time). The app sends none of them and keeps working:

- Turnstile is only required for requests from a web browser (they carry `Sec-Fetch-Site` /
  `Sec-Fetch-Mode`). The app's native HTTP client sends neither header, so it is exempt. **Don't add
  `Sec-Fetch-*` headers to the app's requests**, and don't make API calls from a WebView's JavaScript.
- Without the fields the honeypot and fill-time checks pass. The app relies on the per-IP and
  per-email rate limits, the daily sign-up cap per network, email verification and **app
  attestation** (next section) instead.
- A throwaway or test address (mailinator.com, example.com, *.test, …) is refused at sign-up and email
  change: 400 `validation` with `fields.email` = "Use an email address you'll keep. Temporary,
  disposable or test addresses can't be used on Yard." Show it under the email field.

## App attestation (sign-up, password reset, magic link, brand application)

So that a script can't claim to be the app on those endpoints, the apps prove they are the real
Yard app on a real device: Google Play Integrity (Android, standard requests) or Apple App Attest
(iOS). Server: `src/server/app-attest`; owner setup and the mode switch: docs/DEPLOY.md "App
attestation".

**Protected calls:** `POST /api/auth/sign-up`, `/api/auth/password/forgot`, `/api/auth/magic-link`,
`/api/studio/apply` (and `/api/studio/onboarding/submit`), and `/api/feedback` when signed out. Only requests without `Sec-Fetch-*`
headers (the app's native client) are checked; the website's requests never are.

**Endpoints** (all public, rate-limited, same CSRF headers as every other call):

- `GET /api/app/attest/config` → `{ mode: "off"|"monitor"|"enforce", android: { cloudProjectNumber } | null, ios: { environment: "production"|"development" } | null }`.
  A platform is `null` when attestation is off or that platform isn't configured on the server:
  then that app sends no header and does nothing else. Read it once at start (Android warms up the
  Play Integrity token provider with `cloudProjectNumber`) and before a protected call.
- `POST /api/app/attest/challenge { purpose: "request"|"register" }` → `{ challenge, expiresAt }`
  (single use, ~5 minutes, stored hashed) or `{ challenge: null, expiresAt: null }` when off.
  30 a minute per network.
- `POST /api/app/attest/register { keyId, attestation, challenge }` (iOS only, once per install):
  `keyId` from `DCAppAttestService.generateKey`, `attestation` = base64 of `attestKey(keyId,
  clientDataHash: sha256(utf8(challenge)))`, `challenge` from a `register` challenge →
  `{ registered: true }` or `{ registered: false, reason }`. Keep the key id (Keychain) only after
  `registered: true`. 10 a minute per network.

**Binding to one request.** For each protected call, get a `request` challenge, then

```
clientData     = "yard-attest/v1\n" + METHOD + "\n" + path + "\n" + hex(sha256(body bytes)) + "\n" + challenge
clientDataHash = sha256(utf8(clientData))          // 32 bytes
```

`METHOD` upper case, `path` without host or query (`/api/auth/sign-up`), body = the exact JSON bytes
sent (hash of empty bytes for no body), hex lower case.

- Android: `StandardIntegrityTokenProvider.request(requestHash = hex(clientDataHash))`.
- iOS: `DCAppAttestService.generateAssertion(keyId, clientDataHash: clientDataHash)`.

**Header** `X-Yard-Attest` = unpadded base64url of compact JSON:

```json
{ "v": 1, "p": "android", "c": "<challenge>", "t": "<integrity token>" }
{ "v": 1, "p": "ios", "c": "<challenge>", "k": "<key id>", "a": "<base64 assertion>" }
```

**When it can't attest** (no Play Services, an emulator or simulator, App Attest unsupported, a
network error, any exception): send the request **without** the header. Never block the user in the
app; the server's mode decides. Server checks: Android — `PLAY_RECOGNIZED`, our package and signing
certificate, `MEETS_DEVICE_INTEGRITY`, the requestHash, a token under 5 minutes old; iOS — Apple's
root chain, our team and bundle id, the environment, then per request the stored key's signature
over this request and a counter that only goes up (a replayed assertion fails).

**Server modes:** `monitor` (the default) only counts pass / fail / missing (Admin › Health).
`enforce` answers an app request whose attestation fails — or is missing, once both platforms are
configured — with 400 `validation`, `fields.attest` = "Yard couldn't confirm this request came from
the Yard app. Update the app and try again." Show it like any other form error.

## Push notifications

- `POST /api/devices { platform: "android"|"ios", token (≤ 4096), appVersion?, studio? }` → 204. Upsert by token. `studio: true`: the app can open Studio, so this device also gets Studio pushes (see "Studio in the app").
- `DELETE /api/devices { token }` → 204 (only the caller's token). Call it before signing out.
- Both need the app's shopper session, or a brand member's session; 401 without one; 400 on bad input.

Every in-app notification for a shopper (src/server/notify.ts, src/server/email/inapp.ts) is also
pushed after commit to that shopper's Android and iOS devices, in the background (src/server/push):
a slow or failing push never slows or fails the request. Brand pushes go only to devices registered
with `studio: true` (see "Studio in the app › Push for brands"); admin notifications are not pushed.
Optional categories follow the in-app preference.

**Android** gets the FCM message:

```json
{ "token": "…", "notification": { "title": "…", "body": "…" },
  "data": { "url": "/orders/abc", "kind": "<notification category>", "id": "<notification id>" },
  "android": { "priority": "high", "notification": { "channel_id": "yard_updates", "color": "#F5FF00", "tag": "<notification id>" } } }
```

Offers & picks pushes (`kind: "offers"`) use `"priority": "normal"` and `"channel_id": "offers"`
instead. Apps older than mobileYard f0524435 don't create that channel, so Android shows them on the
manifest's default channel.

A token FCM reports as gone (404, UNREGISTERED, INVALID_ARGUMENT) is deleted.

**iOS** gets an APNs alert push sent straight to Apple (no Firebase), to the APNs device token (hex)
the app registered: `POST https://api.push.apple.com/3/device/<token>` (sandbox host with
`APNS_ENV=development`), HTTP/2, `authorization: bearer <ES256 JWT>` (the same key, connection and
token as the Live Activity pushes below), `apns-push-type: alert`, `apns-topic: space.yardstore.app`
(the plain bundle id), `apns-priority: 10`, and `apns-collapse-id: <notification id>` when the id
fits Apple's 64 bytes (a repeat replaces the earlier notification, like Android's `tag`). Body:

```json
{ "aps": { "alert": { "title": "…", "body": "…" }, "sound": "default", "thread-id": "<notification category>" },
  "url": "/orders/abc", "kind": "<notification category>", "id": "<notification id>" }
```

The FCM `data` keys sit at the top level, so the app reads them from `userInfo` when the notification
is tapped (`NotificationsPush.swift` › `handleTap`: `scope == "studio"` → `link` and `brandId`;
otherwise `url`, or `href` when present). `thread-id` groups a kind together in Notification Center.
Title and body are cut to 120 and 240 characters as on Android; a payload that would still be over
Apple's 4 KB has its body (then its title) shortened. A token APNs answers 410, `Unregistered`,
`BadDeviceToken` or `DeviceTokenNotForTopic` is deleted (the app registers its token again on its
next launch). With APNs not configured, iOS pushes are a silent no-op (one boot line). Settings:
docs/DEPLOY.md › iOS pushes: APNs. Code: `src/server/push/apns-core.ts` (`buildAlertPayload`,
`sendAlerts`), `apns.ts`, `apns-shared.ts`, `index.ts`.

### Orders: confirmed, being checked, came late, cancelled, refund sent

Order emails always go out, whatever the notification settings say. Beside them, the shopper gets an in-app notification, and so a push, for these order
events. `category` and push `kind`: **`order_update`** (new). They are transactional like the order
emails: not in notification preferences, always pushed. One per event: the `key` is the order
email's dedupe key, so a replayed payment webhook, a second cancel or the refund sweep never
notifies twice (and a repeat would only replace the earlier notification: same `id`).

| Event | `key` | Title | Body | `href` / `data.url` |
|---|---|---|---|---|
| Payment captured (one per checkout) | `order-confirmation:<checkoutId>` | "Order confirmed ✓" | "₦25,000 from Danfo Studio. We'll tell you when it ships." Several brands: "₦48,000 from 2 brands. We'll tell you as each one ships." | `/you/orders/{orderId}`; several brands: `/you/orders` |
| Payment held for review (docs/BACHS.md) | `payment-review:<paymentId>` | "We've got your payment" | "We're checking it for order YRD-…. You don't need to pay again." | `/you/orders/{orderId}`; several brands: `/you/orders` |
| Payment came in after the order closed, or was sent back by the bank | `payment-late:<paymentId>` | "Your payment of ₦25,000 is being refunded"; sent back: "Your payment of ₦25,000 was sent back" | "It came in after order YRD-… had closed, so nothing will be shipped."; sent back: "Order YRD-… isn't going ahead. It can take a few business days to show." | `/you/orders/{orderId}`; several brands: `/you/orders` |
| Cancelled by the brand, Yard or the system (not the shopper's own cancel) | `order-cancelled:<orderId>` | "Order YRD-…-1 was cancelled" | "Reason: Out of stock in your size." (the reason the email shows, cut at a word to 80 characters); none: "Open your order for the details." | `/you/orders/{orderId}` |
| Refund sent (the provider settled it; one per refund, so a cancelled paid order also gets this) | `order-refund:<refundId>` | "Refund sent: ₦25,000" | "It's on its way back to your card." (`bank account`, `mobile money account` from how they paid, else `payment method`); a lost payment dispute: "Your bank returned it to you through your payment dispute." | `/you/orders/{orderId}` |

Both apps already open `/you/orders/{orderId}` on the order screen and `/you/orders` on the orders
list, and both group `order_update` with the order kinds (`ShopperNotificationKind` in
`NotificationsModels.swift` / `NotificationsModels.kt`; builds before mobileYard 36cb6c8 show it as a
general "Yard" item with the bell icon). Code:
`src/server/orders/order-alerts.ts` (called by `checkout.ts` › `markCheckoutPaid`), `cancel.ts` ›
`cancelOrder`, `refunds.ts` › `settleRefund`; templates `order.*` in `src/server/notify-templates.ts`.

## Offers & picks (promotional pushes)

Promotional pushes and in-app items ("Offers & picks") go only to shoppers who switched them on.
The switch is off for everyone, existing accounts included, until the shopper turns it on.
Code: `src/server/promos/` (rules.ts, outbox.ts, kinds.ts, hooks.ts, picks.ts, index.ts).
Data: the `promo_pushes` outbox and three new `notification_preferences` columns (migration
`0047_offers_promo_pushes`). Everything reads Yard's own database: no paid service, and no new
setting or environment variable.

### Preferences API: `offers`

`GET /api/notifications/preferences?as=shopper` now has `inApp.offers`:

```json
{ "preferences": {
    "email": { "drops": true, "price_drops": true, "back_in_stock": true, "brand_news": true, "marketing": false },
    "inApp": { "drops": true, "price_drops": true, "back_in_stock": true, "brand_news": true, "offers": false } } }
```

`PATCH /api/notifications/preferences?as=shopper` (the route is PATCH, not PUT) takes it, with an
optional `offersSource`, and answers with the same `{ "preferences": … }`:

```json
{ "inApp": { "offers": true }, "offersSource": "prompt" }
```

- Every key is optional, and a key that isn't sent keeps its stored value. A body without `offers`
  (every app version shipped so far) never switches it off and never gets a 400. The apps already
  ignore keys they don't know in the GET answer.
- `offersSource`: `"settings"` (the switch in the app's settings), `"prompt"` (an in-app ask, e.g.
  after a first order), or `"web"`. Without it, the server uses `"web"` for a request from a browser
  page and `"settings"` otherwise. Any other value is a 400 `validation`.
- Switching `offers` on stores when and from where (`offers_consent_at`, `offers_consent_source`).
  Sending it on again while it is on keeps the first record. Switching it off clears both. A check
  constraint keeps the three columns consistent.
- `offers` is in-app and push only: there's no `email.offers`. News by email stays `email.marketing`.
- The website's notification settings (Your World › Settings › Notifications › From Yard) has the
  switch "Offers & picks": "Picks, reminders and offers from Yard and the brands you follow. Up to
  one a day, never at night. Turn off any time."
- **The apps** (mobileYard f0524435) have the same switch (off by default, `offersSource:
  "settings"`) and ask once after a shopper's second follow (`offersSource: "prompt"`), as Apple's
  guideline 4.5.4 requires: an explicit opt-in with a way to opt out in the app. On Android, promos
  arrive on their own "Offers & picks" channel (`channel_id: "offers"`, low importance), so a shopper
  can silence them without losing order updates.

### What a shopper receives

Each promo is an ordinary shopper notification in category **`offers`**, sent through the usual push
path on both platforms (FCM `data.kind` / APNs `kind` and `thread-id` = `"offers"`) and listed in the
in-app Notifications. It uses its own category, not `brand_news` or `drops`, because the shopper's
`offers` switch governs it. `queuePush(…, "offers")` checks that switch again right before delivery,
and the apps and the website can group and label it ("Offers & picks"). The shipped apps show an
unknown category under their general label, so nothing breaks before they add it. The notification's
`href`, which is also the push `url`, is the path in the table below.

### The rules (rules.ts)

- **Opt-in:** only shoppers with `offers` on and an account in order (not suspended, erased or being
  erased). Checked when a promo is queued and again when it is sent. Turned off in between means
  skipped (`opted_out`).
- **Caps:** at most 1 promo per rolling 24 hours and 3 per rolling 7 days, whatever the kind, admin
  campaigns included. A promo over a cap is skipped with the cap as its reason (`cap_24h`, `cap_7d`).
  It is not kept for later.
- **Quiet hours:** never between 22:00 and 08:00 Africa/Lagos. A promo that falls due at night waits
  until 08:00 that morning, or the next morning when queued before midnight.
- **Stale:** a promo still unsent 24 hours after it was due is skipped (`stale`).
- **No stacking:** a promo waits while the shopper got any other notification in the last minute,
  and goes out with the next tick.
- **Priority:** when several are due for one shopper, the first in this order goes and the cap skips
  the rest: saved low stock, drop announced, cart reminder, weekly picks, new from follows, charts,
  come back, campaign.
- **Honest copy:** right before sending, each kind re-checks its claim against fresh data (stock,
  drop state, the cart, counts, chart rank) and rebuilds the title and body from it. When the claim
  no longer holds, the promo is skipped (`no_longer_true`).
- **Once only:** `(user, dedupe_key)` is unique, so a promo is never queued twice. Each kind adds
  its own "once per" rule (below).
- **The tick:** every 5 minutes (`promos.tick`) it sends what is due. It writes the in-app
  notification (event key `promo:<promo id>`, category `offers`) and pushes it after commit.

### The seven kinds

| Kind | Trigger (file:function) | When | Who | Once per | `url` |
|---|---|---|---|---|---|
| `new_from_follows` | `kinds.ts:queueNewFromFollows` via `index.ts:runDailyPromos` | Daily 18:00 Lagos (job `promos.daily`, every 10 min, runs once in 18:00–21:00) | Followers of brands that published pieces in the last 24 h, with "New products and collections" on | Lagos day | `/brands/<handle>` for one brand, else `/` |
| `drop_announced` | `hooks.ts:promoDropScheduled` ← `drops/service.ts:scheduleDrop` → `kinds.ts:queueDropAnnounced` | When a brand schedules a drop with a future start (after commit) | Followers with "Drops" on who haven't set a reminder for it | Drop | `/drops/<slug>` |
| `saved_low_stock` | `hooks.ts:promoStockFell` ← `catalog/stock.ts:commitHold` (a sale), `adjustStock` and `bulkSetStock` (a lowering edit) → `kinds.ts:queueSavedLowStock` | After the sale or edit commits | Shoppers who saved the piece, when its sizes have 1–3 left in all | Product per 7 days | `/products/<slug>` |
| `cart_reminder` | `kinds.ts:queueCartReminders` (job `promos.cartReminders`) | Hourly | Signed-in carts last changed 24–48 h ago, with no order placed since | Cart, as it was left | `/bag` |
| `weekly_picks` | `kinds.ts:queueWeeklyPicks` via `index.ts:runDailyPromos` | Fridays 18:00 Lagos | Shoppers with at least 5 matching pieces from the last 7 days; their city in the copy when known | ISO week | `/` |
| `come_back` | `kinds.ts:queueComeBack` via `index.ts:runDailyPromos` | Daily 12:00 Lagos | Away 14+ days (no session, app launch or view) with 5+ new pieces since | 30 days | `/` |
| `charts` | `hooks.ts:promoChartsClosed` ← `charts/index.ts:closeEditions` → `kinds.ts:queueChartPromos` | When the weekly City chart edition that closes the week (Sunday's) closes, at 00:00 UTC Monday, so the push goes out at 08:00 Monday Lagos | Followers of brands ranked #1–#3 on their city's board, told about their best-ranked one | ISO week | `/charts?chart=city&period=weekly&city=<slug>` |
| `campaign` | `outbox.ts:queuePromo` | Admin, now or at `sendAfter` | The ids given, who have offers on | Its `dedupeKey` | Given (a Yard path) |

Copy examples: "Lagos Loom added 3 new pieces" · "Lagos Loom announced a drop: Fri 7pm" · "Only 2
left: Agbada Tee" · "Still thinking? Your cart is waiting" · "Fresh this week in Lagos: 7 new pieces
for you" · "12 new pieces since your last visit" · "Lagos Loom is #2 on Lagos Charts this week". All
are built in `copy.ts` from names, counts and times; none is free text.

**Weekly picks** count new pieces from a brand the shopper follows, in the category of a piece they
saved or viewed in the last 30 days, in a category or from a brand their likes point to (see
**Activity and personal picks**), or from a brand in their city; never a piece they marked "Not for
me". What they viewed is read from their activity, not from the charts' rows, so "Clear my activity"
clears it here too. The city comes from their last order's or checkout's ship-to city, else the city on their
account. With Personal picks off, only followed brands and the city count. `picks.ts:picksFor` is the
seam: how a pick is chosen can change there and nothing else does.

### Admin campaigns

```ts
queuePromo(input: { userIds: string[]; kind?: PromoKind /* default "campaign" */; dedupeKey: string; title: string; body: string; url: string; sendAfter?: Date; now?: Date }): Promise<{ queued: number }>
```

It queues one row per shopper who has offers on and an account in order, under the same rules as
every kind: the caps (a campaign counts toward the 1 a day and 3 a week), quiet hours (`sendAfter`
is moved out of them) and the stale rule. `url` must be a Yard path (`/…`), or the call throws.
Re-running it with the same `dedupeKey` (e.g. `campaign:<id>`) queues nobody twice.

**Admin › Push campaigns** (`/admin/campaigns`, composer `/admin/campaigns/compose?id=`) is the
screen on top of it, built like Admin › Newsletter (docs/NEWSLETTER.md): same permission
(`comms.newsletter`: Owner and Ads operations), list/composer/panel components, autosave with a
`revision`, idempotency keys, confirmed counts and audit. Code: `src/lib/campaigns.ts` (limits, words,
checks; pure), `src/server/promos/campaigns.ts` (service), `src/components/admin/campaigns/`,
`src/app/api/admin/campaigns/`. Test: `src/server/promos/campaigns.test.ts`.
The same page holds the marketplace's **Offer strip** editor, under the list (## Offer strip).

- **Compose:** a title (3–50 characters), a message (3–140) and the path it opens (a Yard path, the
  same `isSameOriginPath` check as the outbox: `https://…`, `//…` and anything without a leading `/`
  are refused). A live lock-screen preview shows the push as it will read. The words are free text and
  are **not** re-checked at send time like the other kinds, so the composer and the server refuse
  prices, discounts and stock claims ("₦5,000", "20% off", "free delivery", "only 3 left", "back in
  stock", …): a campaign can only say what stays true.
- **Audience:** everyone with Offers & picks on, or those in one city, with the live count. The city
  is the one weekly picks use (`picks.ts:userCities`): the ship-to city of the shopper's newest order,
  else of their newest checkout, else the city on their account, matched against the gazetteer
  (`src/lib/around/gazetteer.ts`) by exact name, alias or neighbourhood ("Ikeja" and "Lekki Phase 1"
  are Lagos). A shopper whose city Yard doesn't know is in no city audience. The picker lists the
  cities opted-in shoppers are in, with counts.
- **Send me a test:** the push, marked `[Test]`, straight to the admin's own devices (`push_devices`
  of their account): no outbox row, no cap, quiet hours or in-app item. A retry with the same key
  sends nothing. Admin sessions can't register a device today (`/api/devices` takes shopper and
  brand sessions), so it usually reports "no devices": the screen says so instead of pretending.
- **Send now / Schedule:** both re-count the audience and refuse (409) when it no longer matches the
  count the admin confirmed. Now queues it through `queuePromo` (`dedupeKey: campaign:<id>`,
  `sendAfter`: now) and the 5-minute tick sends it, at most 2,000 shoppers a tick, from 08:00 Lagos
  when it is night. Schedule (5 minutes to 60 days ahead) stores `send_at`. At night the screen warns
  that quiet hours hold it until 08:00.
- **Pickup:** the promo tick (`promos.tick`, `index.ts:runTick`) first queues every scheduled
  campaign whose `send_at` has come (`sendAfter = send_at`, the audience frozen then), sends, then
  marks campaigns `sent` once none of their rows is waiting and copies the sent, skipped and
  skipped-by-reason numbers onto the campaign. No new job or service. A scheduled campaign more than
  24 hours overdue (nothing ran) is cancelled (`campaign.missed`), not sent a day late.
- **Cancel:** only a scheduled campaign, before it is queued; final. "Copy to a new draft" starts a
  new one with the same words. Once queued, a campaign can't be stopped: the caps still apply.
- **Statuses:** `draft` → `scheduled` → `sending` → `sent`, or `scheduled` → `cancelled`.
- **Audit:** `campaign.created`, `campaign.deleted`, `campaign.test_sent`, `campaign.sent_now`,
  `campaign.scheduled`, `campaign.cancelled` (admin); `campaign.queued`, `campaign.finished`,
  `campaign.missed` (system "Push campaigns"). Meta holds the title, path, audience and counts.
  Autosaves aren't audited (the draft records who edited it last).

| Route (`comms.newsletter`) | |
|---|---|
| `GET/POST /api/admin/campaigns` | list (newest 200, counts by status) / new draft (empty, or with `{ title, body, url, audience, city }`) |
| `GET/PATCH/DELETE /api/admin/campaigns/{id}` | read / autosave a draft (with `revision`) / delete a draft |
| `POST …/{id}/test` `{ idempotencyKey }` | test to me (10/h) → `{ devices, delivered, created }` |
| `POST …/{id}/send` `{ when: "now"\|"later", at?, expectedCount, confirmed: { audience, city }, idempotencyKey }` | send now or schedule (20/h) |
| `POST …/{id}/cancel` | cancel a scheduled campaign |
| `GET /api/admin/campaigns/audience?audience=opted_in\|city&city=<slug>` | `{ count }` now |
| `GET /api/admin/campaigns/cities` | `{ cities: [{ slug, name, count }], total }` |

### Data

`promo_pushes (id, user_id, kind, dedupe_key, title, body, url, subject jsonb, created_at,
send_after, expires_at, sent_at, skipped_at, skipped_reason)`, unique `(user_id, dedupe_key)`.
`subject` holds what the send-time re-check reads (ids, windows), never copy. Skip reasons:
`stale`, `opted_out`, `account`, `cap_24h`, `cap_7d`, `no_longer_true`. Account erasure deletes
a shopper's rows (`promos` erasure hook), and their preferences go with the email module's hook.

`promo_campaigns` (migration `0048_promo_campaigns`): `id, status, title, body, url, audience
(opted_in | city), city (gazetteer slug), revision, send_at, send_key, confirmed_count, test_key,
queued_count, queued_at, finished_at, cancelled_at, sent_count, skipped_count, skipped_reasons,
created_by, updated_by (+ names), sent_by_name, created_at, updated_at`. Checks keep `send_at` set
exactly when not a draft and `queued_count` set exactly when sending or sent.

**Retention:** the daily job (`promos.daily`, once between 03:00 and 06:00 Lagos) deletes
`promo_pushes` rows more than 90 days old that were sent or skipped (`outbox.ts:purgeOldPromos`, 5,000
a statement), never one still waiting. A finished campaign keeps its numbers on `promo_campaigns`.

## Offer strip

One thin line at the very top of the marketplace that tells people about a current special offer,
with a link and a dismiss button. The first one, seeded by migration `0053_offer_strip`: **"Your
first 3 months on us."** · **Start selling now** → `/sell`, for people who don't sell yet, no end
date. Admins change it in **Admin › Push campaigns › Offer strip** (`/admin/campaigns#offer-strip`).
It only shows words an admin typed: nothing about it changes prices, fees or commission.

```
GET /api/announcement   public, no session; 120 a minute per IP
Cache-Control: public, max-age=60, stale-while-revalidate=300
200 { "announcement": null }
200 { "announcement": { "id": "ann_…", "message": "Your first 3 months on us.", "linkLabel": "Start selling now",
                        "linkPath": "/sell", "audience": "non_sellers", "endsAt": null } }
```

- `id` is opaque and **changes on every save**. `message` 1–120 characters, one line. `linkLabel`
  (≤ 24) and `linkPath` are both set or both null. `linkPath` is a path on Yard: it starts with `/`,
  never `//`, no scheme, no spaces or backslashes. `endsAt` is ISO 8601 or null.
- `audience`: `everyone`, or `non_sellers`: hide it for a signed-in person who already sells, i.e.
  `GET /api/session` has a `brand` session with role `owner`/`admin`, or `shopper.brands` has a brand
  with role `owner`/`admin` (`src/lib/announcement.ts:sellsOnYard`). Unknown or signed out: show it.
- The route never returns a strip that is off or past its `endsAt`. Clients also hide it once
  `endsAt` passes while the screen is open.
- **Clients:** ignore fields they don't know. A non-200, network error or unreadable body means no
  strip, never an error on screen. The × ("Dismiss offer") stores the dismissed `id` on the device; a
  strip whose `id` differs shows again. The link opens `linkPath` (on the web, a normal navigation;
  the apps open their own screen for the path, or the website).
- **Web:** `src/components/market/offer-strip.tsx`, rendered by `(market)/layout.tsx` above the
  floating header, in the page's flow, so it scrolls away and never covers the header or content
  (the header sits under it by `--offer-top` while it is in view). Not on checkout, Around, the inbox,
  `/app-view`, Studio or Admin (`focused-chrome.tsx:chromeFor` › `offer`). The browser reads it from
  `GET /api/announcement` like the apps (`fetch` cache `default`, so the 60 s above holds), never the
  server while it renders the page: the shell stays static, which routes with `ensureStatic` need to
  build. Until the read answers, the shell keeps the strip's room (`OfferStripReserve`), so it lands
  without moving the page. The room is hidden before the first paint when this browser's last load
  had no strip, or the strip it last saw is one it dismissed or a `non_sellers` strip and the browser
  last belonged to a seller. A failed read shows no strip. One line at every width down to 320 px:
  the message is cut short first, the link words only once the message is gone. Marked
  `data-nosnippet`, so search engines never use the promo as a page's snippet.

**Editing** (`comms.newsletter`: Owner and Ads operations, like Push campaigns): on/off, message,
link words, link path, who sees it (Everyone / People who don't sell yet), an optional end time, a
live preview (wide and at 390 px), Save. Every save that changes something writes a **new version**
(a new row and id), audited as `announcement.turned_on`, `announcement.updated` or
`announcement.turned_off` with the before and after in `meta`. Only the newest version counts: when
it is off or has ended there is no strip (an older one never comes back). A save on top of a version
the editor didn't load is refused (409). The marketplace reads the newest version through a 30-second
in-process cache that a save clears, then the 60-second HTTP cache above, so a change is live within
about a minute.

| Route (`comms.newsletter`) | |
|---|---|
| `GET /api/admin/announcement` | `{ announcement: { id, enabled, message, linkLabel, linkPath, audience, endsAt, state: "live"\|"off"\|"ended", createdAt, createdByName } \| null }` |
| `PUT /api/admin/announcement` `{ enabled, message, linkLabel, linkPath, audience, endsAt, expectedId }` | save (60/h) → `{ announcement, changed }`; 400 with field messages, 409 when `expectedId` isn't the newest |

Code: `src/lib/announcement.ts` (rules and words; pure), `src/lib/api/contracts/announcement.ts`,
`src/server/announcement/`, `src/app/api/announcement/`, `src/app/api/admin/announcement/`,
`src/components/admin/campaigns/offer-strip-editor.tsx`. Table `announcements (id, seq, enabled,
message, link_label, link_path, audience, ends_at, created_by, created_by_name, created_at)`, one row
per version, newest = highest `seq`; checks repeat the length, pair and path rules. Test:
`src/server/announcement/announcement.test.ts`.

## Live Activity push (iOS)

The order-tracking Live Activity (ios/Docs/live-activity.md) is updated by APNs `liveactivity`
pushes sent straight to Apple (not FCM), so the Lock Screen and Dynamic Island change while the app
is closed. The app keeps updating it itself whenever it refreshes the order.

**Tokens (shopper session; JSON + CSRF like every write):**

- `POST /api/orders/{id}/live-activity { token, timeZone?, appVersion? }` → 204. `token`: the
  activity's ActivityKit push token as hex (`pushTokenUpdates`); `timeZone`: `TimeZone.current.identifier`
  (the ETA is 20:00 on the phone's clock, as the app computes it). Own orders only: another shopper's
  order, or an unknown or malformed id, is 404. Upsert by token; a rotated token is just POSTed again
  (and the old one DELETEd). At most 5 phones per order. Rate limit 30 per 10 minutes.
- `DELETE /api/orders/{id}/live-activity { token }` → 204, when the activity ends on the phone.
- `POST /api/live-activity/push-to-start { token, timeZone?, appVersion? }` → 204 (iOS 17.2+,
  `Activity<…>.pushToStartTokenUpdates`); `DELETE` the same path `{ token }` → 204 before signing out.

**When the server pushes:** after any change to an order's delivery (a brand's shipment update, the
courier webhook or hourly poll, a cancellation, a return, delivery, the hourly late check) it works out
the activity state exactly as `LiveActivityOrder.make(...)` does (port: `src/server/push/live-activity-state.ts`,
parity cases in its test and in `ios/YardTests/LiveActivityOrderTests.swift`) and sends it to that
order's tokens when it changed. Shipped / in transit / arriving soon / out for delivery → `update`
(priority 10 on a new step, else 5); delivered → `end` with `dismissal-date` 2 hours later;
cancelled or returned → `end`, dismissed at once. The token of an ended activity is deleted, and so
is one APNs answers 410 or `BadDeviceToken` / `DeviceTokenNotForTopic`. Hourly, running activities
are refreshed (progress, "Arriving soon", `stale-date`) when something moved or the last push is 6
hours old. An order's **first** shipment with no activity running starts one through the shopper's
push-to-start tokens (`event: start`, with an alert "<Brand> shipped your order").

**Request:** `POST https://api.push.apple.com/3/device/<token>` (sandbox host with
`APNS_ENV=development`), HTTP/2, `authorization: bearer <ES256 JWT, reused 50 minutes>`,
`apns-push-type: liveactivity`, `apns-topic: space.yardstore.app.push-type.liveactivity`,
`apns-priority: 10|5`. Body:

```json
{ "aps": { "timestamp": 1795262400, "event": "update",
  "content-state": { "step": "outForDelivery", "etaDate": 817070400, "progress": 0.86, "statusLine": "Out for delivery in London" },
  "stale-date": 1795291200, "relevance-score": 100 } }
```

`content-state` is `YardOrderActivityAttributes.ContentState` as Swift's synthesized `Codable` reads
it: keys `step` (`packed`, `shipped`, `outForDelivery`, `arrivingSoon`, `delivered`), `etaDate`
(omitted when unknown), `progress` (0…1), `statusLine`. ActivityKit decodes it with the default
strategies, so `etaDate` is a **Date's default encoding: seconds since 2001-01-01** (Unix − 978307200;
`817070400` is 2026-11-22 20:00 UTC). `timestamp`, `stale-date` and `dismissal-date` are Unix seconds
(APNs). Settings: docs/DEPLOY.md › iOS pushes: APNs. Code: `src/server/push/apns-core.ts`,
`apns.ts`, `live-activity*.ts`; table `live_activity_tokens` (migration `0038_live_activity_tokens`).

## Shop: price filter

`GET /api/catalog/products` (public, no session needed; 120 a minute per IP; cached 30 s) filters by price
alongside its other filters (`brand`, `category`, `subcategory`, `collection`, `tag`, `drop`, `ids`,
`inStock=1`, `sort=new|fresh|price_asc|price_desc|title` (`fresh`: see "For You feed" below),
`limit` 1–60, `offset` 0–5000):

| Param | Value | Notes |
|---|---|---|
| `minPrice` | decimal, major units, `0`–`1000000000` | e.g. `10000` (₦10,000), `49.99`; at most the currency's minor digits (none for JPY/KRW) |
| `maxPrice` | same | must be ≥ `minPrice` |
| `cur` | `NGN` (default), `USD`, `GBP`, `EUR`, `GHS`, `KES`, `ZAR`, `JPY`, `KRW`, `MXN` | currency of `minPrice`/`maxPrice` and of `priceRange`; case-insensitive |

- Both ends are **included**. A product matches when its price (`priceMinor` in its own
  `currency`, the price its card shows) converted to `cur` at Yard's reference rates is within the
  range. The bounds are converted to each catalogue currency (lower rounded up, upper down), so a
  mixed-currency catalogue filters correctly. A product in a currency Yard doesn't list never
  matches a price filter.
- `total` and `nextOffset` count what the price filter keeps (the "N pieces" line).
- Errors: 400 `validation` with `fields.minPrice` / `fields.maxPrice` / `fields.cur` for a negative,
  malformed or over-precise amount, `maxPrice` below `minPrice`, an unknown currency, or a parameter
  sent twice.

Response (the existing shape plus `priceRange`):

```json
{ "products": [PublicProductDto & { "brand": { … } }],
  "total": 37,
  "nextOffset": 24 | null,
  "priceRange": { "currency": "NGN",
                  "minMinor": 1511602, "maxMinor": 79304348,
                  "min": 15116, "max": 793044 } | null }
```

- `priceRange` is the lowest and highest price, in `cur`, of everything the **other** filters match
  (the price filter is left out, so a slider keeps its full track while a range is set). `minMinor`
  / `maxMinor` are minor units at the reference rates; `min` / `max` are whole major units containing
  them (min rounded down, max up): use them as the slider's bounds and send what the shopper picks
  back as `minPrice` / `maxPrice`. It is `null` when nothing matches, and for an `ids=` lookup.
- Quick ranges on the website, for the same look in the app: in NGN **Under ₦10K** (`maxPrice=10000`),
  **₦10K–₦25K**, **₦25K–₦50K**, **₦50K+** (`minPrice=50000`). In another currency the same naira
  edges are converted and rounded to a round number (USD: under $6, $6–$15, $15–$30, $30+);
  `src/lib/price-filter.ts` `pricePresets()` is the rule.
- Show amounts in the shopper's currency and send that as `cur`. Prices themselves stay in each
  product's currency; checkout charges the brand's price.
- Website links: `/shop?minPrice=10000&maxPrice=25000` (and `&cur=USD` when not naira) open the shop
  with the filter set; category pages and searches take the same parameters.

## For You feed: `sort=fresh`

The same `GET /api/catalog/products` (filters, `limit`/`offset` and response as above) with
`sort=fresh` lists the newest pieces near the top, reshuffled by `seed`, so the feed changes on every
refresh instead of showing everyone the same newest-first list (`sort=new`). Send the shopper's
"What do you shop for?" picks with it and the feed leads with them (see **Picks** below).

| Param | Value | Notes |
|---|---|---|
| `sort` | `fresh` | |
| `seed` | whole number `0`–`2147483647`, optional | Pick a new random one each time the feed loads or is pulled to refresh, and keep it for that feed's next pages. Without it: today's seed (UTC day), the same order for everyone all day. Only `sort=fresh` reads it; other sorts ignore it. |
| `interests` | comma list of category slugs, optional, at most 12 | The shopper's category picks, e.g. `fashion,art-design`: `fashion`, `streetwear`, `sneakers`, `accessories`, `beauty`, `technology`, `art-design`, `jewelry`, `home-lifestyle`, `creative`. |
| `looks` | comma list, optional, at most 7 | The shopper's looks: `minimalist`, `vintage`, `avant-garde`, `streetwear`, `contemporary`, `luxury`, `experimental`. **Accepted but not used yet**: no product or brand records a look on the server, so it doesn't change the order. Send it anyway; the feed will use it once looks are recorded, with no app change. |

```
GET /api/catalog/products?sort=fresh&seed=1739120&limit=24
GET /api/catalog/products?sort=fresh&seed=1739120&limit=24&offset=24    (nextOffset of page 1)
GET /api/catalog/products?sort=fresh&seed=1739120&limit=24&interests=fashion,art-design&looks=streetwear,vintage
```

**Picks.** `interests` and `looks` are never a reason for a 400: slugs are trimmed and lower-cased,
unknown, misspelt or empty ones are dropped, duplicates count once, past the limit they're ignored
(a repeated `interests=` is merged in). So an older app that sends nothing, or a newer one that
sends a slug this server doesn't know, gets 200. Only `sort=fresh` reads them; other sorts ignore
them. Send the same picks on every page of a feed (they're part of the order, like the seed).

**Follows.** When the request carries the shopper's session cookie (`yard_s`, as every signed-in
call does), the brands they follow count as picks too (their 500 newest follows). Signed out, the
params alone personalise the feed; the route stays public either way, and a missing, expired or
invalid cookie is simply signed out (never a 401).

- **Order.** Pieces a shopper can buy first (as with every sort), then by
  `0.55 · exp(−ageDays / 4) + 0.45 · h(id, seed)`, highest first, ties by id. `ageDays` runs from
  when the piece was listed (`publishedAt`, else `createdAt`) to the start of the current UTC day;
  `h` is a hash of the product id and the seed, spread evenly over 0–1. So pieces from the last few
  days usually lead (one listed today always ranks above everything over about a week old), and
  older pieces still reach the first page, a different few each refresh.
- **Order with picks.** A piece *matches* when its category is one of `interests` or its brand is
  one the shopper follows. Matching pieces and the rest each keep the order above (a piece matching
  both ways gets `+0.2` on its side, so a followed brand's piece in a picked category comes first),
  and are then interleaved **3 to 1**: in every block of four places three go to the picks and one
  to the freshest piece outside them, at a seeded spot (2nd, 3rd or 4th of the block; the 1st is
  always a pick). So while enough pieces match, exactly 18 of a 24-piece page are picks and 6 are
  discovery, mostly pieces from the last few days; a piece listed today in a picked category comes
  within the first few places; if fewer match, all of them are on page 1 (3 of every 4 of its first
  places until they run out). Pieces a shopper can buy
  still come before sold-out ones, each group interleaved on its own. No picks and no follows (or
  only unknown slugs, or only `looks`): exactly the order above. The formula and its tuning are in
  `src/server/catalog/fresh-sql.ts`.
- **Order with likes.** When Yard knows what this person likes from what they did (see **Activity and
  personal picks**), signed in or by the app's `yard_anon` cookie, the same 3 to 1 shape holds, and
  the picks' side goes by what they like most instead of by date alone: the categories, brands and
  prices of pieces they bought, put in the bag, saved, shared or looked at. Pieces they bought come
  after the rest, a brand takes at most 3 of any 12 places while another has a piece left, and a
  piece marked "Not for me" is left out. The first 1,000 pieces of a feed are
  put in this order; past them the order above goes on. Nothing known, or Personal picks off:
  exactly the orders above. No new parameter, and nothing new in the answer.
- **Paging.** One seed (with the same picks) is one fixed order for the whole UTC day: page with
  `offset` / `nextOffset` as usual, with no duplicates or gaps. A different seed gives a different
  order. What the server knows about the person is held for each seed from its first page (for an
  hour after its last use), so a feed doesn't move under them while they look at pieces; a refresh
  with a new seed picks up what is new. A piece marked "Not for me" mid-feed is simply missing from
  its page (so a page can hold fewer than `limit`; go on with `nextOffset`, never stop at a short
  page), and `total` counts it until a new seed. As with every sort, a piece listed, sold out or removed between two pages can shift it (so
  can following or unfollowing a brand mid-feed); at 00:00 UTC ages move on a day, so a feed kept
  open overnight should start again (new seed, `offset=0`) on refresh.
- **Caching.** Every `sort=fresh` answer says `Vary: Cookie`, and one to a request with a session
  or `yard_anon` cookie is `Cache-Control: private, no-store`: no cache ever serves one shopper's feed
  to another, and a page asked for again after "Not for me", the Personal picks switch or "Clear my
  activity" is always worked out again. Personalised pages are never kept in the server's memo.
- Any random seed will do (for example `Random.nextInt(Int.MAX_VALUE)`); it needn't be unique per
  shopper. Combine it with any filter (`category`, `brand`, `collection`, `inStock=1`,
  `minPrice`/`maxPrice`, …); within a filter the order is the same seed's order. `total`,
  `nextOffset` and `priceRange` are as for any sort.
- Errors: 400 `validation` with `fields.seed` for a seed that isn't a plain whole number in range
  (negative, decimal, `1e3`, over 2147483647), and `fields.sort` for an unknown sort. Never for
  `interests` or `looks`.

## Activity and personal picks

What people do on Yard chooses what they see first: the For You feed, the home page's product row,
"You might also like" and weekly picks (`src/server/activity`). It stays in Yard's own database, is
kept for 180 days, goes with the account, and can be switched off or cleared by the person. Charts
don't use it: they count `POST /api/signals` as before, so keep sending that too.

### `POST /api/activity`

```json
{ "events": [
  { "kind": "product_view", "productId": "p_1", "seconds": 14, "source": "for_you", "at": "2026-12-23T16:20:05Z" },
  { "kind": "seen", "productId": "p_2", "source": "for_you" },
  { "kind": "search", "query": "silver ring", "results": 12 }
] }
```

→ `204`, always and at once. The body is at most **50 events** and **16 KB**. An event the server
doesn't know or can't use (a new kind, an unpublished or unknown piece, a missing id, an unknown
`source`) is skipped or read without that field; it never costs the rest of the batch. Only a body
that isn't JSON (400), is over 16 KB (413) or comes without the app's usual `Origin` header (403)
is refused: drop that batch, don't resend it.

| Field | For | Notes |
|---|---|---|
| `kind` | all | `product_view`, `seen`, `search`, `share`, `more_like_this`, `not_for_me`, `undo_not_for_me` |
| `productId` | all but `search` | `share` takes a `brandId` instead for a brand's page |
| `seconds` | `product_view` | Seconds the piece's screen was in front so far, capped at 600. Send it when the screen is left (or the app goes to the background); sending again with a larger number within 30 minutes makes it the same view, longer. 8 s or more counts as a proper look |
| `query` | `search` | What was typed, when the search is made (not on every letter). Kept in lower case, at most 80 characters |
| `results` | `search` | How many pieces it found, optional |
| `categorySlug` | `search` | The category searched in, optional |
| `source` | all, optional | `home`, `for_you`, `search`, `shop`, `category`, `brand`, `collection`, `drop`, `product`, `saved`, `link`: where the person was (for a view: where they came from) |
| `at` | all, optional | ISO 8601. Believed up to 48 hours back, so an app that was offline can send later; left out or older: now |

- `seen`: at least half of the piece was on screen for a second or more, and it wasn't opened. Once
  per piece and visit to a screen is enough.
- `not_for_me` takes the piece out of the person's feed for good, from the next request on (the same
  seed and page included), and shows its brand and category a little less. `undo_not_for_me` (or `more_like_this`) brings it back.
- **Never send** saves, follows, bag adds, checkouts or purchases: the server records them where they
  happen, so the existing calls already count. All but purchases are one row per person, piece (or brand)
  and UTC day, with the time of the last.
- **Who.** The signed-in shopper, else the `yard_anon` cookie, which the server sets on the first
  answer (as for `/api/signals`); keep it in the cookie jar like any other. At sign-in, what the
  device did signed out joins the account, once.
- **Not stored:** anything from an admin, a demo account or a bot; a member's own brand; anyone with
  Personal picks off; an account that is suspended or deleted. Bag adds and saves the server records
  itself follow the same rules.
- **Limits.** Over any of them it is still 204 and nothing is stored. A person: 30 batches a minute and
  1,500 events a day, with 300 more a day for `more_like_this`, `not_for_me` and `undo_not_for_me`. An
  address (an IPv4 address or an IPv6 /64): 300 batches a minute and 10,000 new rows a day (signed in and
  signed out counted apart). Everyone: 3,000 batches a minute, and 400,000 new rows a day from signed-out
  browsers together, their bag adds included. What repeats something already stored adds no row. Signed out,
  the three opinion kinds are counted apart from the rest: 10,000 a day for an address, 40,000 for everyone.
  Two batches are stored at a time and 100 wait (20 from one address), so bags and checkouts never queue
  behind them. The server logs it when a limit people share is reached. Of one batch, the last 5 `search`
  and the last 5 `share` events are kept. `seen` is one row per person, piece and UTC day, however often
  and however late it is sent. Send in batches (every 10 s or so, and when the app goes to the background).
- **Device.** The app is told from its own networking's user agent (`CFNetwork … Darwin`,
  `okhttp/…`). A build that sets another `User-Agent` should send `X-Yard-App: ios` or `android`.

### `GET` / `PATCH /api/activity/settings` (shopper session)

`{ "personalPicks": true }`, on for everyone until they switch it off. `PATCH` takes the same body and
answers with it. Off: nothing new is stored, and the feed is the plain order (their `interests` and
follows still lead it). What was stored stays until cleared, so switching back on picks up where it
was. 401 signed out; 400 for any other body. In the app's settings: **Personal picks**, "Use what I
look at and save to choose what I see."

### `DELETE /api/activity`

"Clear my activity": deletes everything kept about the signed-in shopper and this device's
`yard_anon` id → `{ "ok": true }`. No body. Works signed out too (the device's own). Saved pieces, follows,
the bag, orders and the charts' own counts are not touched. Ask once before sending it ("Clear what
you've looked at and searched for from your picks? This can't be undone."). After it, empty the app's own
"recently viewed" list if it keeps one, and refresh the feed with a new seed.

### Checkout and seller-setup steps from the apps: `POST /api/funnel`

`{ "flow": "checkout", "kind": "step", "name": "bag", "path": "/bag" }` → `204`. The same body as the
website's, as `application/json` with the usual headers; the monthly report and its CSV count the apps as
`iphone_app` and `android_app`. Send a step when its screen shows, once per run through the flow.

- `checkout` steps, in order: `bag`, `sign_in`, `contact`, `address`, `shipping`, `payment`, `review`.
- `seller_setup` steps: `account`, `brand`, `storefront`, `business`, `product`, `payments`, `publish`,
  `submitted`.
- `kind: "error"` takes the names in `src/lib/funnel.ts` and an optional `detail`: a short code
  (`http_409`, `offline`), never the message or anything the person typed. Unlike `/api/activity`, an
  unknown `flow` or `name` is a 400.

### How likes are worked out

`src/server/activity/likes.ts` holds the numbers and its tests: points for each thing done, halving
every 21 days, for the piece's category, brand and price band. They are worked out a second or so after
something happens (a one-minute job catches what a restart missed) into one `person_likes` row, so a
page only ever reads that row. Tables: `activity_events`, `person_likes`, `hidden_pieces` and
`users.personal_picks` (migrations 0054 and 0056).

"You might also like" shows pieces of other brands liked together with this one: saved, put in the bag or
bought, which only the server records. At least five accounts must like both, or three when two of them
bought it; each account active, a week old or more and with Personal picks on. So nobody's own choices can be
told from it, and a seller's spare accounts can't put a piece on a rival's page. The page shows the last
known answer and never waits: a missing one, or one over ten minutes old, is worked out in the background
(`index.ts:alsoLiked`), and the category's newest pieces fill the row until then. The line under the title says
"people who like this one" only when most of the pieces shown are.

An answer on a delivered order counts too (next section): "Love it" adds to the purchase, "Not for me"
takes the purchase's points away and counts against, "It's okay" changes nothing.

**Control Center › What shoppers like** (`/admin/likes`, `GET /api/admin/likes?days=7|30|90&from=all|web|apps`,
`&format=csv`; `audit.view`, like the steps report) reads the same rows: the top pieces, brands and
categories by people who looked, saved, put in the cart and bought; pieces looked at by 10 people or
more and bought by fewer than 1 in 50; "Not for me"; searches, and those whose newest search found
nothing. Every number is a count of people and nobody is named; anyone with Personal picks off is left out.
Search words are shown (page, CSV and the MCP tool) only when at least 3 people used the same ones, and never
when they look like an email or a phone number; the rest are one number, `fewSearches` and
`fewSearchesEmpty`. Counted at most once every five minutes per period (`src/server/activity/report.ts`).

## Faults and experience

Yard notices by itself when something breaks, is slow or does nothing, on the website, in both apps and on
the server, and keeps one plain score per screen: the share of its visits that went well. Admins see both
in Control Center › Experience and are told when enough people hit the same problem. Collected also with
Personal picks off: it chooses nothing for anyone and names no one. Code: `src/lib/quality.ts` (kinds,
limits, cleaning, plain words), `src/lib/screens.ts` (screen names), `src/server/quality`.

### `POST /api/quality`

```json
{
  "app": "1.4.0 (12)",
  "visits":   [{ "path": "/products/boxy-tee", "ms": 1830, "seconds": 24, "bad": ["failed"] }],
  "problems": [{ "kind": "failed", "path": "/products/boxy-tee", "code": "http_500", "api": "GET /api/cart",
                 "message": null, "where": null, "killed": false }]
}
```

→ `204`, always and at once. At most **8 KB**, **20 visits** and **20 problems**. What the server doesn't know
or can't use is skipped one by one. Only a body that isn't JSON (400), is over 8 KB (413) or comes without
the app's usual `Origin` header (403) is refused: drop that report, never resend one. A `404` is an older
server: stop sending until the app next starts. Same headers and `yard_anon` cookie as `/api/activity`.
A report that comes without the cookie still counts, but as nobody's (times, not people): the browser may be
getting another id from another answer at that moment. The answer brings the cookie, and so does an empty
report `{"visits":[],"problems":[]}`; the website sends one when something first goes wrong after a page load.
At most 10 new cookies a minute go to one address and 60 to everyone; a report after that counts all the same.

- `app`: version and build, at most 24 characters of `0-9 A-Z a-z . ( ) _ -` and spaces. Apps only.
- `path`: the website's address of the same screen, without host or query (`/products/<slug>`, `/you/orders/<id>`,
  `/studio/orders`, `/admin/likes`; `/orders` counts as `/you/orders`). The server keeps the kind of screen only,
  never which piece, shop or order. An address it doesn't know is "Another page".

**`visits`**: one per screen visit, sent when it ends (left, or the app goes to the background).

| Field | Notes |
|---|---|
| `ms` | Whole milliseconds from opening the screen until its content was there (not a placeholder), 0 to 120,000. Null when unknown, or when they left before it was ready; left after more than 4 s of waiting: the waiting time |
| `seconds` | Whole seconds in front, 0 to 3,600 |
| `bad` | The kinds of problem that happened during it, each once; may be empty |

A visit went well when `bad` is empty, `ms` is not over 4,000 and the app didn't die in it.

**`problems`**: the same one (kind, path, code, api, message) once per screen visit, at most 10 different ones
a visit and 50 an hour per app run.

| `kind` | When | `code` |
|---|---|---|
| `crash` | The app died, or the page fell back to "Something broke" | Apps: the exception type or signal (`sigabrt`). Website: null or the error's class |
| `error` | Website only: a script error that didn't take the page down | as `crash` |
| `failed` | A request from the screen failed | `http_500`…`http_599`, `http_408`, `http_429`, `timeout`, or `network` (no answer while online). Never another 4xx, a cancelled request or being offline |
| `slow` | Content not there after 4 s, or one request over 8 s | `screen` or `request` |
| `frozen` | Apps only: the app didn't react (ANR, hang) | null or a type |
| `stuck` | 4 taps on one spot within 1.5 s and nothing happened. The iPhone app can't notice it | null |
| `photo` | A photo that should be there didn't load; once a visit | null |

- `api`: for `failed`, and `slow` with `request`: `METHOD /api/path` without its query, at most 160 characters.
  Ids may stay in it: the server turns them into `[id]`. Never `/api/quality`, `/api/activity`, `/api/funnel`,
  `/api/signals`, `/api/realtime/…` or `/api/app/attest/…`.
- `message`: `crash` and `error` only. The program's own error text, at most 200 characters, cleaned by the
  sender and again by the server: e-mail addresses, phone numbers, anything in quotes, numbers of 4 digits or more,
  keys and passwords, what an address names (`/products/…`) or has after a `?`, and long tokens become `…`
  (`cleanMessage` in `src/lib/quality.ts` is the reference, and `quality.test.ts` has the examples). Never anything a
  person typed or a response's body. One thing in quotes stays, without them: the property a browser names, "(reading
  price)", when it is written as programs write names (`price`, `storeName`, `innerHTML`) and no word of the page's
  address or fields. The server does the same with its own faults and the request's address and query.
- `where`: `crash`, `error` and `frozen` only. Up to 3 frames of Yard's own code, nearest first, one per line or
  separated by `, `: `BagViewModel.kt:123` or `BagView.load`. At most 200 characters, no memory addresses, no folders.
  The website's built files keep their whole name and the column (`0-gkyjtqxe_9r.js:1:2345`): nearly all code is on line 1.
- `killed`: true only when the app died and tells it at its next start. That visit was never sent, so the server
  counts one visit that broke for it.

**Limits.** Over any of them it is still 204 and nothing is counted. A person: 30 reports a minute, 100 problems
and 300 visits an hour, 20 new problems a day. An address: 300 a minute, 2,000 and 6,000 an hour, 40 new
problems a day. Everyone: 3,000 reports and 5,000 problems a minute, 200 new problems a day (50 of them kept
for the server's own faults).

**Not counted:** bots. Visits of admins and demo accounts, and visits to `/admin/…`; their problems are, so a
broken Control Center page is noticed too.

### What is kept

- Reports are only added up in memory; every 15 seconds, and at shutdown, one flush writes the sums in short
  transactions. The cost grows with time, not with traffic, and a crash of the server loses at most those seconds.
  When the database is what is broken, the sums wait in memory (bounded) and are written later.
- `quality_visits`: one row per UTC day, screen and device. 400 days.
- `quality_problems`: the same kind, screen, code, api, message and first frame are one problem, whatever the
  device (of a built file only its name counts, without the part that changes with every build). The newest places are
  kept to look at, with the app versions and website releases (`YARD_DEPLOYMENT_ID`) it was seen in. With `quality_problem_days` (times per day
  and device) and `quality_problem_people` (an HMAC made only for this, at most 1,000 per problem). Deleted 90 days
  after it was last seen. Migration 0057.
- The server's own faults join in as kind `server`: an unexpected 500 in `route()` and a page that failed to
  render (`onRequestError` in `src/instrumentation.ts`), but not a value in an address that Postgres refuses. Left out
  too: a fault while React writes the HTML (`renderSource` `server-rendering`), because the browser draws that part again
  by itself and tells a `crash` when it can't. A demo does it on Home, Brands and Categories, which `next build` prepared
  without `YARD_SEED_DEMO`: React says "The tree doesn't match" and nobody sees anything. A `failed` problem shows what the server said about the
  same `api`.
- Never kept: account ids, names, e-mails, IP addresses, queries, anything typed, or which piece, shop or order.

### Reading it (`audit.view`)

- `GET /api/admin/quality?days=1|7|30&from=all|web|iphone_app|android_app` → `figures`, `problems` (open first, then
  most people), `moreProblems` and `screens` (lowest score first); shapes in
  `src/lib/api/contracts/quality.ts`. Sums are kept a UTC day at a time, so `days=1` is yesterday and today ("Since
  yesterday"), and 7 and 30 are calendar days with today; `since` says from when. Visits to "Another page", which may not
  exist at all, are in no figure and no list. `&format=csv` downloads both lists as one table with a `section` column.
- `POST /api/admin/quality/problems/{id}` `{ "status": "fixed" | "open" }` → `{ id, status, fixedAt, fixedBy }`, audited.
  Seen again more than 10 minutes after it was marked fixed, a problem opens by itself ("back again"); from an app
  only when the version is newer than the ones that had reported it.
- Alerts go to admins with `audit.view`, once per problem: a crash 2 people hit within 24 hours, any other kind 5,
  `slow` and `photo` 20, or a fixed one that is back. At most 5 a UTC day, then one that says how many more there are.
- `experience` in `GET /api/admin/queues/counts`: open problems admins were told about, seen in the last 30 days.

**Control Center › Experience** (`/admin/experience`) shows it: visits that went well, open problems and slow
visits; "Problems people hit", each with "Copy details" and "Mark as fixed" or "Reopen" (two with one title also say what tells
them apart); and the screens with at
least 20 visits, "Needs work" below 90 of 100 and "Works best" from 90 (`QUALITY_GOOD_SCORE`).

### How the website notices

`src/components/quality/report-quality.ts`, started by `src/instrumentation-client.ts` before the page is
interactive. It waits in memory, goes with `sendBeacon` after 10 seconds or when the page is hidden, and keeps nothing on the device.

- **There** means: the page is shown and nothing in the top three quarters of the screen is a placeholder
  (`.skeleton`, `.animate-pulse`, `aria-busy`). A new kind of placeholder has to use one of these to be seen.
- **Requests**: `api()`, uploads and the few other calls people wait for go through `watchedFetch` or
  `watchRequest`. A plain `fetch` isn't noticed: use one of these for a new one.
- **Script errors** count only when their nearest frame is a built file of Yard's. Left out: extensions, other companies'
  scripts, code an in-app browser puts in the page, and what React puts right by itself (hydration).
  A missing part of an older version counts only when a reload didn't cure it.
- **Taps**: number steppers, carousels, maps and fields are left out by the `FAST_TAPS` list. A part of a page that
  changes by itself (rolling words, a countdown, a gliding rail) needs `data-self-moving`, or its next change passes for
  the answer to a tap and dead buttons on that page are missed.
- **A new release** makes the browser load the next page afresh. That is one visit: the one opened just before the load isn't
  counted (in browsers that announce it).
- "Something broke" (`src/app/error.tsx`, `src/app/global-error.tsx`) reports a `crash`.

## Feedback

One table, `feedback` (migration 0055), holds what shoppers say about delivered pieces and what anyone
sends with "Send feedback". Only Yard reads it: a brand never sees an answer about its piece, in Studio
or anywhere else. Rows go with the account (or the brand) and after two years. Code: `src/lib/feedback.ts`
(words and limits), `src/server/feedback`.

### "How is it?": `GET` / `PUT /api/orders/{id}/feedback` (shopper session)

`GET` → `200`, one item per piece in the order:

```json
{ "items": [ {
  "lineId": "ol_1", "productId": "p_1", "title": "Archive Brogue Boot", "variantLabel": "UK 9",
  "image": { "src": "/api/media/…", "alt": "", "width": 1200, "height": 1500 },
  "answer": { "answer": "love", "about": ["quality", "photos"], "note": "Lovely stitching", "answeredAt": "2026-12-23T17:00:00.000Z" },
  "canAnswer": true, "until": "2027-01-22T17:00:00.000Z"
} ] }
```

- `items` is empty until the order is delivered, and when there is nothing left to ask or show: show the
  section only when it isn't. The delivered notification opens the order page, as before.
- `answer` is `null` until they answer. A piece can be answered for 90 days after delivery, and an
  answer changed for 30 days after it was first given; `canAnswer` says which applies now, `until` when it
  ends. With `canAnswer: false`, show the answer without buttons.

`PUT { lineId, answer, about?, note? }` → `200 { "item": … }`, the same item as above.

| Field | |
|---|---|
| `answer` | `love` "Love it", `okay` "It's okay", `not_for_me` "Not for me" |
| `about` | any of `quality` "Quality", `fit` "Fit", `photos` "Looks like the photos", `delivery` "Delivery", `packaging` "Packaging" |
| `note` | at most 300 characters, plain text: never render it as HTML |

The whole answer each time: `about` and `note` left out are emptied, so a tap on another answer sends what
is already saved with it. Save the answer as it is tapped, then offer the chips and the note, under
"Only Yard sees this." Errors: 401 signed out; 404 for somebody else's order, or a line that isn't in it;
422 `rule` not delivered yet, or too late (`message` says which); 400 anything else.

### "Send feedback": `POST /api/feedback`

`{ "kind": "idea" | "problem" | "praise", "message": "…", "email": "…" }` → `201 { "ok": true }`.

- `message`: 1 to 1,000 characters. `email`: optional, and only used signed out ("Only if we may write
  back about this"). Signed in, the account is known and `email` is ignored: don't show the field.
- `?as=brand` sends it as the signed-in brand from Studio (brand session; 401 without one).
- Signed out, the app sends `X-Yard-Attest` like sign-up ("App attestation"). The website adds the
  "Bot protection" fields.
- Limits: 5 a minute; a day, 10 per account, 30 per network signed out. Over them: 429 with
  `Retry-After` and a `message` to show. 400 has `fields.kind`, `fields.message` or `fields.email`.
- No screenshot for now. Nobody answers from here, so the screen points to Yard Support for help.

### Control Center › Feedback (`/admin/feedback`, `support.manage`; the website only)

`GET /api/admin/feedback?kind=all|order|idea|problem|praise&unread=1&cursor=` (30 a page, newest first,
`&format=csv` for the newest 5,000) and `POST /api/admin/feedback/read { ids, read? }`. A shopper shows with
the name and email Support already shows that role; a brand with its name only; signed out, the email
they left. A changed answer is unread again.

## Environment

- `FCM_SERVICE_ACCOUNT_FILE`: path to the Firebase service-account JSON on the server (e.g.
  `/etc/yard/fcm-service-account.json`, mode 640 root:yard). The project id is read from it. Unset or
  unreadable: Android pushes are off (logged once). Never commit the key.
- `APNS_KEY_PATH`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`, `APNS_ENV`: the APNs key that sends
  both the iOS notifications and the Live Activity pushes (docs/DEPLOY.md › iOS pushes: APNs). Unset
  or unreadable: both are off (one boot line each).
- `YARD_ANDROID_CERT_SHA256`: comma-separated SHA-256 signing-certificate fingerprints (`AA:BB:…`,
  32 bytes), served at `/.well-known/assetlinks.json` (public, cached 1 h) for `space.yardstore.app`.
  Put the **Play App Signing** key's fingerprint (Play Console › your app › Test and release › Setup ›
  App signing › "App signing key certificate" › SHA-256) and, for test builds, the debug or upload
  key's (`keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android`).
  The older name `ANDROID_CERT_SHA256` is still read and merged, and so is `PLAY_INTEGRITY_CERT_SHA256`
  (hex or base64, unless `PLAY_INTEGRITY_PACKAGE_NAME` is another app). None set: `[]`. Malformed values
  are ignored.
- `YARD_IOS_APP_IDS`: comma-separated `TEAMID.bundleid`, e.g. `ABCDE12345.space.yardstore.app` (Team ID:
  Apple Developer › Account › Membership details), served at `/.well-known/apple-app-site-association`
  (`applinks` for `/app/admin/complete*`, `webcredentials`; public, cached 1 h). `space.yardstore.app`
  under `APNS_TEAM_ID`, `APP_ATTEST_TEAM_ID` and `APPLE_TEAM_ID` is added by itself, unless the
  `…_BUNDLE_ID` next to it is another app. None set: a valid empty document. Apple's CDN caches it (up
  to about a day) and the phone reads it at install.
- Both are public identifiers, not secrets. Restart after changing them (no rebuild). The boot log says
  which app each file names, or that it names none.

## Yard Support

Every signed-in shopper has **one** conversation with Yard Support (Yard's own team), and every brand
has one (shared by its team, in Studio). It is stored as an inbox conversation of kind `"support"`
and answered in the inbox's own DTOs, so the app's existing chat screen renders it: the counterpart
(`conversation.brand`) is always Yard Support, and Yard's messages have `side: "support"`. Admins'
personal names are never sent to shoppers or brands. Code: `src/server/support/service.ts`,
`src/lib/api/contracts/support.ts`, routes under `src/app/api/support`.

The thread is created by the first message; until then there is none (`conversation: null`, and the
thread read is 404). It is **not** in `GET /api/inbox/conversations` and the `/api/inbox/conversations/{id}/…`
routes answer 404 for it: show it as a row pinned above the list once
`GET /api/support/conversation` returns one with `lastMessage != null`. Its unread count **is**
included in `GET /api/inbox/unread` and in the `unread.counts` realtime event (the inbox badge).

### Shopper endpoints (shopper session `yard_s`)

All writes send `Origin`, `X-Yard-Client: 1`, `Content-Type: application/json` (see top). Errors are
`{ "error": { "code": string, "message": string, "fields"?: { [field]: string } } }`.

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/api/support/conversation` | – | 200 `{ "conversation": ConversationSummary \| null }` |
| GET | `/api/support/conversation/messages?before=&after=&limit=` | – | 200 `ThreadDto`; 404 `not_found` before the first message |
| POST | `/api/support/messages` | `SupportSendBody` | 201 `SendResult` (new message); 200 `SendResult` (same `clientId` retried) |
| POST | `/api/support/conversation/read` | `{ "upToSeq": int ≥ 0 }` | 204; 404 before the first message |
| POST | `/api/support/conversation/typing` | – (no body) | 204 always (rate-limited silently: 1 per 2 s) |

Query for the thread read (all optional): `before` (int, older page: messages with `seq < before`),
`after` (int, catch-up: messages with `seq > after`, oldest first), `limit` (1–100, default 50).
Without `after` the newest `limit` messages come back oldest-first, with `hasMore` for older pages.

`SupportSendBody` (strict: unknown fields are 400):

```json
{ "clientId": "8–64 chars, unique per message (UUID)",
  "kind": "text" | "image" | "order",
  "body": "≤ 2000 chars (required for text; optional for image/order)",
  "attachmentIds": ["med_…"],   // kind "image" only, 1–4 ids from POST /api/uploads
  "orderRefId": "mo_…" }         // kind "order" only: one of the shopper's own orders (the id in /you/orders/{id}, GET /api/orders items[].id)
```

- **Order help ("Get help from Yard")**: send `kind: "order"`, `orderRefId: <order id>` and the
  shopper's text in `body`. The message carries an order card (`message.order`) on both sides. The
  website opens `/inbox?support=1&order=<order id>&orderRef=<reference>` with the order as a removable
  chip above the composer; mirror that (chip, then one send).
- **Photos**: only once the thread exists (the first message must be text or an order; a photo
  first is 400 `fields.attachmentIds`). Upload each photo with
  `POST /api/uploads?purpose=inbox_attachment&as=shopper&conversationId=<support conversation id>`
  (multipart, one field `file`, same headers; 201 `{ "media": { "id": "med_…", "src": "/api/media/med_…?as=shopper", "width", "height", … } }`),
  then send `kind: "image"`, `attachmentIds: [media.id, …]` (≤ 4). Display `attachments[].src` with the session cookie.
- A message from the shopper to a resolved conversation reopens it (a system line "Reopened" is added first).
- Resolving and reopening add a system line and make it the conversation's `lastMessage` (`side: "system"`), so the pinned row's preview can be "Yard Support marked this conversation resolved…" or "Reopened". Show it without a "You:" prefix; it never changes `unread`.
- No reactions, no archive/mute/block, and nothing in a support thread can be reported (`POST /api/reports` answers 404 for it).

Status codes: 400 `validation` (`fields.body` "Write a message first.", `fields.attachmentIds`,
`fields.orderRefId` "That order isn't one of yours.", over-length text), 401 `unauthenticated`,
403 `csrf`, 404 `not_found`, 409 `conflict` (a `clientId` used for another message), 413 `too_large`,
429 `rate_limited` (`Retry-After` header; 20 messages/min, 300/day, 5 new threads/hour per shopper).

`ConversationSummary` for a support thread (exact fields):

```json
{ "id": "cv_…", "kind": "support",
  "brand": { "id": "yard_support", "handle": "support", "name": "Yard Support", "mark": { "text": "Y", "style": "yard" }, "verified": true },
  "status": "open" | "resolved",
  "spamState": "none", "locked": false,
  "lastMessage": { "preview": "≤140 chars", "at": "ISO", "side": "customer" | "brand" | "system" | "support" } | null,
  "unread": 0,               // Yard Support messages the shopper hasn't read
  "markedUnread": false, "archived": false, "muted": false,
  "blocked": { "byMe": false, "byThem": false },
  "sample": false, "createdAt": "ISO",
  "interaction": { "canSend": true } }
```

`kind` is new on every summary: `"brand"` for brand conversations (always present from the server;
treat a missing value as `"brand"`). Show Yard's mark (the Yard logo on black) instead of `brand.mark`
when `kind == "support"`, and don't link `brand.handle` to a storefront.

`ThreadDto`: `{ "conversation": ConversationSummary, "messages": MessageDto[], "hasMore": bool, "receipts": { "theirs": { "upToSeq": int, "at": "ISO" | null } | null, "enabled": bool } }`.
`receipts.theirs` is how far Yard Support has read (show "Seen" under the shopper's newest message
with `seq ≤ upToSeq`); `enabled` follows the shopper's read-receipt setting (GET/PATCH `/api/inbox/settings`).

`MessageDto` (as for brand conversations): `{ id, seq: int, conversationId, side: "customer" | "brand" | "system" | "support", kind: "text" | "product" | "order" | "image" | "system", body: string | null, attachments: [{ mediaId, src, width: int | null, height: int | null }], status: "sent", createdAt: ISO, clientId, order?: { orderId, reference, status, placedAt, total: { amount: int (minor units), currency }, itemCount: int } }`.
In a shopper's support thread: `side "customer"` = the shopper (own bubble), `"support"` = Yard Support
(other bubble, Yard mark, name "Yard Support"), `"system"` = a centred line ("Reopened", "Yard Support
marked this conversation resolved. Write again any time to reopen it."). Messages are never held or
removed here, so `status` is always `"sent"`. `SendResult`: `{ "message": MessageDto, "conversation": ConversationSummary }`.

### Realtime (`GET /api/realtime/market`, the shopper's existing SSE stream)

The support thread publishes the inbox's own events on the shopper's channel; match on
`conversationId` / `conversation.id` (and `conversation.kind == "support"` for the pinned row):

| Event | Payload | When |
|---|---|---|
| `message.created` | `{ message: MessageDto, conversation: ConversationSummary }` | any new message or system line (the shopper's own too) |
| `conversation.updated` | `{ conversation: ConversationSummary }` | resolved / reopened, read position changed |
| `read` | `{ conversationId, side: "support", upToSeq, at }` | Yard Support read the shopper's messages (receipts on) |
| `typing` | `{ conversationId, side: "support", until: ISO }` | "Yard Support is typing…" until `until` |
| `unread.counts` | `{ conversations: int }` | the inbox badge (brand conversations + the support thread) |

A replayed event (`partial: true`) carries ids only: refetch `GET /api/support/conversation/messages?after=<last seq>`.

### Notifications and push

A Yard Support reply creates the shopper's normal in-app notification and therefore a push (FCM/APNs
as above): `key "support:<conversation id>"`, `category "new_message"`, title `"Yard Support replied"`,
body `"Open your inbox to read it."`, `href` / push `data.url` **`/inbox?support=1`**, push `data.kind`
`"new_message"`. Open the native Yard Support thread for that URL. Reading the thread
(`POST /api/support/conversation/read`) marks the notification read. New messages from shoppers or
brands notify admins with `support.manage` (category `support_message`, href `/admin/support?case=<id>`;
admin only, never pushed).

### Studio (brand member session `yard_b`; the website only, listed for completeness)

Same shapes under `/api/studio/support/…`: `GET /api/studio/support/conversation`,
`GET /api/studio/support/conversation/messages`, `POST /api/studio/support/messages`
(`{ clientId, kind: "text" | "image", body?, attachmentIds? }`, no orders), `POST …/conversation/read`,
`POST …/conversation/typing`. Any member of the brand may write; the brand's own messages have
`side "brand"`. Replies notify the brand (`href "/studio/support"`, not pushed).

### Admin (Control Center, `support.manage`: roles owner, support, trust & safety)

`GET /api/admin/support?filter=open|resolved|all&mine=1&q=&cursor=` → `{ items: SupportCaseDto[], nextCursor: string | null, counts: { open, resolved, unread, mine } }`
(unread open first), `GET /api/admin/support/{id}` → `{ case }`, `PATCH /api/admin/support/{id}`
`{ status?: "open" | "resolved", assignee?: "me" | null }` → `{ case }`,
`GET|POST /api/admin/support/{id}/messages` (thread as side `"support"`; POST `{ clientId, body }` replies as Yard Support),
`POST /api/admin/support/{id}/read`, `POST /api/admin/support/{id}/typing`. Admin views add
`message.author: { id, name }` to Yard Support messages; party views never carry it.
`GET /api/admin/queues/counts` gains `support` (open conversations with unread messages).

## Account: name and email

The signed-in person's own name and email. A shopper and a brand member are the same `users` row:
use `?as=shopper` in the app (the shopper session `yard_s`). Code: `src/server/auth/account.ts`.

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/api/account?as=shopper` | – | 200 `{ "account": AccountDto }` |
| PATCH | `/api/account?as=shopper` | `{ "name": string }` | 200 `{ "account": AccountDto }` (saved at once) |
| POST | `/api/account/email?as=shopper` | `{ "email": string, "currentPassword"?: string }` | 200 `{ "account": AccountDto }` with `pendingEmail` set |
| DELETE | `/api/account/email?as=shopper` | – | 200 `{ "account": AccountDto }` with `pendingEmail: null` |
| POST | `/api/auth/change-email/confirm` (public, no session needed) | `{ "token": string }` | 200 `{ "status": "changed", "email": string }` |

`AccountDto`:

```json
{ "name": "Ada Nwosu",
  "email": "ada@example.com",
  "emailVerified": true,
  "hasPassword": true,
  "signInProviders": ["apple", "auth0", "google"],   // linked sign-in identities, sorted; [] when none
  "pendingEmail": { "email": "new@example.com", "expiresAt": "ISO" } | null,
  "demo": false,
  "photo": { "mediaId": "med_…", "src": "/api/media/med_…?as=shopper", "width": 1024, "height": 1024 } | null }
```

`photo` is described under "Profile photo" below.

**Name** (same rules as sign-up): trimmed, 1–80 characters, no control characters and no `<` `>`.
400 `validation` with `fields.name` = "Enter your name." | "Keep it to 80 characters." | "Use letters,
numbers and simple punctuation.". GET `/api/session` returns the new name immediately.

**Email change** (the email only changes once the link sent to the NEW address is opened):
1. `POST /api/account/email?as=shopper` `{ email, currentPassword }`.
   - `hasPassword: true` → `currentPassword` is required: 400 `fields.currentPassword` "Enter your current
     password." / "That isn't your current password.".
   - `hasPassword: false` (Google / Apple / Auth0 / magic-link accounts) → no password; the session must have
     re-confirmed within 10 minutes, else **403 `forbidden` with `fields.reauth = "required"`**. Re-confirm with
     the existing step-up, then retry: `POST /api/auth/reauth?as=shopper` `{ "password" }` for a password account,
     or for a provider account a fresh sign-in: **in the app, run the normal Custom Tab sign-in again**
     (`app-start` + `POST /api/auth/oauth/app-exchange`, above); the new session counts as re-confirmed for
     10 minutes, then retry. (The website uses the OAuth round trip in mode `reauth`; `app-start` only takes
     `mode=signin`.) A 422 from `/api/auth/reauth` names the account's providers in `fields.reauthWith`.
   - 400 `fields.email`: "That's already your email." · "That email can't be used for your account. Try a different
     address." (it belongs to another account; the wording never says whose) · invalid address.
   - 422 `rule` "Demo accounts can't change their email." · 429 `rate_limited` (3 links per new address per hour,
     10 requests per account per hour; `Retry-After`).
   - A new request replaces the previous pending one (its link stops working).
2. The server emails a single-use link (24 hours) to the new address: `https://<site>/auth/change-email?token=<43–64 chars>`.
   The website page POSTs the token to `/api/auth/change-email/confirm` and shows the result; it needs no session,
   so the link works in the phone's browser. If the app claims https links (Android App Links / iOS Universal
   Links), **exclude `/auth/change-email`** so the website handles it — or, if the app opens it, POST the token
   itself to `/api/auth/change-email/confirm` (same headers) and show the result.
   - 200 `{ status: "changed", email }`: the account's email is now `email` (marked verified); the OLD address gets
     an "Your Yard email was changed" notice. Sessions stay signed in; Google / Apple / Auth0 sign-in keeps working.
   - 400 `fields.token`: expired, used, cancelled or superseded link (or the account's email changed meanwhile).
   - 409 `conflict` "That email can't be used for your account. Try a different address." when another account took
     the address in the meantime (the account keeps its old email).
3. `DELETE /api/account/email?as=shopper` cancels a pending change (the sent link stops working).

The app should refetch `GET /api/account?as=shopper` and `GET /api/session` when it returns to the
foreground (the link is usually opened in the browser or mail app): `pendingEmail` becomes `null` and
`email` becomes the new address. All errors use the format above; 401 without a session; 403 `csrf`
without the write headers.

## Password: change, set, reset

The website has these in Settings › Account (shopper) and Studio › Settings (brand member). The app
should offer the same; until it does, a person can always use Forgot password.

| Method | Path | Body | Success |
|---|---|---|---|
| POST | `/api/auth/password/change?as=shopper` | `{ "currentPassword"?: string, "newPassword": string }` | 200 `{ "ok": true }` |
| POST | `/api/auth/password/forgot` (public, bot protection above) | `{ "email": string }` | 200 `{ "ok": true }` whether or not an account exists |
| POST | `/api/auth/password/reset` (public; the `/auth/reset` page) | `{ "token": string, "password": string }` | 200 `{ "ok": true }` |

- `hasPassword: true` (AccountDto) → `currentPassword` is required: 400 `fields.currentPassword`.
  `newPassword`: 10–200 characters, 400 `fields.newPassword` with the reason. The person's other
  sessions end; this one stays. 422 `rule` for demo accounts.
- `hasPassword: false` (Google / Apple / Auth0) sets a first password the same way without
  `currentPassword`, but only within 5 minutes of a re-confirmation: otherwise **403 `forbidden`,
  `fields.reauth = "required"`, `fields.reauthWith`** = the account's providers (`"google"`,
  `"apple,google"`, `"auth0:google-oauth2"`). In the app, run the normal Custom Tab sign-in again
  (above), then retry. An account with no password and no provider (emailed sign-in links only)
  has nothing to re-confirm with: send it to Forgot password, whose link sets a password.
- Forgot password finds the account by the same mailbox typed another way (Gmail dots, a `+tag`)
  and mails the address on the account. Reset links are always on the site's canonical origin
  (`YARD_PUBLIC_URL`'s origin: `https://<site>/auth/reset?token=…`), work once, for 2 hours
  (`YARD_RESET_LINK_MINUTES`, 15–1440, docs/DEPLOY.md), and a newer link replaces an older one.
  Setting the password also verifies the email and ends every session; the person then signs in with it.
- The `/auth/reset` page asks first whether the link still works:
  `POST /api/auth/password/reset/status { token }` → `{ state: "ok" | "expired" | "used" | "invalid",
  email, ttlMinutes, expiresAt? }` (`email` masked, "j***@gmail.com", while Yard still has the link's
  row: a day past use or expiry; `used` also covers a link a newer one replaced). An expired or used
  link opens on "This link has expired" and **Send me a new link**:
  `POST /api/auth/password/reset/resend { token }` → `{ ok, to (masked), ttlMinutes }`, Forgot
  password for the address that link went to, under the same per-IP and per-address limits (3 an
  hour per address, 429 with `Retry-After`). 409 while the link still works; 400 `fields.token` when
  Yard no longer has the link (send the person to Forgot password). An app opening a reset link in
  its own screen should do the same.

### Admin: Sign-in help (Control Center, `support.manage`: roles owner, support, trust & safety)

Admin › Users › an account › **Sign-in** explains why someone can't sign in or change their
password, and sends them a reset email. Code: `src/server/auth/sign-in-help.ts`,
`src/lib/sign-in-help.ts` (wording and refusals).

- `GET /api/admin/users/{id}/sign-in` → `SignInHelpDto`: `password { set, updatedAt }`, linked
  `providers` (Google, Apple, Auth0 connections), `emailVerified`, `status`, `lockedUntil`,
  `deletionPending`, the reset links of the last 24 hours (`resets[]`: `state` live / used /
  expired / replaced, `by` person or admin), the last 5 reset emails from the outbox
  (`emails[]`: `status` pending / sending / sent / failed / suppressed / stub, with the provider's
  `error`), `bounced` (the address is on the do-not-email list), `adminSends { lastHour, limit,
  nextAt }`, `ttlMinutes`, `canSend` and a plain-language `summary { tone, text }` ("Signs in with
  Google only — no password set, …", "Last reset email failed: …").
- `POST /api/admin/users/{id}/password-reset` `{ idempotencyKey }` → `{ help, sent: { to (masked),
  at, expiresAt, ttlMinutes, created } }`. The person's own reset flow: the same token, `reset`
  email, expiry (`YARD_RESET_LINK_MINUTES`, 2 hours by default) and `/auth/reset` page; works for accounts without a password (they
  create one). The admin never sees the link or the password. Older unused reset links stop
  working. At most 3 per account per rolling hour across all admins (429 with `Retry-After`), on
  top of the person's own Forgot password limits; a retry with the same key sends nothing new.
  Refused (422 `rule`, with the reason) for demo, admin, suspended, restricted, deleting and
  bounced accounts. Audited as `users.password_reset_sent_by_admin` (meta `adminId`, `expiresAt`,
  `replacedLinks`; never the link).

## Profile photo

The signed-in person's photo, shown instead of their initials. One photo per person (a shopper and a
brand member are the same `users` row). No username or bio. Code: `src/server/auth/account-photo.ts`,
`src/app/api/account/photo/route.ts`; files go through the same uploads pipeline as other photos
(`src/server/media`, purpose `account_photo`).

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/api/account?as=shopper` | – | 200 `{ "account": AccountDto }`; `account.photo` is the photo or `null` |
| POST (or PUT) | `/api/account/photo?as=shopper` | multipart/form-data, one field `file` | 200 `{ "account": AccountDto }` with `photo` set (adds or replaces) |
| DELETE | `/api/account/photo?as=shopper` | – | 200 `{ "account": AccountDto }` with `photo: null` (no-op when there is none) |

Upload headers: `Origin`, `X-Yard-Client: 1`, `Content-Type: multipart/form-data; boundary=…` (not
JSON) and a **`Content-Length`** (the server checks it before reading the body; chunked uploads get
411). Send exactly one part named `file` and nothing else.

**What to send.** Let the person pick a photo (camera or library), show a **square crop** step
(drag + zoom; the website dims everything outside a circle), then upload the cropped square as a
JPEG of at most **1024 × 1024** (quality ~0.9). Re-encoding drops EXIF and GPS on the phone; the
server strips metadata again anyway. HEIC: convert to JPEG on the device (both platforms can decode
it); the server reads only the bytes and accepts JPEG, PNG and WebP.

**Limits.** At most 10 MB; 64–8000 px on each side; JPEG, PNG or WebP by content (the file name and
part type are ignored). Not required to be square, but avatars are drawn round with `object-fit:
cover`, so send a square. 10 uploads per 10 minutes and 30 a day per account; 20 removals per 10
minutes.

**Sizes.** There is one size: the file you uploaded (the media pipeline makes no thumbnails).
`width` / `height` are its pixels. Draw it at any size with aspect-fill.

**Errors** (standard error body):
- 411 `length_required` (no Content-Length) · 413 `too_large` "This file is too large. The limit here is 10 MB."
- 415 `unsupported_type` "Yard couldn't read this as a JPEG, PNG or WebP photo. …"
- 422 `rule`: "This photo is smaller than 64 px on a side. Use a larger one." · "This photo is larger than 8000 px on a side. …"
  · **"Demo accounts can't change their photo."** (upload and delete)
- 400 `validation` `fields.file`: not multipart, no file, several files or extra fields, empty file.
- 403 `restricted` "Uploading is paused on your account until …" (an uploads restriction; removing still works).
- 429 `rate_limited` with `Retry-After` · 401 without a session · 403 `csrf` without the write headers.

**Showing photos.** `src` is a cookie-scoped URL on the site origin: load it with the session cookie
(the same way as inbox attachments). It is private, never public:
- the person themself (`?as=shopper` for the shopper session);
- brands: in Studio the shopper's photo comes in `conversation.customer.photoSrc` (`?as=brand`) for
  shoppers who message or buy from that brand (the server also lets teammates open each other's
  photo; no endpoint lists them yet);
- admins see it in the Control Center (Users).
Anyone else gets 404, and so does a replaced or removed photo for everyone but its owner. A new
photo has a new `mediaId` and `src`, so caches never show the old one; a removed photo can still be
cached for up to 5 minutes (`Cache-Control: private, max-age=300`). If the image fails to load, show
the initials. `GET /api/session` also carries `shopper.photoSrc` (and `brand.photoSrc`,
`admin.photoSrc`) for headers; refetch it after a change.

**Moderation.** Admins with `content.moderate` can remove a photo with a reason (Admin › Users,
decision `remove-account-photo`, audited as `user.photo_removed`). The person gets a notification
(category `content_moderation`): "Yard removed your profile photo" / "Reason: … You can add a new one
in Settings." (href `/you/settings`), also pushed to the app. `photo` is then `null`; they can upload a
new one. The removed file stays (content moderators only, as other removed media) and is not
purged; it goes when the account is deleted. Reports don't cover people or photos (report subjects are messages, conversations, posts,
places and events), so there is no "report photo" yet.

Deleting the account deletes the photo files with it.

## Studio in the app

Approved brand members can run their shop from the app ("Studio mode"), and anyone can apply to
sell from it. Everything below uses the same Route Handlers as the website's Studio, with the same
headers and error body as the rest of this document (writes: `Origin`, `X-Yard-Client: 1`,
`Content-Type: application/json`; errors `{ "error": { "code", "message", "fields"? } }`). Money is
always integer minor units with an ISO currency code. Times are ISO 8601 UTC.

Code: `src/server/studio-app/` (session switch, short application, dashboard, push preferences),
`src/server/push/studio.ts` (Studio pushes), `src/lib/api/contracts/studio-app.ts` (shapes).

**Category-neutral.** Yard is not fashion-only. Never hard-code a category list or apparel words in
the app: render category chips from `GET /api/catalog/categories` (below), call things "products"
(or "pieces"/"items") and "shop"/"brand", and treat "Size" as just one option name among others
(products may have no options at all).

### 1. Sessions: shopper → Studio

The app signs in as a shopper (`yard_s`, see the sections above). A Studio session is a separate
**brand session** (`yard_b`) in the same cookie jar; Studio endpoints (`/api/studio/…`) read only
`yard_b`. Keep both cookies; never send one in place of the other.

**Which brands does this account belong to?** `GET /api/session` now carries `shopper.brands`
(an array, `[]` when none; only on this endpoint, not in sign-in responses):

```json
{ "shopper": { "id": "u_…", "name": "Ada Nwosu", "email": "ada@example.com", "status": "active", "demo": false, "photoSrc": null,
    "brands": [
      { "id": "b_…", "handle": "kachi-studio", "name": "Kachi Studio",
        "logoSrc": "/api/media/med_…" | "/api/media/med_…?as=brand" | null,
        "initials": "KS",
        "role": "owner" | "admin" | "designer" | "fulfilment" | "finance" | "viewer",
        "status": "pending_review" | "approved" | "claimed" | "restricted" | "suspended",
        "canOpenStudio": true }
    ] },
  "brand": BrandProfile | null, "admin": null, "demoAuth": { … }, "sampleData": false }
```

- Only **active** memberships are listed (an invite not yet accepted is not), oldest first. Yard's
  own set-up access to founding brands is never listed.
- `status`: `pending_review` (application waiting for Yard, Studio opens but nothing can go live),
  `approved` (verified), `claimed` (a founding brand Yard set up and the owner claimed; treat as
  approved), `restricted` (Studio opens; publishing and replies are paused), `suspended` (Studio
  does not open: `canOpenStudio: false`).
- `logoSrc`: a public logo loads without a cookie; one ending `?as=brand` loads only once the brand
  session is open. Until then (or when it fails or is null) draw `initials`.
- Show "Studio mode" when at least one brand has `canOpenStudio: true`. With several brands, let the
  person pick one.

**Open Studio (no second login):**

| Method | Path | Session | Body | Success |
|---|---|---|---|---|
| POST | `/api/studio/session/switch` | shopper `yard_s` | `{ "brandId": "b_…" }` | 200 `{ "actor": "brand", "profile": BrandProfile }` + `Set-Cookie: yard_b` (`__Host-yard_b` on https) |

- `BrandProfile` is `GET /api/session`'s `brand`: `{ userId, name, brand: { id, handle, name, reviewStatus: "pending_review"|"verified"|"restricted"|"suspended", logoSrc }, role, permissions: string[], demo, photoSrc }`.
  Use `permissions` to hide actions the role can't take (`orders.fulfil`, `content.publish`,
  `inbox.read`, `inbox.reply`, `inbox.manage`, `shipping.manage`, `locations.manage`, `social.connect`).
  Payouts are visible to roles `owner`, `admin`, `finance` only.
- Errors: 401 without a shopper session; 403 `forbidden` "You aren't a member of this brand." (any
  brand the account isn't an active member of, including made-up ids; no cookie is set); 403
  `suspended` for a suspended brand; 400 `validation` for a bad id; 429 `rate_limited` (30/min).
- It replaces this client's previous brand session. To change brand, call it again with the other
  id. (`POST /api/auth/brand/switch { brandId }` with an open brand session also works and keeps the
  session's re-confirmation time.)
- The brand session lasts 7 days at most (idle 7 days). When any `/api/studio/…` call answers 401,
  call the switch again (silently), then retry once; if the switch itself is 401, the shopper session
  is gone: sign in again.
- **No MFA** for brand sessions (only Yard admin sessions need it). The brand session inherits the
  shopper session's sign-in method and its *last re-confirmation time*; it never counts as a fresh
  re-confirmation by itself.
- **Re-confirm for money actions.** Paid-order cancels, refunds, return receipts and the payout
  account answer 403 with `fields.reauth = "required"` and `fields.reauthWith` (`"password"`, or the
  linked providers such as `"google"`, `"apple,google"`, `"auth0:google-oauth2"`) when the brand
  session hasn't re-confirmed in the last 5 minutes. Password accounts: `POST /api/auth/reauth?as=brand { "password" }` → 200 `{ ok: true, method }`, then retry.
  Provider accounts: run the Custom Tab sign-in with `actor=brand`
  (`GET /api/auth/oauth/{provider}/app-start?client=…&challenge=…&mode=signin&actor=brand`, then
  `POST /api/auth/oauth/app-exchange`); the new `yard_b` counts as re-confirmed for 5 minutes. Then retry.
- **Leaving Studio** keeps the shopper signed in: `POST /api/auth/sign-out?actor=brand` → 200 `{ ok: true }`.
  Signing out of the app: call `DELETE /api/devices`, then `POST /api/auth/sign-out?actor=brand` and `?actor=shopper`.
- Realtime for Studio: `GET /api/realtime/studio` (SSE, brand session) carries the website's Studio
  events (`unread.counts`, `message.created`, `order.updated`, `payout.updated`, `notification.created`).

### 2. Shop or sell: the role screen and the short application

After a sign-up (`isNew: true` from app-exchange, or a new password account), show "Shop" / "Sell".
Shop goes home. Sell opens the short application, unless `shopper.brands` is non-empty (then open
Studio) or `GET /api/studio/apply` already has one waiting.

**Categories** (public, cached 5 min; never hard-code them):
`GET /api/catalog/categories` → `{ "categories": [ { "slug", "name", "description", "imagePath": string | null, "subcategories": string[], "productCount", "brandCount" } ] }`.
Render one chip per category in this order; send its `slug`.

| Method | Path | Session | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/apply` | shopper | – | 200 `{ "application": StudioApplicationDto \| null }` (the latest, short or website) |
| POST | `/api/studio/apply` | shopper | `StudioApplyBody` | 201 `StudioApplyResult` (submitted now); 200 (one was already waiting: unchanged) |

`StudioApplyBody` (strict: unknown fields are 400):

```json
{ "brandName": "2–40 chars (the shop's name)",
  "instagram": "@handle, handle or an instagram.com link (optional)",
  "website": "yourshop.com or https://… (optional)",
  "category": "<slug from /api/catalog/categories>",
  "city": "2–80 chars",
  "country": "NG" | "GH" | "KE" | "ZA" | "GB" | "FR" | "DE" | "US" | "MX" | "JP" | "KR",
  "about": "optional, ≤ 160 chars: what you sell, in one line" }
```

At least one of `instagram` or `website` is required. The currency follows the country (NGN, GHS,
KES, ZAR, GBP, EUR, USD, MXN, JPY, KRW). The shop address (`handle`) is made from the name (the
first free one: `kachi-studio`, `kachi-studio-studio`, `kachi-studio-official`, …); it can be changed
in Studio later.

```json
// StudioApplyResult
{ "application": StudioApplicationDto,
  "websiteScan": { "status": "started", "importId": "imp_…" } | { "status": "skipped", "reason": "…" } | null }

// StudioApplicationDto
{ "id": "onb_…", "status": "draft" | "submitted" | "approved" | "rejected",
  "source": "app" | "studio",                  // studio = the website's full application
  "brand": { "id": "b_…", "handle": "…", "name": "…" } | null,
  "submittedAt": "ISO" | null, "reviewedAt": "ISO" | null,
  "reviewNote": "what to change" | null }      // only after a rejection
```

- What it does: creates the shop in `pending_review` with the applicant as **owner** and submits the
  application; it appears at once in Admin › Brands like a website application (with the Instagram,
  website and "Short application from the app"). From then on `shopper.brands` lists it as
  `pending_review` and `POST /api/studio/session/switch` opens its Studio (nothing goes live until
  Yard approves).
- With a `website`, Yard starts a background scan of the site with its importer so the reviewer
  finds the products ready (Admin › the brand › Import from website). Nothing is created, suggested
  or published by the scan itself. `websiteScan` says whether it started; a skipped scan never fails
  the application.
- After a rejection (`status: "rejected"`, show `reviewNote`), POST again to resubmit on the same shop.
- Errors: 400 `validation` with `fields.brandName | instagram | website | category | city | country`
  ("Add your Instagram or your website, so Yard can see what you sell.", "Enter an Instagram handle like @yourshop.",
  "Choose one of Yard's categories.", "Choose a country Yard sells in."); 409 `conflict` "You have an
  application in progress on the website. Finish it there, or clear it, then apply here."; 422 `rule`
  ("Your shop is already approved. Open Studio to manage it.", "Your shop is on hold by Yard…",
  "Demo accounts can't apply to sell on Yard.", "You already have an application waiting for Yard's review…",
  "An account can run up to 3 brands on Yard…", a throwaway or test email address); 403 `forbidden` with
  `fields.email = "unverified"` when the account's email isn't confirmed yet (show the message and a
  "Resend verification email" action, `POST /api/auth/verify-email/request`); 401; 429 (10/min, 20/day).
- **Bot protection:** the body may also carry `turnstileToken`, `hp` and `formStartedAt` (see "Bot
  protection" above). The app sends none of them; it sends `X-Yard-Attest` ("App attestation").
- **Approval:** the applicant gets the email "Your shop is ready" (button "Open Studio") and a push
  (`kind "studio.approved"`, below), and `shopper.brands[].status` becomes `approved`.

### 3. Studio API for the app's v1 screens

All with the brand session `yard_b`, for the **active brand** of that session only (another brand's
id is 404). "Role" lists who may call it (others get 403 `forbidden`).

#### Home

`GET /api/studio/dashboard?days=7|30` (default 7; any member) → `StudioDashboardDto`:

```json
{ "brand": { "id", "handle", "name", "currency": "NGN", "timeZone": "Africa/Lagos" },
  "sales": { "today": SalesWindow, "week": SalesWindow, "month": SalesWindow },
  "series": { "days": 7, "points": [ { "date": "2026-11-15", "orders": 1, "grossMinor": 300000, "netMinor": 300000 } ] },
  "toShip": { "total": 3, "paid": 2, "processing": 1 },
  "lowStock": { "variants": 2, "products": 1, "threshold": 3 },
  "unreadMessages": 4 | null,
  "websitePieces": 5,
  "topProducts": [ { "productId", "title", "currency", "units", "revenueMinor", "image": { "src", "alt" } | null } ],
  "storeViews": { "today": 12, "week": 80, "month": 310 } }
// SalesWindow = { "orders": int, "grossMinor": int, "refundedMinor": int, "netMinor": int }
```

- Paid (captured) orders only, in the brand's currency and **its own calendar** (`timeZone`): today
  is the brand's today; `week` = the last 7 days including today; `month` = the last 30 days
  including today. `series.points` has exactly `days` points, oldest first, today last, zeros
  included. `topProducts` (≤ 5) by units kept in the last `days` days.
- `toShip`: orders Paid or Processing (link to the Orders list, `fulfilment=unfulfilled|processing`).
  `lowStock`: active variants with available stock ≤ `threshold` (link to Products `lowStock=1`).
  `unreadMessages` is null when the role can't read the inbox. `websitePieces`: "New from your
  website" waiting. `storeViews`: storefront views Yard Charts counted (bots and fraud excluded).
- The website's own overview (`GET /api/studio/overview?days=7|30|90`, `StudioOverviewDto` in
  `src/lib/api/contracts/orders.ts`) still works and adds `recentOrders` (the last six orders).

#### Orders

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/orders?fulfilment=&payment=&returns=&q=&before=&limit=` | any | – | 200 `{ items: OrderSummaryDto[], nextCursor: string \| null }` newest first |
| GET | `/api/studio/orders/{id}` | any | – | 200 `{ order: OrderDetailDto }` |
| POST | `/api/studio/orders/{id}/processing` | `orders.fulfil` | – | 201 `{ alreadyProcessing: false, order }`; 200 when already processing |
| POST | `/api/studio/orders/{id}/shipment` | `orders.fulfil` | `{ status, carrier?, trackingNumber?, occurredAt?, note? }` | 201 `{ event, estimate, delivery }` |
| POST | `/api/studio/orders/{id}/cancel` | `orders.fulfil`; a **paid** order also role owner/admin (it refunds the customer) | `{ reason (3–200), restock = true, idempotencyKey }` | 200 `{ …, order }`; 409 when the payment arrived while cancelling (reload and retry) |
| POST | `/api/studio/orders/{id}/refunds` | `orders.fulfil` + role owner/admin | `{ amountMinor, reason (3–200), idempotencyKey }` | 201 `{ refundId, status, duplicate: false, order }`; 200 with `duplicate: true` on a retried key |

- Status tabs (query values): **To ship** `fulfilment=unfulfilled` (includes Paid) and
  `fulfilment=processing`; **Shipped** `fulfilment=shipped`; **Delivered** `fulfilment=delivered`;
  **Cancelled** `fulfilment=cancelled`; **Returns** `returns=open`. Also `payment=pending|paid|failed|partially_refunded|refunded`
  and `q` (order reference contains). Page with `before=<nextCursor>`; `limit` 1–100 (30).
- `OrderSummaryDto`: `{ id, reference, groupReference, checkoutId, brand: { id, name, handle }, customerName,
  shipToPreview: { city, country }, placedAt, currency, subtotalMinor, discountMinor, promoCode, shippingMinor, vatMinor, vatRateBps, serviceFeeMinor, totalMinor, refundedMinor,
  itemCount, previewItems: [{ productId, variantId, name, qty, unitMinor }], states: { merchant, payment, fulfilment, return, dispute }, service }`.
  Order money: `totalMinor = subtotalMinor + shippingMinor + serviceFeeMinor + vatMinor`. `subtotalMinor` is the pieces
  after a promo code; `discountMinor` (0 without one) is what `promoCode` took off them, paid by the shop (Promo codes, above). `serviceFeeMinor` is
  this order's share of Yard's buyer service fee and `vatMinor` its share of the VAT (`vatRateBps` 750 = 7.5%;
  Yard charges no VAT any more, so it is 0 on new orders and only orders placed while it was on carry it). Both are paid by
  the shopper and kept by Yard: **never part of the brand's earnings**. Show them in Studio as "Service fee" and
  "VAT (7.5%)" (only when `vatMinor` is above 0), "paid by the customer to Yard, not part of your earnings", or leave them out; the shopper sees them
  as lines above the total. The rates come from `GET /api/checkout/options` → `charges: { vatRateBps, buyerFeeBps,
  buyerFeeMinMinor, buyerFeeMaxMinor }` (min/max in NGN kobo); docs/DEPLOY.md › Checkout charges has the rules.
  `states.merchant` is the one status to show: `pending_payment | paid | processing | shipped | delivered | cancelled | refund_requested | refunded`.
- `OrderDetailDto` = the summary plus `{ lines: [{ id, variantId, productId, title, qty, unitMinor, discountMinor, returnedQty, restockedQty,
  variantLabel, image: { src, alt, width, height } }], shipTo (full address object), paidAt, cancelledAt, cancelReason,
  deliveredAt, completedAt, refundableMinor, returns[], refunds[], disputes[], timeline[], actions: { canCancel, canRequestReturn, returnWindowEndsAt }, delivery }`
  (exact types: `src/lib/api/contracts/orders.ts`). `variantLabel` is the variant's option values
  ("M / Black"), or empty for a product without options.
- **Mark shipped with tracking:** `POST …/shipment { "status": "shipped", "carrier": "GIG Logistics", "trackingNumber": "GIG123" }`
  (a tracking number needs a carrier: 400 `fields.carrier`). Other statuses: `label_created`, `in_transit`,
  `out_for_delivery`, `delivered`, `exception`, `returned`. 422 `rule` when the order can't take it
  (unpaid, cancelled, already delivered). Notifies the shopper. 300 an hour per brand.
- **Cancel:** only before dispatch (`actions.canCancel`). A paid order is refunded in full and needs a
  recent re-confirmation (403 `fields.reauth`, see §1). `idempotencyKey`: 8–64 chars, a new UUID per tap.
- **Refund** (goodwill or partial, ≤ `refundableMinor`): owner/admin only, always needs the
  re-confirmation. 422 when more than what's left.

#### Products

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/catalog/products?status=all\|draft\|scheduled\|published\|archived&q=&lowStock=1&limit=&offset=` | any | – | 200 `{ products: StudioProductDto[], total, nextOffset: int \| null }` |
| GET | `/api/studio/catalog/products/{id}` | any | – | 200 `{ product: StudioProductDto }` |
| POST | `/api/studio/catalog/variants/{variantId}/stock` | `orders.fulfil` | `{ mode: "adjust", qty: +1 \| -1 \| n, reason?: "adjustment"\|"restock"\|"correction", note? }` or `{ mode: "set", qty }` | 200 `{ variantId, onHand, held, available }` |
| POST | `/api/studio/catalog/products/{id}/status` | `content.publish` | `{ action: "publish" \| "unpublish" \| "schedule" \| "archive" \| "restore", expectedVersion, publishAt? }` | 200 `{ product }` |
| POST | `/api/uploads?purpose=social_post&as=brand` | `content.publish` | multipart, one field `file` | 201 `{ media: { id: "med_…", src, width, height, … } }` |
| POST | `/api/studio/catalog/products` | `content.publish` | `ProductCreateBody` | 201 `{ product: StudioProductDto }` (a draft) |

- `StudioProductDto`: `{ id, slug, brandId, title, description, details[], category, subcategory, tags[], badges[], priceMinor,
  compareAtMinor, currency, images: [{ id, src, alt, width, height, mediaId }], options: [{ name, values: [{ value, hex? }] }],
  variants: [{ id, sku, options: { [optionName]: value }, label, priceMinor, available, inStock, status, onHand, held, priceOverrideMinor }],
  available, processingDays: [min, max] | null, dropId, collectionIds[], publishedAt, createdAt, status, publishAt,
  moderationStatus, moderationReason, version, updatedAt }`. Show stock per variant with `label` (its option
  values) and `available` (= `onHand - held`). Image `src` is cookie-scoped (`?as=brand`).
- **Stock +/-:** `mode: "adjust"` adds `qty` (negative to remove); never below what live checkouts
  hold (422). `mode: "set"` makes on-hand exactly `qty` (a count).
- **Publish/unpublish:** send the product's current `version` as `expectedVersion`; 409 `conflict`
  when it changed elsewhere (reload, then retry). Publishing needs ≥ 1 photo and ≥ 1 variant and a
  brand that isn't `pending_review` or restricted (422 `rule` with the reason).
- **Quick add** is the website's Quick add, same server path, three steps:
  1. upload each photo (≤ 12) with `POST /api/uploads?purpose=social_post&as=brand` (multipart, one
     `file` field, `Content-Length` required, JPEG/PNG/WebP ≤ 10 MB; 10 per 10 min) → `media.id`;
  2. `POST /api/studio/catalog/products` with
     ```json
     { "title": "2–120 chars", "description": "", "categorySlug": "<slug from /api/catalog/categories>",
       "priceMinor": 4500000,
       "options": [ { "name": "Size", "values": [ { "value": "M" }, { "value": "L" } ] } ],
       "variants": [ { "sku": "KACHI-CANDLE-M", "options": { "Size": "M" }, "initialStock": 3 },
                     { "sku": "KACHI-CANDLE-L", "options": { "Size": "L" }, "initialStock": 2 } ],
       "images": [ { "mediaId": "med_…", "alt": "" } ],
       "badges": ["new"], "processingDays": [1, 3] }
     ```
     Options are generic (0–3 options, any names: "Size", "Colour", "Scent", "Volume"…; colour values may
     add `hex`). A product **without options** sends `"options": []` and one variant
     `{ "sku": "…", "options": {}, "initialStock": n }`. SKUs ≤ 64 chars, unique per brand (the website
     builds them as `HANDLE-TITLE-OPTION`, uppercase). Optional: `compareAtMinor`, `subcategory`, `tags`,
     `details`, `collectionIds`. → 201 `{ product }` with `status: "draft"`;
  3. to put it live at once: `POST /api/studio/catalog/products/{id}/status { "action": "publish", "expectedVersion": product.version }`.

#### Balance and payouts (roles owner, admin, finance)

| Method | Path | Success |
|---|---|---|
| GET | `/api/studio/payouts` | 200 `{ currency, balances: [{ currency, pendingMinor, availableMinor, reserveMinor, inPayoutMinor }], account: PayoutAccountDto \| null, payouts: PayoutDto[] (recent), rules: { tier, reserveBps, reserveDays, commissionBps, minPayoutMinor, onHold, holdReason, cooldownUntil } }` |
| GET | `/api/studio/payouts/{id}` | 200 `{ payout: PayoutDto }` |
| GET | `/api/studio/payouts/account` | 200 `{ account: PayoutAccountDto \| null }` |

- Balance = `availableMinor` (can be paid out), pending = `pendingMinor` (still in the hold window),
  plus `reserveMinor` and `inPayoutMinor`. `PayoutDto`: `{ id, brandId, currency, amountMinor, status:
  "requested"|"awaiting_second_approval"|"approved"|"sending"|"processing"|"paid"|"failed"|"rejected"|"cancelled",
  requestedAt, approvedAt, sentAt, paidAt, failedAt, closedAt, batchId, providerRef, stubRecipient, lastError, rejectReason, approvals[] }`.
- Payout account status: `account` null = "Add a payout account" (in the app, below);
  otherwise `{ country, currency, bankCode, bankName, accountName, accountLast4, recipientProvider: "stub"|"paystack"|"bachs", verified, changedAt, cooldownUntil }`.
  `rules.onHold` / `cooldownUntil` explain why payouts are paused.
- Requesting a payout (`POST /api/studio/payouts { amountMinor, idempotencyKey }`) exists; not needed for v1.

#### Payout account (owner only), checked with the bank

Like a Nigerian banking app: choose the bank, type the 10-digit number, the bank's name for the
account appears, the owner confirms and saves. The same flow on the website (Settings › Payouts)
and in the app (Studio › Me).

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/payouts/banks` | owner, admin, finance | – | 200 `{ country: "NG", currency: "NGN", lookup, banks: [{ code, name }] }` |
| POST | `/api/studio/payouts/account/lookup` | owner | `{ bankCode, accountNumber }` (10 digits) | 200 `{ destinationId, accountName, bankCode, bankName, accountLast4 }` |
| PUT | `/api/studio/payouts/account` | owner + re-confirmation | `{ country: "NG", currency: "NGN", bankCode, bankName, accountNumber, accountName? }` | 200 `{ account: PayoutAccountDto }` |

- `lookup` true (payments run on Bachs): the bank list is Bachs' (`GET /v1/reference/banks`, cached
  6 hours per process) and the check creates a Bachs payout destination, which resolves the
  account name with the bank (no fee: Bachs charges per payout). Look up once all 10 digits are in,
  never per keystroke, and not twice for the same bank and number: **10 checks in 10 minutes, 30 a
  day** per member (429 after). Every check is audited (`payout_account.checked`, bank and last 4 only).
- Lookup refusals are field errors: 400 `fields.accountNumber` ("We couldn't find this account at
  that bank…", "The bank couldn't confirm this account for payouts…"); 403 for anyone but the owner;
  409 when this deployment can't check accounts (treat as `lookup` false); 503 the bank check didn't answer.
- Saving checks the account with the bank **again** and saves the bank's name (`accountName` sent
  is ignored), `recipientProvider: "bachs"`, `verified: true`. 403 `fields.reauth = "required"`:
  re-confirm (password: `POST /api/auth/reauth?as=brand { password }`; no password: the provider
  hand-off, as for other money actions) and save again. Payout requests pause 24 hours after a
  change (`cooldownUntil`). 5 saves an hour.
- `lookup` false (no Bachs key): the banks are a short built-in list and the owner types
  `accountName` exactly as the bank has it (required then).

#### Inbox

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/inbox/conversations?filter=open\|unread\|resolved\|spam\|blocked&q=&cursor=` | `inbox.read` | – | 200 `{ items: ConversationSummary[], nextCursor, counts: { open, unread, resolved, spam, blocked } }` |
| GET | `/api/studio/inbox/conversations/{id}/messages?before=&after=&limit=` | `inbox.read` | – | 200 `ThreadDto` |
| POST | `/api/studio/inbox/messages` | `inbox.reply` | `{ conversationId, clientId, kind: "text" \| "image" \| "product", body?, attachmentIds?, productId?, quickReplyId? }` | 201 `SendResult`; 200 on a retried `clientId` |
| POST | `/api/studio/inbox/conversations/{id}/read` | `inbox.read` | `{ upToSeq }` | 204 |
| GET | `/api/studio/inbox/unread` | `inbox.read` | – | 200 `{ conversations: int }` |

Same `ConversationSummary`, `ThreadDto`, `MessageDto` and `SendResult` as the shopper inbox (see Yard
Support above), seen from the brand: the shopper is `conversation.customer: { id, name, photoSrc }`
(photo `?as=brand`), the brand's own messages have `side: "brand"`. Brands only reply to
conversations a shopper started. Photos: upload with
`POST /api/uploads?purpose=inbox_attachment&as=brand&conversationId=<id>` first. Yard Support for the
brand: `/api/studio/support/…` (shapes above).

#### New from your website

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/catalog/website-pieces` | any | – | 200 `{ items: SitePieceDto[], count, mayAdd, site: string \| null, currency }` |
| POST | `/api/studio/catalog/website-pieces/{id}` | `content.publish` | `{ action: "add" \| "skip" }` | 200 same + `productId?`, `published?` |

`SitePieceDto`: `{ id, title, sourceUrl, images: string[] (the site's own URLs), priceMinor, currency, yardPriceMinor,
sizes: string[] (the option values the site lists; may be empty), availability, description, warnings[], status, taken, firstSeenAt, error }`.
"add" copies the photos and creates the product (published when the brand may publish); "skip"
passes for good. 409 when Yard got there first. Show `count` as the badge; hide the buttons unless `mayAdd`.

**Add all / Add selected** (one tap after a big website scan):

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| POST | `/api/studio/catalog/website-pieces/add-all` | `content.publish` | `{ ids?: string[] (1–100, the selected pieces; omit = every waiting piece), idempotencyKey: string }` | 200 `{ items, count, mayAdd, site, currency, accepted: string[], skipped: [{ id, reason }], replayed?: true }` |

- Each piece goes through exactly the single "add" path, one at a time: claimed first (first wins
  against Yard), photos copied, product created as the brand. A piece that fails goes back to
  waiting; show its `reason` on the card (it's also in that piece's `error` on the next GET).
- `idempotencyKey`: 8–80 of `A–Z a–z 0–9 _ -`, a fresh one per tap (a UUID without dashes works).
  Retrying with the same key (a dropped connection) answers with the first result, `replayed: true`,
  and adds nothing twice. Rate limit: 6 batches a minute; one batch per brand runs at a time.
- The response is the refreshed list, so render `items` / `count` from it directly.

#### Suggestions from Yard (Accept all)

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/proposals?status=pending\|all` | any | – | 200 `{ items: ProposalSummaryDto[], total, counts: { pending, accepted, declined, withdrawn, superseded }, nextOffset: null }` |
| POST | `/api/studio/proposals/accept-all` | `content.publish` | `{ ids?: string[] (1–200, the selected ones; omit = every pending suggestion), idempotencyKey: string }` | 200 `{ accepted: string[], skipped: [{ id, reason }], replayed?: true }` |
| POST | `/api/studio/proposals/decline-all` | `content.publish` | `{ ids?: string[], reason?: string (≤ 300), idempotencyKey: string }` | 200 `{ accepted: string[] (the declined ones), skipped: [{ id, reason }], replayed?: true }` |
| POST | `/api/studio/proposals/{id}/accept` | `content.publish` | `{}` | 200 `{ proposal, productId, published }` (one at a time, unchanged) |

- `ProposalSummaryDto`: `{ id, kind: "new" | "edit", status, title, cover, fields[], createdAt, … }`.
- Accept all accepts each suggestion through the single accept, each in its own transaction, so
  versions, stock-as-delta and the audit trail are exactly as one-by-one. Skipped (and still
  pending, with `reason` to show next to the row): an edit whose product changed since Yard
  suggested it ("The product changed since Yard suggested this. Open it to review the changes
  first."), one that fails validation (e.g. a duplicate SKU), or an id that is no longer pending.
- `idempotencyKey` as above: same key = the first result with `replayed: true`, nothing run twice.
  Rate limit: 6 batches a minute (accept-all and decline-all together); one batch per brand at a time.
- Yard is notified once per batch (one notification per Yard admin whose suggestions were answered).
- Decline all needs a confirmation step in the app (the website shows an inline confirm with an
  optional reason). Nothing in the catalogue changes.
- Deep link: the Overview card, the notification and the email for a batch of suggestions open
  `/studio/products/suggestions?focus=accept-all` ("Yard prepared N products for you. Accept all in
  one tap"); the app can route that to its Suggestions screen with Accept all focused.

#### Shop colours

A brand picks two colours, `page` (the background) and `main` (buttons, links, sale prices); every
other colour comes from the server as a `palette`. **Draw the palette, don't work colours out in the
app.** A shop without colours is the classic black shop and looks as it always has.

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/storefront/colours` | any | – | 200 `{ current: { accent, colours, palette }, live: boolean, looks: ShopLook[] }` |
| GET | `/api/studio/storefront/colours/preview?page=%23f5ff00&main=%236d19d9` | any | – | 200 `{ colours, palette }`; 400 for anything but `#rrggbb` |
| PUT | `/api/studio/storefront/colours` | `content.publish` | `{ accent, colours: { page, main } \| null }` | 200 `{ live, version: int \| null, current: { accent, colours, palette } }` |

```json
// ShopLook, in the order to show them. The first six are classic: "colours" is null.
{ "id": "loud", "name": "Loud", "accent": "violet", "colours": { "page": "#f5ff00", "main": "#6d19d9" }, "palette": ShopPalette }
// ShopPalette: every colour is "#rrggbb"; "mainEdge" can be null
{ "tone": "light" | "dark", "page", "ink", "ink2", "surface", "card", "elevated", "line", "lineSoft",
  "main", "onMain", "mainHover", "mainText", "mainEdge", "danger" }
```

- `accent` is one of `violet`, `acid`, `ink`, `ember`, `aqua`, `rose` and is always sent: it is the
  colour of a classic shop, and what an app that doesn't know `colours` shows. To save a look, send
  its `accent` and `colours` back. For "Your own", send the look's or the shop's current `accent`
  with the two picked colours. Colours are `#rrggbb`, any case, kept in lower case. Leaving `colours`
  out is the same as `null`: the classic shop. (Only here. A whole-document save, `PUT
  /api/studio/storefront/draft`, keeps the draft's colours when the key is left out and takes them
  away with `null`, so a client that doesn't know about colours never removes them.)
- A classic shop's own buttons are yellow (`#f5ff00` on `#080808`) whatever its accent, and that is
  what the website's "Your own" starts from. `#080808` with any other button colour is a pair of its
  own, not a classic look: send it in `colours`.
- **One tap, no revision to send.** On a published shop the new colours are live at once (`live: true`,
  `version` = the version shoppers now see): the server publishes what was live with only its
  colours changed, so unfinished edits from the website's editor stay in the draft. Before the
  first publish they wait in the draft (`live: false`, `version: null`): say "Saved. They show when
  you publish your shop." Saving what is already there succeeds and makes no version.
- `live` (GET and PUT) says whether shoppers can see the shop now. It is also `false` for a published
  shop Yard has taken down; its colours are saved as a new version all the same, so `version` is a
  number.
- Refused like Publish, with nothing saved, when the shop is published but may not publish now: 403
  `restricted`, 422 `rule` (suspended, or still in review); show `message`. A bad colour is 400
  `validation` with `fields["colours.page"]` / `fields["colours.main"]` (`page` / `main` on the
  preview). 20 saves a minute, 200 a day; preview 120 a minute (wait until the slider rests).
- **How to use a palette.** `tone: "light"` = dark status bar icons. Text: `ink`, quieter `ink2`, both
  readable on `page`, `surface` (raised blocks), `card` and `elevated` (chips, sheets).
  Hairlines: `line`, `lineSoft`. Buttons and badges: `main` with `onMain` on it, plus a 1px outline in
  `mainEdge` when it isn't null (the button is too close to the page to be seen without one).
  `main` as **text** (links, sale prices) is `mainText`, never `main`, and only on `page`, `surface` or
  `card`: on `elevated` it can fall short, so use `ink` there. `mainHover` is the website's hover; an
  app may use it for the pressed state. `danger` for errors. Used this way every text is at least 4.5:1.

**In the public shop.** `GET /api/catalog/storefronts/{handle}` → `storefront.config` has `colours`
and `palette` **only** for a shop that set them; no keys = classic, use `accent` as before.
`GET /api/catalog/storefronts/{handle}/collections/{collection}` adds the same `storefront: { version,
publishedAt, config }` beside `collection` and `brand`, again only for a shop with colours. Both are
cached for 30 seconds, and a stale copy may be served for a minute more, so after a save draw the
`current` you got back instead of reading them again.
The palette is never stored and saving one is refused (400): leave it out of any config you send back.

Code: `src/lib/storefront/colours.ts` (the rules and the looks), `src/server/catalog/storefront.ts`
(`getShopColours`, `setShopColours`), `src/server/catalog/public.ts` (`publicShopPalette` for the
website's product pages).

**On the website.** `ShopColours` (`src/components/storefront/shop-colours.tsx`) paints the page and
overrides the theme's colour variables for everything inside, so components keep their usual classes
(`bg-acid`, `text-ink`, `border-line`). `ShopScope` puts it round the shop, its collections and its
product pages, with the palette of the very config the page draws; `ShopLoading` does it for their
loading states. The Studio previews use the same `shopColoursProps`. The rest is the "Shop colours"
block in `globals.css`. When you build for these pages:

- Text and chips laid over a photograph get `on-photo`: they keep Yard's dark set and light text.
- A button is `bg-acid text-obsidian` or `bg-purple text-ink`, as everywhere; its text follows the
  shop. Never write a colour (`#080808`, `rgb(8 8 8 / …)`) for the page: use `obsidian`.
- Yard's header is a solid black bar over a coloured page, except at the top of a cover photo. Dialogs,
  menus and toasts render outside the shop and stay Yard's.
- A rule for something outside the shop goes by `data-shop-shown` or `data-shop-cover`
  (`while-shown.tsx`), never `data-shop-colours`: Next keeps the pages you came from in the document,
  hidden, and only those two marks come off while they are.
- Both the editor and onboarding pick colours with `studio/storefront-editor/colour-picker.tsx`.

#### Promotions

`GET` / `POST /api/studio/promotions`, `PATCH` / `DELETE /api/studio/promotions/{id}`: the shop's promo codes. Any
member may read them; owners and admins change them (`canEdit`). See Promo codes, above.

#### Settings: notifications

| Method | Path | Role | Body | Success |
|---|---|---|---|---|
| GET | `/api/studio/settings/notifications` | any | – | 200 `{ push: { orders, messages, lowStock, payouts, ordersEmail } }` |
| PUT | `/api/studio/settings/notifications` | any (their own) | `{ push: { orders?, messages?, lowStock?, payouts?, ordersEmail? } }` | 200 the saved `{ push }` |
| GET / PUT | `/api/studio/settings/emails` | any / owner+admin | `{ nudges: boolean }` | 200 `{ nudges, canEdit }` (Yard's reminder emails to the brand) |
| POST | `/api/studio/push/test` | any | – | 200 `{ devices: int, delivered: boolean }` |

Push choices are per person and per brand (everything on until switched off). What a PUT leaves out
stays as it is. **`ordersEmail`** is "New orders by email": whether this person gets the "New order"
email for this brand (docs/BRAND-EMAILS.md). It sits with the push choices but is about email, and
only members whose role fulfils orders (owner, admin, fulfilment) are ever sent it, so show the
switch to them only. A server from before it leaves the field out: hide the switch then. `push/test` sends
"Studio notifications are on" to the caller's own Studio devices (`devices: 0` means this phone
hasn't registered with `studio: true`; `delivered: false` with devices means the server has no push
sender configured).

### 4. Push for brands

**Register the device as Studio-capable**: `POST /api/devices { "platform", "token", "appVersion", "studio": true }`
(the shopper session is enough; devices belong to the person, not the session). Only devices
registered with `studio: true` get Studio pushes, so an older shopper-only app never receives a
Studio link. Omitting `studio` later keeps the stored value.

Who gets what (active members of the brand, never Yard staff), unless they switched the topic off:

| Event | `kind` | Roles | Title / body | `data.url` | `data.link` |
|---|---|---|---|---|---|
| New paid order | `studio.order` | owner, admin, fulfilment | "New order 🎉 ₦45,000" / "₦45,000, Candle (Large) and 1 more" | `/studio/orders/{orderId}` | `yard://studio/orders/{orderId}` |
| New message (shopper, or Yard Support) | `studio.message` | every role | "New message from Ada" / "Open your inbox to reply." ("Yard Support replied" / "Open Yard Support in Studio to read it.") | `/studio/inbox?thread={conversationId}` (`/studio/support`) | `yard://studio/inbox/{conversationId}` (`yard://studio/support`) |
| Low stock after a sale | `studio.low_stock` | owner, admin, designer, fulfilment | "Low stock: Candle (Large)" / "2 left. Add stock to keep selling it." ("Sold out: …" at 0) | `/studio/products/{productId}` | `yard://studio/products/{productId}` |
| Payout sent | `studio.payout` | owner, admin, finance | "Payout sent: ₦120,000" / "It's on its way to your payout account." | `/studio/payouts` | `yard://studio/payouts` |
| Application approved (to the applicant) | `studio.approved` | the applicant | "Your shop is ready" / "{Shop} is approved. Open Studio." | `/studio` | `yard://studio` |
| Test | `studio.test` | the caller | "Studio notifications are on" | `/studio` | `yard://studio` |

The order body is the order total, the first item with its option values in brackets (none for a
product without options), "×n" for several units, and "and N more" for more items.

FCM message (Android):

```json
{ "token": "…", "notification": { "title": "New order 🎉 ₦45,000", "body": "₦45,000, Candle (Large)" },
  "data": { "scope": "studio", "brandId": "b_…", "link": "yard://studio/orders/mo_…",
            "url": "/studio/orders/mo_…", "kind": "studio.order", "id": "studio.order:mo_…" },
  "android": { "priority": "high", "notification": { "channel_id": "yard_updates", "color": "#F5FF00", "tag": "studio.order:mo_…" } } }
```

APNs body (iOS; `apns-push-type: alert`, `apns-collapse-id: studio.order:mo_…`, see "Push
notifications"), the same keys at the top level:

```json
{ "aps": { "alert": { "title": "New order 🎉 ₦45,000", "body": "₦45,000, Candle (Large)" }, "sound": "default", "thread-id": "studio.order" },
  "scope": "studio", "brandId": "b_…", "link": "yard://studio/orders/mo_…",
  "url": "/studio/orders/mo_…", "kind": "studio.order", "id": "studio.order:mo_…" }
```

On tap: `data.scope == "studio"` → if the brand session isn't open on `data.brandId`, call
`POST /api/studio/session/switch { brandId }` first, then open `data.link` in Studio mode. A shopper
push has no `scope` (handle as before). `id` names the event, so a repeat replaces the earlier
notification (`tag` on Android, `apns-collapse-id` on iOS). Every Studio push is also written to the
server log as one line (`[yard] push: studio <kind> brand=<id> key=<…> users=<n> devices=<n> title="…"`).

**Deep links** the app handles in Studio mode: `yard://studio` (home), `yard://studio/orders`,
`yard://studio/orders/{orderId}`, `yard://studio/inbox`, `yard://studio/inbox/{conversationId}`,
`yard://studio/support`, `yard://studio/products`, `yard://studio/products/{productId}`,
`yard://studio/payouts`. Shopper pushes keep using `data.url` paths as before.

### 5. Data and migration

Migration `0026_studio_app`: `push_devices.studio boolean not null default false`, and the table
`studio_push_preferences (user_id, brand_id, orders, messages, low_stock, payouts, updated_at)`,
primary key (user_id, brand_id). Applied at boot like every migration.
