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
  Its steps are reported to the funnel as the website's setup steps (activity.md).
- **Studio mode** (`StudioStore`, `StudioRootView`): default into Studio when a brand has
  `canOpenStudio`, remembering the last mode and brand per account. Every Studio call goes through
  `StudioStore.call`, which switches (`POST /api/studio/session/switch`) first and once more on a 401;
  a 401 from the switch itself asks for sign-in. Tabs: Home, Orders, Add (Quick add), Products, Me.
- **Home** (`StudioHomeView`, pieces in `StudioHomeParts`, shared with Admin Home): a wallet. The violet card is
  inset 8pt from the screen's left, right and top edges, under the status bar (corners 47pt, 28 on a phone
  with square ones). Only three things are on it: the shop's icon (opens Me), a bare 28pt message icon (acid
  dot when something is unread) and the figure: "30-day sales" with the eye, then the amount at 52pt in whole
  units (`StudioHomeAmount`; VoiceOver reads the exact price). Its bottom edge is 404pt from the top of a
  393x852 phone and the same share (47%, 300 to 440pt) of any other (`StudioHomeScreen`), whether it is
  loading, zero or hidden (`testCardEndsAtOneLevel` accepts 396 to 412; `testCardTakesTheSameShareOfASmallScreen`;
  `testOnlyThreeThingsDrawOnTheCard`). Under it: a banner (`StudioTopBanner`: notifications off, else courier pickup), three round quick actions (Share shop, Add
  product, Payouts), the one prompt (`StudioHomePromptCard`, "Accept all" is a tap, never a drag), Orders and
  This week (refunds and the week's count are read by VoiceOver, not drawn), then To do and Your shop as plain
  rows. `StudioHomeScroll` turns the pull to refresh spinner white, for that scroll view only.
  `StudioStore.home` keeps the last figures: coming back shows them while they refresh quietly, and only a
  first load shows the bars. `YardTabBarFade` fades the content out under the floating bar (118pt).
  Admin Home is the same card with the admin's initials and a close X: "30-day platform sales" in the largest
  currency ("Also £1,250" under it: one line, two currencies at most, then "and 2 more"), or "30-day orders"
  with no eye when nothing sold. A role that can't read the overview gets a card just as tall as its top row, and one with fewer than two pages no quick actions.
- **Hide amounts** (`HiddenAmount.swift`): one device preference, `yard.amountsHidden` (default shown), for
  Studio Home, Me's balance card, the Payouts screen and Admin Home. `AmountsEyeButton` flips it. While
  hidden the real figure is not in the view: `HideableAmount` draws a blurred decoy of constant length
  ("₦000,000") and VoiceOver says "Amount hidden"; `HideableAmountLine` hides only the money in a line
  ("Also" stays). Home's big figure (`StudioHomeFigure`) draws the same decoy, and tapping it does what the
  eye does. Counts stay visible, and an Admin figure that counts orders has no eye. Any new sum of money on
  these screens goes through one of these.
- **Admin sign-in** (`AdminStore.openAdmin()`, words in `AdminHandoff`): no screen of its own. `yard://admin`
  (or "Sign in to Yard Admin") with a session opens Admin Home; without one the website's sign-in page opens at
  once in the private browser window, over whatever is on screen, and Admin Home opens only when the exchange
  succeeds. One sign-in at a time: opening again while the page is open does nothing. Anything else leaves the
  person where they were with a toast (`AdminStore.notice`): closed ("Sign-in wasn't finished.", neutral), not
  linked, below iOS 17.4, couldn't open, or the refusal's words in `AdminHandoff.messages`. Anyone can open the
  link, so none of these words say "Admin". When the site's apple-app-site-association doesn't name the app,
  iOS closes the page at once and still reports `canceledLogin`: `AdminHandoff.isNotLinked` reads the error's
  texts ("associated", "webcredentials", also in underlying errors). If Apple gives no such text it counts as
  closed. A session that ends while Admin is open closes it ("You've been signed out."); one that had already
  ended when Admin opened goes to the sign-in page. Signing out closes Admin without a word. The root shows one
  sheet or cover at a time: to open, Admin closes the root's sheet (shopper sign-in) and Around's list, but it
  closes no other cover (Quick add may hold a half-typed product). The browser and
  the session calls are behind `AdminGateway`, so `AdminOpeningTests` open nothing.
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
- **Shop colours** (`ShopColours/`, website: the storefront editor): Me › Settings › Shop colours
  (`StudioRoute.shopColours`), a row only for members with `content.publish` (once the brand session says
  so). Top to bottom: the shop drawn small in the picked colours (`StudioShopPreview`: its own cover, else
  its first piece's photo, name, Shop button, two pieces with a photo, live ones first; missing ones are
  plain blocks), the looks as dots (outer ring = buttons, centre = page; the picked one bigger, ringed,
  named, kept in the middle, haptic), "Your own colours" with the system colour picker for Page and
  Buttons, and Save pinned at the bottom (off until something changed).
  - `GET /api/studio/storefront/colours` gives the current colours and the looks, each with its palette
    (one that can't be drawn is dropped). `GET …/colours/preview?page=&main=` works out a mixed pair,
    300 ms after the last change; until it answers the page and buttons are as picked with black or white
    text (`ShopPalette.guess`), and is asked again when the mix is picked again. A mix that is nobody's
    look is kept as a first dot, "Yours", while the seller tries others; one that is a look, the classic
    ones included (their page and button colour), becomes that look.
  - `PUT /api/studio/storefront/colours` `{ accent, colours | null }` changes only the colours: live at
    once ("Your shop has its new colours.", and the brand page opens in them) or, for a shop not published
    yet, "Saved. They show when you publish your shop.". A refusal shows the server's words and keeps the
    choice. Leaving with an unsaved choice drops it.
  - `palette.mainEdge` (buttons too close to the page): a quiet line says they get an outline. Never blocks.
  - The model takes its calls as `StudioShopColoursService`. Tests: `YardTests/ShopColoursTests.swift`;
    pictures: `ShopColoursSnapshotTests.swift`.
- **Send feedback** (Me, under Yard Support): the shared `SendFeedbackSheet`, sent as the brand that is open
  (`POST /api/feedback?as=brand`; activity.md). Studio and Admin record no shopper activity.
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
    courier-ready banner for shipping.manage members; dismissed until the app restarts. On Home and Orders
    it waits while the notifications banner is up (`StudioTopBanner`).
- **Promo codes** (`PromoCodes/`, website: Studio › Promotions): Me › Settings › Promo codes
  (`StudioRoute.promoCodes`). The row shows once `GET /api/studio/promotions` has answered
  (`StudioPromoCodesSupport`, asked by Me); a 404 (an older server) keeps it hidden.
  - `StudioPromoCodesView`: the shop's codes, active first (discount, what it covers, days, uses and sales,
    status). Tap = the form; hold = Copy code, Pause / Resume, Delete (asks first). Only the owner and admins
    write (`canEdit` in the answer, else the role); everyone else reads.
  - `StudioPromoCodeEditor` (a sheet): code, internal note, percentage or fixed amount in the shop's currency, all
    products / one collection (`GET /api/studio/catalog/collections`) / chosen products
    (`StudioPromoProductsSheet`), first and last day, total uses, once per customer; for a code that exists also
    Paused and Delete. A used code shows its code, discount and products without letting them change. Used while
    the form was open, the server refuses the change (409): the form reads the code again, puts those fields back
    and keeps the rest as typed.
  - `StudioPromoCodeRules` holds the rules, in the website's words. `body`: POST sends everything, PATCH only what
    changed (`null` empties the end date or the limit). Days are the shop's (its dashboard's time zone), kept as
    "yyyy-MM-dd". Tests: `YardTests/StudioPromoCodeTests.swift`.
  - What a code took off an order: the "Promo CODE" row under Items in the order (orders.md, bag.md).
