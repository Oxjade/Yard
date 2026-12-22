# Studio in the app (iOS)

Contract: `docs/APP.md` › "Studio in the app" (server f235247). Code: `Yard/Features/Studio/`.

## Flow
- **Role screen** (`RoleChoiceView`, full screen from `RootView`): shown for a signed-in account with no
  recorded choice (per account, on this device) and no brands. Shop → straight in (Welcome is skipped).
  Sell → the short application. Demo accounts never see it.
- **Application** (`SellerApplicationView`, rules in `SellerApplicationForm`): name (live label) →
  Instagram/website (scan hint) → category chips (`GET /api/catalog/categories`) → city/country
  (locale default) → slide to submit → confetti. 400 field errors jump to their step; 409 offers the
  website; 422 shows the rule (and "Open Studio" when already approved). Pending shows on You.
  "Skip now, finish later": steps 1–4 have **Skip** (`YardButton(.secondary, fullWidth: false)`
  beside Continue, as in Welcome), which moves on without checking and keeps what was typed. On the
  last step a row whose step isn't complete (`SellerApplicationForm.status(of:)`, the same
  `problem(at:)` rules as Continue) shows a `Tag(.danger)` "Missing" (nothing given; the country alone
  doesn't count) or "Check this" (given but wrong) and reads Add / Fix instead of the pencil; tapping
  opens the step as before. Instagram and Website both belong to the link step: Missing on both when
  neither is given, else Check this only on the wrong one. While anything is missing, the slider
  is locked (`locksWhenDisabled`) with "Add the missing details to apply"; a tap (or VoiceOver's
  action) runs `submit()`, which sends nothing and opens the first unfinished step. Once complete:
  "Slide to apply" with the "»" idle hint (as checkout's Slide to pay) and no success before the
  server answers (`celebratesOnComplete: false`): the knob waits, springs back on a refusal.
- **Studio mode** (`StudioStore`, `StudioRootView`): default into Studio when a brand has
  `canOpenStudio`, remembering the last mode and brand per account. Every Studio call goes through
  `StudioStore.call`, which switches (`POST /api/studio/session/switch`) first and once more on a 401;
  a 401 from the switch itself asks for sign-in. Tabs: Home, Orders, Add (Quick add), Products, Me.
- **Home** (`StudioHomeView`, pieces in `StudioHomeParts`, shared with Admin Home): the violet hero holds the
  greeting (`studioHomeGreeting(hour:)`: morning before 12, afternoon before 17, evening after; Admin adds the
  role, "Good evening · Owner"), the figure's label with the eye and the Today / Week / Month picker, the
  46pt amount, the pill on its own line ("+₦300,000 past week" draws an acid arrow, then the rest) and the
  round quick actions (first one a white disc). Its bottom edge sits about 404pt from the top of a 393x852
  phone at the default text size and stays there while loading, with no sales and with amounts hidden:
  loading blocks keep the height of the words they stand for (`testHeroEndsAtOneLevel` accepts 396 to 412).
  An Admin role with no figure or fewer than two pages gets a shorter hero; a figure with nothing in its
  pill (orders, today) keeps the pill's line. Under it, 16pt down: the pickup banner, the one card
  (`StudioHomePromptCard`, "Accept all" is a tap, never a drag), Orders and Weekly activity, the to-do
  rows, Your shop, best sellers.
- **Hide amounts** (`HiddenAmount.swift`): one device preference, `yard.amountsHidden` (default shown), for
  Studio Home, Me's balance card, the Payouts screen and Admin Home. `AmountsEyeButton` flips it. While
  hidden the real figure is not in the view: `HideableAmount` draws a blurred decoy of constant length
  ("₦000,000") and VoiceOver says "Amount hidden"; `HideableAmountLine` hides only the money in a line
  ("past week" stays). Counts stay visible, and an Admin figure that counts orders has no eye. Any new sum
  of money on these screens goes through one of the two.
- **Admin sign-in** (`AdminSignInView`; look in `AdminSignInContent`, states in `AdminSignInStatus`): the same
  hero at the same level, what the button opens, one button above the home indicator. A person closing the
  page is neutral ("Sign-in wasn't finished"). When the site's apple-app-site-association doesn't name the
  app, iOS closes the page at once and still reports `canceledLogin`: `AdminHandoff.isNotLinked` reads the
  error's texts ("associated", "webcredentials", also in underlying errors) and the screen says "Sign-in
  couldn't open". If Apple gives no such text it shows as closed. Refusals keep `AdminHandoff.messages`;
  the screen's own words, and the app's own failures, never say "Admin". Closing it while the code is being
  exchanged keeps it closed.
- **Icons**: Studio and Admin draw `YardIcon` (Phosphor, `scripts/app-icons`): regular at 20 to 22pt, bold only
  for small glyphs, fill only for the selected tab and status marks. Shared components draw their own marks
  (error state, sheet close, toast, slider, verified tick, field error, "Use my current location", bank and
  photo placeholders) from the set in `\.yardIconSet`, which the Studio and Admin roots, the shop application
  and the "What brings you to Yard?" screen set to `.yard`; the shopper app keeps SF Symbols.
- **Money actions** (cancel/refund): a 403 `fields.reauth` shows an inline re-confirm: password
  (`POST /api/auth/reauth?as=brand`) or the provider via `ASWebAuthenticationSession` on
  `app-start?client=ios&actor=brand` + `app-exchange`, then `POST /api/auth/brand/switch` back to the
  active brand if needed, then the same idempotency key is retried.
- **Payout account** (`StudioPayoutAccountView`, rules in `StudioPayoutAccountLogic`): Me's balance card
  shows bank •••• last4, the account name, Verified, and the 24-hour cooldown; owners get Add / Change
  (others a read-only line). Full screen, two steps: bank (searchable `GET /api/studio/payouts/banks`) →
  10-digit number (grouped 4-3-3). At 10 digits, after 300 ms, `POST /api/studio/payouts/account/lookup`
  (cancelled if the bank or number changes; an answered pair is never asked again) shows the bank's
  name in a confirmation card. `lookup: false` or a 409 shows a "Name on the account" field instead.
  Save: `PUT /api/studio/payouts/account`; a 403 `fields.reauth` shows the same inline re-confirm as
  the money actions, then the same body is retried. Success bumps `dataVersion` (Me reloads).
- **Shipping** (`Shipping/`, website `/studio/shipping`): Me › Settings › Shipping (`StudioRoute.shipping`),
  also `/studio/shipping` links (`#courier-pickup` opens the pickup screen on top).
  - `StudioShippingView`: `GET/PUT /api/studio/shipping`. Editable (shipping.manage): ships-from country
    and city, free store pickup + pickup point, handling days, cutoff, ship days, each zone's switch (and a
    custom zone's name), Standard/Express per zone (switch, name, transit days, price, "free over").
    Read-only, kept as received on save, edited on yardstore.space (links shown): a zone's countries, adding
    or removing zones, extra price tiers, closures; holidays are Yard's. PUT replaces the whole profile, so
    `StudioShippingRules.body` writes the edits over the zones/methods/rates/closures exactly as received
    (ids, carrier labels, tiers and unknown keys kept); the top level carries only the strict body's keys.
    No profile (404) → the server's sentence and "Set up on yardstore.space" (as the web).
  - `StudioCourierPickupView`: `GET/PUT /api/studio/shipping/courier`. Contact name (PICKUP_NAME_RE),
    phone, optional email ("" = the brand's account email), country (read-only), street, city, state,
    weight (kg in the field, grams on the wire), box L×W×H. "Use my current location" (`UseMyLocationButton`
    `actor: "brand"`: device geocoder, else `POST /api/geo/reverse?as=brand`) fills empty fields and sends
    lat/lng with the save (both or neither; dropped when the city or street no longer match). 400 field
    errors land on their fields; `notice`, verified/formatted address, blocker, sandbox and Yard's city
    pickup point (`city_default`) show as on the web.
  - `StudioCourierReadyBanner` (Home first under the hero, Orders under the title, Shipping): the website's
    courier-ready banner for shipping.manage members; dismissed until the app restarts.
- **Push**: `POST /api/devices { platform: "ios", token, appVersion, studio }` on sign-in / new token /
  Studio access change; `DELETE /api/devices` before sign-out. Taps with `scope: "studio"` open
  `link` (or `url`) via `StudioLink`, switching brand (`brandId`) and mode. `yard://studio/…` URLs too.

## Gaps
- Push: the app registers its **APNs** device token and the server sends iOS notifications straight to
  APNs (no Firebase on iOS). Needs the server's `APNS_*` settings (docs/DEPLOY.md › iOS pushes) and the
  Push Notifications capability (`aps-environment` entitlement, already in Entitlements/).
- Payout requests stay on the website (v1). The payout account is set in the app (Nigerian banks).
- Inbox: text replies only (no photo replies yet).