- **Notifications** (`StudioNotificationSettingsView`): the four push switches, and under New orders
  "New orders by email" (`ordersEmail`), shown only when `GET /api/studio/settings/notifications` carries it.
  `StudioPushPrefsEnvelope` reads the field inside `push` or next to it and sends it back in the same place; a
  server without it never receives it (its body is strict). While notifications are off for the app a card
  on top says so; its "Turn on" does what the banner's does.
- **Asking for notifications** (`StudioNotifications.swift`; the rule is `StudioNotificationsRule`, pure). Only
  members the brand sends at least one push to (`StudioPushTopic`, the server's TOPIC_ROLES; a viewer isn't
  asked), and in the words for what they get: orders, else messages and payouts.
  - Never answered: the **system popup** by itself, in Studio and while shopping, with no sheet of ours. "Not
    now" on the shopper's sheet doesn't hold it back, and that sheet isn't shown to them.
  - Refused before: "Notifications are off" (a system alert) in Studio, at most once in 7 days per phone
    (`yard.push.studioAskedAt`); "Don't Allow" on the popup starts the 7 days too, and so does switching them
    off in the phone's settings. "Turn on" opens Yard's own notifications page in the Settings app. It closes by
    itself once they are on, or when Studio closes.
  - Both wait for a screen left alone for 1.5 s (`StudioQuietScreen`) with nothing in the way: a sheet, cover,
    alert or web page, sign-in, Welcome, checkout, the keyboard, a system prompt (`StudioNotificationsHost`).
  - The **banner** (`StudioTopBanner`, top of Home and Orders) stays while they're off; X closes it until the app
    restarts. "Turn on" (`YardPushCenter.turnOn`) shows the system popup while it still can, else that Settings page.
  - Back from Settings with them on, the banner and the card in Me go by themselves and the phone registers.
  - Tests: `YardTests/StudioNotificationsTests.swift`; the banner on Home in `StudioHomeSnapshotTests` (`studio-home-notifications`).
- **Push**: `POST /api/devices { platform: "ios", token, appVersion, studio }` on sign-in / new token /
  Studio access change; `DELETE /api/devices` before sign-out. Taps with `scope: "studio"` open
  `link` (or `url`) via `StudioLink`, switching brand (`brandId`) and mode. `yard://studio/…` URLs too.

## Gaps
- Push: the app registers its **APNs** device token and the server sends iOS notifications straight to
  APNs (no Firebase on iOS). Needs the server's `APNS_*` settings (docs/DEPLOY.md › iOS pushes) and the
  Push Notifications capability (`aps-environment` entitlement, already in Entitlements/).
- Payout requests stay on the website (v1). The payout account is set in the app (Nigerian banks).
- Inbox: text replies only (no photo replies yet).
