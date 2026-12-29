# Studio in the app, and "Sell on Yard"

Contract: website repo `docs/APP.md` › "Studio in the app" (+ "Push notifications"), server commit
f235247. Everything here calls only those endpoints. The iOS app has no Studio yet; this is the
reference for it.

Code: `features/sell/` (role screen, short application, You card) and `features/studio/` (store,
API, shell, screens). Shared pieces in the design system: `designsystem/Haptics.kt`
(`rememberYardHaptics()`), `designsystem/components/SlideToComplete.kt`, colour tokens
`violetFill` (#9452FF) / `onVioletFill`.

## Category-neutral

Never a hard-coded category list or apparel words: category chips come from
`GET /api/catalog/categories` (in the server's order, `slug` sent); copy says products / pieces /
shop; option names are free text (Size is one of many: Colour, Scent, Volume…), products may have
no options.

## 1. Shop or sell (`RoleSelectionView`)

- Full screen, shown by `RootView` over everything when `StudioStore.needsRoleChoice`: signed in, not
  the demo shopper, no brand memberships, and this account never answered on this device
  (`StudioPrefs.roleChoice`, SharedPreferences `yard.role.<userId>`). That covers new sign-ups
  (`SignInView` closes so the root can ask) and existing accounts that never chose.
- Two bold cards with animated, native illustrations (`features/sell/SellIllustrations.kt`):
  **Shop on Yard** (acid): three product cards fan out behind a shopping bag with depth, a price tag
  swings on a string, sparkles twinkle, a slow bob. **Sell on Yard** (black, violet glow): a shopfront
  whose awning ripples, an "OPEN" sign that flips, a parcel that pops out and hops, a sales sparkline
  that draws up. Entrance is a staggered spring; idle loops are low amplitude; pressing a card tilts
  it in 3D toward the finger with the art's layers shifting by depth (parallax) and a tick. Geometry
  is cached (`drawWithCache`), motion is read in the draw phase only (no recomposition), loops stop
  when not composed, and reduced motion shows the final pose. Back = shop.
- Shop → straight in. If this device never did the Welcome picks (`AuthOnboarding.onboarded`), one
  optional, skippable "Pick what you're into" step (categories via `WelcomeModel`, saved to
  `AuthOnboarding.interests`, marks onboarded). Otherwise no step at all.
- Sell → `StudioStore.openApplication()`.

## 2. The short application (`SellApplicationView`, `SellApplicationModel`, `SellRules`)

One question per screen on bold full-bleed colour (violet, acid, violet, acid, then black), a springy
progress bar with "n/5", big inputs, black pill "Continue". Each step is validated with the server's
own rules (`SellRules`, mirrors `studioApplyBody`) before it moves on; a reject haptic and the
sentence under the input otherwise.

1. "What's your brand called?" (2–40) with a live preview card of the shop on Yard.
2. "Where can we see your stuff?" Instagram / Website toggle (one is enough; the `@` is a prefix,
   handles and instagram.com links accepted). With a website: "We'll pull in your products…".
3. "What do you sell?" multi-tap category chips with tick haptics. **The API takes one category: the
   first chip tapped is the primary and is the one sent** (marked ★); the others are not sent.
4. "Where are you based?" city + country chips (the 11 countries the API accepts, flags, names in
   the phone's language); the country defaults to the phone's region when Yard sells there.
5. Review (tap a row to edit) → **Slide to apply** → `POST /api/studio/apply` (blank optional
   fields omitted: the body is strict). The slider uses `SlideToCompleteStyle.Dark`: an always-dark
   track (#0B0B0B light theme, #161616 dark) with a white 10% hairline, a light label with a slow
   shimmer (idle only, off under reduced motion), a faint white fill behind the knob, three faint
   chevrons that fade as it moves and a solid acid knob (no glow). The footer sits on the screen colour
   with a soft top fade over the scrolling content. Every other slider keeps the acid style.

**Skip now, finish later.** Steps 1–4 have **Skip** beside Continue (`YardButton(Secondary,
fullWidth = false)`, as in Welcome): `SellApplicationModel.skip()` moves on without checking and
keeps everything typed; no error shows for a skipped step. On the review, each row's state comes from
`SellRules.status(step, answers)` — the same `SellRules.problem` checks Continue runs (one source of
truth, unit-tested): Complete (as before, "Edit"), Missing (nothing given; the country alone doesn't
count, it defaults to the phone's region) → a `Tag(Danger)` "Missing" in place of the value and
"Add", Invalid (given but wrong) → the value plus a "Check this" tag and "Fix". Tapping the row opens
that step as Edit did. While `SellRules.isComplete` is false the slider is locked (`locksWhenDisabled`):
a lock on the knob and the label "Add the missing details to apply"; a tap (or TalkBack's action)
runs `submit()`, which sends nothing and opens the first unfinished step. Once complete: "Slide to
apply" with the "»" idle hint (as checkout's Slide to pay), no long-press, and no success before the
server answers (`celebrate = false`): the knob waits with a spinner, springs back on a refusal.

Then "You're on the list. We'll review {Brand} and let you know." on acid with an animated
"ON THE LIST" tag stamp (slams down with a squash and shake, bursts confetti, then sways; static
under reduced motion; Quick add's success uses the same stamp with "LIVE") and a success haptic; when `websiteScan.status`
is `started` it adds "We'll pull in your products from {site}…". "Back to shopping" re-reads the
session (the new shop appears in `shopper.brands` as `pending_review`).

Errors: 400 `fields.*` jump back to that step with the server's sentence; 409 (an application in
progress on the website), 422 (already approved, on hold, demo) and others show the server's words
above the slider; 429 → "That's a lot of tries…"; offline → the network sentence. The slider springs
back. If `GET /api/studio/apply` already has one waiting, the flow opens on "You're already on the
list." A rejected application pre-fills the name.

You tab (`YouSellerCard`): "{Brand}: in review" (violet, Open Studio), "Run {Brand}" (members,
Switch to Studio), or "needs changes" + `reviewNote` with Apply again.

Steps go to `POST /api/funnel` once per opening (`SellRules.funnelStep`: `brand`, `business`, `publish`, then
`submitted`, or `submit_failed` with a code); an application that is already waiting sends nothing. See
[activity.md](activity.md) › Funnel.

## 3. Studio mode

### Sessions (`StudioStore`, app-scoped, `LocalStudioStore`)

- Brands: `GET /api/session` → `shopper.brands[]` (`ShopperBrand`: id, handle, name, logoSrc,
  initials, role, status, canOpenStudio). Studio shows for brands with `canOpenStudio`.
- Mode: after sign-in / launch, Studio opens by default when the account has a Studio-capable brand,
  unless the person last chose shopping (`StudioModeRules.initialMode`, remembered in
  `yard.studio.mode`). The brand is the remembered one (`yard.studio.brand`) or the oldest that can
  open. Switch: You › "Switch to Studio" (and the seller card); Studio › Me › "Switch to shopping".
  The shopping shell stays composed (tabs keep their state) but is hidden while Studio shows.
- Brand session: `StudioStore.call { }` runs `POST /api/studio/session/switch { brandId }` before
  the first Studio call and whenever the active brand changed; on a 401 from any `/api/studio/…`
  call it switches again silently and retries once; a 401 from the switch means the shopper session
  is gone (session re-read, `StudioSignedOut`). The switch's `profile.permissions` hide actions
  (`orders.fulfil`, `content.publish`, `inbox.read`, `inbox.reply`); payouts only for owner, admin,
  finance.
- Several brands: the brand mark (Home) or Me › Switch brand opens the picker sheet; a change bumps
  `StudioStore.generation`, which reloads every Studio screen.
- Sign out (Me): the app's normal sign-out; `YardApp` registers a before-sign-out step so the order
  is `DELETE /api/devices`, `POST /api/auth/sign-out?actor=brand`, then `?actor=shopper`.

### Shell (`StudioRootView`, `StudioNav`)

The shopper app's own floating pill (`TabPill`): the same glass capsule, 5dp inset, 58×48dp
buttons, 22dp icons, no labels and the acid selection; only the tabs differ (Home, Orders,
Products, Me). No centre Add: Quick add opens from Home's "Add product" tile and the Products
header (+), both `nav.select(StudioTab.Add)` as before. One stack per tab (plain state, no NavHost), push/pop slides
(instant under reduced motion), system back pops, then goes Home, then backgrounds the app. Tablets:
a centered readable column.

### Home (`StudioHomeView`, `StudioHomeHero.kt`, `StudioHomeParts.kt`)

One `GET /api/studio/dashboard?days=7`. Colours are tokens only (`Color.yard.studio*` in Theme.kt): card =
`violetFill` #9452FF, canvas `bg`, cards `surface`, discs `surface2`, the main action `ink`. Acid only as
traces: the active tab and the unread dot. No range picker, no greeting, no change pill.

- **The violet card** (`HomeHeroSurface`): inset 8dp left, right and top, corners 47dp (28dp when the status
  bar is 24dp or less, as such screens have squarer corners). On it only the shop's round avatar (opens Me, or the brand picker with several shops),
  a bare 28dp message icon (dot when `unreadMessages > 0`; no disc behind it, 44dp to touch) and, centred,
  "30-day sales" with a bare 18dp eye over the net amount.
- **The level:** the card ends 47.4% down the window, clamped to 300..440dp (`homeHeroLevel`): 404dp on
  393x852. It is the same while loading, with no sales, hidden, when loading failed, and in Admin. `HomeScreensUiTest` measures it
  (`HOME_HERO_TAG`). For an Admin role with no figure, or when Admin's figures failed, it is the top row alone.
- **The amount** (`HeroAmount`): 52sp semibold in whole units, never the kobo (`HomeFigure.drawn`). It shrinks
  as one piece to fit its line. Text scale on the card stops at 1.3. TalkBack reads the exact amount. A tap on
  it does what the eye does.
- **Quick actions** under the card: Share shop (not without a handle), Add product (the contrast disc),
  Payouts (owner, admin and finance: `BrandMember.seesPayouts`). Four (Admin) go two by two when a word would
  no longer fit its column (`homeActionGrid`).
- **One card** (`HomeActionCard`, closable for the visit): restricted → Message Yard Support; suggestions
  waiting → "Yard prepared N products for you" + Accept all; in review → Add a product; no orders in 30 days
  → Share shop. Only Accept all keeps the slide look; the others are a plain ink pill.
- **Two equal cards**: Orders (past 30 days; opens Orders; TalkBack also reads the refunds) and This week
  (seven bars, today violet, a day with nothing is a faint dot; they grow in, instantly under reduced
  motion).
- **To do**: plain rows (suggestions when the card is closed or shows something else, orders to ship, low
  stock, unread messages, new from your website), "All caught up" when empty. **Your shop**: shop views and
  top products.
- The page fades into the canvas under the floating tabs (`HomeBottomFade`).
- **Loading** (`HomeBalance`): two bars where the label and the amount go, the rest as skeletons. A refresh
  keeps what is on screen and shows a white ring on the card. Error with retry (the bars stay, still), pull
  to refresh.
- **Status bar icons** (`HomeStatusBarIcons`): white in the light theme only while the violet is behind them,
  the status bar is 40dp or taller and the window isn't wide. Under a short bar the round corners leave the
  clock on the canvas, so the icons stay dark there.

Admin Home is the same page from the same parts: initials and a bare close icon on the card, "30-day platform
sales" (other currencies on one line under it: "Also £12,500 · $300 and 2 more"), or "30-day orders" when
nothing was sold, the role's pages as quick actions.

### Hidden amounts (`AmountPrivacy.kt`)

The eye button next to the two Homes' balance and "Available balance" hides money, as bank apps do. One
preference on the phone (`yard.amountsHidden`, shown by default) for all of them.

- Hidden: Studio Home (balance, refunds, best sellers), Admin Home (balance, other currencies), the balance
  card and payout amounts on Me and Payouts. Counts (orders, views) stay. Admin's own Payouts screens stay
  readable: approving needs the figure.
- The real figure is **not composed** while hidden. What is drawn is the currency symbol and a fixed
  stand-in (`000,000`, always the same length) under a blur, so neither digits nor size show.
  `Modifier.blur` does nothing below Android 12, so there it is six dots (`LocalBlurSupported`), never
  digits.
- TalkBack reads "Amount hidden" (a line: "Amount hidden, refunded"). The button says "Hide amounts" / "Show
  amounts" and has 44dp to touch.
- New money on these screens goes through `PrivateAmount` (an amount) or `PrivateLine` ("₦… pending").

### Icons

Studio and Admin draw only `YardIcons` (Phosphor, as on the website): regular, bold for small marks
(arrows, ×, +), fill for the selected tab and status marks. Shared components (`YardSheet`, `YardTopBar`,
`EmptyState`, `Toast`, …) take theirs from `LocalYardGlyphs` (`YardGlyphs.kt`): the shopper's icons by
default, `YardGlyphs.Studio` inside `StudioRootView` and the admin layer.

### Orders (`StudioOrdersView`, `StudioOrderDetailView`) — tracking style

Tabs New (`fulfilment=unfulfilled`), To ship (`processing`), Shipped (`shipped`), Done (`delivered`
+ `cancelled`, two queries merged newest first) with badges from the dashboard's `toShip.paid` /
`toShip.processing`; paging by `before`. Detail: black card with reference, status, total and a
received → preparing → shipped → delivered progress line (times from `paidAt`, the timeline,
`deliveredAt`); items with their option values (`variantLabel`), then "Promo CODE −₦x" when a code took something off
(`discountMinor` > 0) and shipping; the customer and address (the
free-form `shipTo`). Actions by permission: Start preparing (`/processing`), carrier + tracking then
**Slide to mark shipped** (`/shipment { status: "shipped" }`, a tracking number needs a carrier),
Cancel (reason, restock switch, new idempotency key per tap, only when `actions.canCancel`), Refund
(owner/admin, ≤ `refundableMinor`). **Re-confirm:** a 403 with `fields.reauth = "required"` opens
"Confirm it's you": the password (`POST /api/auth/reauth?as=brand`) or each provider in
`fields.reauthWith` (Custom Tab sign-in with `actor=brand`, then `POST /api/auth/brand/switch` to keep
the fresh re-confirmation on this brand), then the action runs again.

### Add (`StudioQuickAddView`) — Quick add

Photos (library via the photo picker or the camera, each through the profile photo's square crop,
`YouPhotoCropDialog`; up to 12; first is the cover) → name + category chips (when they can't be
loaded: "Couldn't load this" with Try again) → price (brand currency
from the dashboard) → options & stock (0–3 generic options, values as chips, stock stepper per
variant; no options = one stock count) → review → **Slide to publish**: `POST /api/uploads?
purpose=social_post&as=brand` per photo, `POST /api/studio/catalog/products` (a draft; SKUs
`HANDLE-TITLE-OPTION`, uppercase, ≤ 64, unique), then `POST …/{id}/status { publish }`. A brand in
review/restricted or without `content.publish` gets "Slide to save draft"; a publish refusal keeps
the draft with the server's reason. Success: "It's live." with confetti and **Share link**.

### Products (`StudioProductsView`)

Search (debounced), All / Live / Draft / Low stock, rows with Live/Draft pill and stock, paging by
offset. "New from your website (N)" banner → list with Add / Skip (`mayAdd`, 409 handled). Detail:
stock per variant with − / + (tick haptic, shown at once, undone on a 422), **Slide to publish** for
drafts, Unpublish for live products (`expectedVersion`; a 409 reloads).

### Accept all: Suggestions from Yard and New from your website (`StudioSuggestionsView`)

Server commit ec10c4a. **Suggestions from Yard** (`GET /api/studio/proposals?status=all`, pushed on
the Products tab): "Yard prepared N products for you" card (acid outline when opened with
`focus=accept-all`) with **Slide to accept all (N)** (`POST /api/studio/proposals/accept-all`, no `ids`),
Select / Done mode with round ticks and "Select all", **Accept selected (k)**, and **Decline all /
Decline selected** behind an inline confirm with an optional reason (`/decline-all`, ≤ 300 chars,
blank omitted). Suggestions the server skipped stay in "Waiting for you" with their `reason` in red
(declines prefixed "Not declined: "); "Answered" lists the rest. Without `content.publish` the batch
actions are hidden. **New from your website** gets **Add all (N)**, a tick on each waiting piece,
**Add selected (k)** (`POST /api/studio/catalog/website-pieces/add-all`); the response is the refreshed
list, and a skipped piece shows its reason (or its `error` on the next load).
Both use `StudioActionKey`: one `idempotencyKey` (32 hex chars) per tap, **kept after a failure** so a
retry after a dropped connection gets the first result (`replayed`), renewed after an answer. Success
haptic and a toast on a batch that did something, reject haptic otherwise. Home's To do and the
Products tab show the waiting count ("Yard prepared N products for you · Accept all in one tap") and
open the list with Accept all in focus; the dashboard has no count, so both call `?status=pending`.

### Me (`StudioMeView`) — grouped rows

Balance card (available with the eye button, pending, on its way, hold reason), then the **Payout account** group (also on
Payouts, under the balance, above History). Inbox
(unread badge, list, thread with text replies, read receipts, light polling) and Yard Support
(`/api/studio/support/…`), then Send feedback (a sheet, `POST /api/feedback?as=brand`, [activity.md](activity.md)). View shop (Custom Tab), **Shop colours** (only with `content.publish`), **Promo codes** (once the server has answered that it has them) and Share shop. Notification switches
(`GET/PUT /api/studio/settings/notifications`, optimistic, undone on error; "New orders by email" (`ordersEmail`)
under New orders only when the server sends the field, read inside `push` or beside it and sent back in the same place; above
them "Notifications are off for Yard on this phone." with **Turn on** while they are) and "Send a test
notification" (`POST /api/studio/push/test`, with the devices/delivered explanation). Switch brand,
Switch to shopping, Sign out.

### Notifications: the ask (`StudioNotifications.kt`)

Sellers don't look for a setting: the system popup comes by itself (also while shopping), and in Studio
someone who said no before gets "Notifications are off" at most once in 7 days (notifications.md › Sellers).
**Turn on** goes to the system settings only when Android no longer shows its popup.

- **Banner** on Home (the courier banner's slot and card, `StudioBannerCard`) and Orders (under the
  title): "Turn on notifications so you never miss an order." with **Turn on**; × hides it until the app
  starts again. One at a time: this one first, courier pickup once it is gone or closed. Nothing shows
  while the phone's answer is being read or the popup is about to come up.
- The words follow what the member gets (`StudioNotificationsCopy`): orders, else messages and payouts
  ("so you never miss a message or payout"). `StudioStore.pushTopics` is the open brand (the session's
  permissions once Studio is open, its role until then), `anyPushTopics` every brand, for shopping.
  A viewer gets none of it.
- `StudioStore.front` (kept by `StudioRootView`) tells the host which Studio screen is in front and
  whether quick add or the payout account covers the tabs.
- Tests: `StudioNotificationsTest`; screenshots `StudioNotificationsScreenshotTest`
  (`studio-notifications-home|orders|me|banners|alert`).

### Shop colours (`StudioShopColoursView`, `StudioShopColoursModel`, `StudioColourPicker`)

The website editor's Colours, on the phone. What shoppers see with them: [brands.md](brands.md).

- `GET /api/studio/storefront/colours` → what the shop wears (`current`), `live`, and Yard's `looks`,
  each with a complete palette (a classic look describes the black page and its accent). A look
  without a palette is left out. The picture of the shop on top also uses the cover from
  `GET /api/studio/storefront` (live version, else the draft; an uploaded one is read `?as=brand`, as it
  is private until the shop is listed) and two pieces with a photo, live ones first; either may fail
  without a word.
- **Looks** are dots like the seller film's: the ring is the buttons, the middle the page; the picked
  one grows inside a thin ring with its name under it and stays in the middle. A tick on each change.
- **Your own colours**: two wells, Page and Buttons, start from whatever is picked. Each opens a sheet
  with a square of shades, a bar of colours and a box for the code (paste with or without `#`; TalkBack
  gets a slider and Lighter / Darker / Stronger / Paler actions). Changes show at once. A pair that is
  nobody's look gets a dot of its own, "Yours", first in the row, kept while they try the looks.
- A pair of their own is drawn from `ShopPalette.guess` (black or white text) until
  `GET …/colours/preview?page=%23…&main=%23…` answers, asked 300 ms after the last change and once per
  pair. If the buttons need an outline to be seen, one quiet line says so; nothing is refused.
- **Save** (off when nothing changed): `PUT …/colours { accent, colours }`, `colours: null` spelled out
  for a classic look. Toast "Your shop has its new colours.", or "Saved. They show when you publish your
  shop." when `live` is false. An error shows the server's sentence and keeps the choice. The model
  lives in the screen, so leaving drops an unsaved choice; a save already sent finishes and shows its
  toast wherever the seller went (`StudioStore.saveScope`).
- Tests: `StudioShopColoursTest`; screens and the whole way from Me to Save in `ShopColoursScreenshotTest`.

### Payout account (`StudioPayoutAccountView`, `StudioPayoutAccountModel`)

The group shows bank •••• last4 (tabular digits), the account name, a Verified tag (or "Being
checked") and, while `cooldownUntil` is in the future, "Payout requests pause for 24 hours after a
change, until {date}." Only `role == "owner"` gets "Add a payout account" / **Change**; everyone else
reads "Only the owner can change where payouts go". Both open a full-screen two-step overlay (like
Quick add; no dialogs for input; no FLAG_SECURE, as no Studio money screen uses it, only Admin):

1. **Pick your bank**: `GET /api/studio/payouts/banks` (owner, admin, finance; 403 → the owner
   sentence). A pill search (words, any order, case and accents ignored, or the exact code), monogram
   rows, the current account above the title.
2. **Account number**: 10 digits only (number keyboard, tabular digits, n/10 counter). At 10 digits
   with a bank and `lookup: true`, one `POST /api/studio/payouts/account/lookup` after 300 ms; a
   change cancels the check in flight, and a pair already answered (name or not-found) is never sent
   again. "Checking with {bank}…" inline; the confirmed card (acid seal, "ADA OBI",
   "GTBank •••• 6789") or the server's `fields.accountNumber` sentence under the field. 409 or
   `lookup: false` → a "Name on the account" field (Save at 2+ characters); 429 pauses automatic
   checks until "Try again"; offline/5xx → "Try again".

**Save account** (enabled once the name is confirmed): `PUT /api/studio/payouts/account`
`{ country, currency, bankCode, bankName, accountNumber, accountName? }` (`accountName` only when
there was no lookup; the server uses the bank's name otherwise). 403 `fields.reauth = "required"` →
the same "Confirm it's you" sheet as refunds (`POST /api/auth/reauth?as=brand` or a provider), then
the same body is sent again on its own. 400 `fields.accountNumber` → back under the field, and that
pair is not checked again. Success: success haptic, toast, close; `StudioStore.payoutAccountSaved`
shows the new account at once on Me and Payouts and both reload `GET /api/studio/payouts`.

### Promo codes (`StudioPromoCodesView`, `StudioPromoCodeEditorView`, `StudioPromoCodeRules`)

Website reference: Studio › Promotions, contract `src/lib/api/contracts/promotions.ts`. The shopper's side
is in [bag.md](bag.md) (Promo codes). **Me › Your shop › Promo codes**; Me asks `GET /api/studio/promotions`
once per brand and shows the row when it answers; a 404 (an older server) keeps it hidden.

- **List** (`GET /api/studio/promotions` → `{ promotions, canEdit }`): active, scheduled, paused, then the ones
  that are over. Each says the discount and what it is for, its days, its uses with what they sold, the note and
  its status (`used_up` reads "Limit reached"). Tap to change, hold for Copy code, Pause / Resume and Delete.
  `canEdit` decides who writes (without it: owner and admin); everyone else reads, and is told so.
  A row with a discount or scope this app doesn't know is left out rather than shown wrong.
- **Form**, a page of its own: code (capitals and digits as you type), internal note, percentage (1–90) or
  amount in the shop's currency, all products / one collection / chosen products (searched and paged), first and
  last day or no end, total uses, one use per customer, and Paused and Delete on one that exists. Leaving drops
  what wasn't saved; a save already sent finishes and shows its toast (`StudioStore.saveScope`).
- **Days** are the shop's (`timeZone` and `currency` from the dashboard, read once): "today" for a new code is
  the day it is there, and the calendar works in UTC so no zone moves a day.
- **What is sent**: everything for a new code (`POST`); only what changed for one that exists (`PATCH`), with
  `endsOn` / `usageLimit` as an explicit `null` when taken away. The server's bodies are strict.
- **Used codes** (`used > 0`): code, discount and products are shown and never sent. If it was used while the
  form was open the server refuses the change (409, an error on every fixed field): the form reads the code again,
  puts those fields back, locks, and keeps the rest as typed.
- Server `fields` land on their fields (`productIds.3` → products); others show on top.
- Tests: `StudioPromoCodesTest` (rules, and the list and form against MockWebServer); `StudioPromoCodesUiTest`
  (from Me to a code, readers, an older server); screenshots `StudioPromoCodesScreenshotTest` (`studio-promos*`).

### Shipping (`StudioShippingView`, `StudioCourierPickupView`, `StudioShippingModels.kt`)

Website reference: `src/components/studio/shipping/*`, contracts `shipping.ts`, docs/SHIPPING.md. Reached
from **Me › Shipping** (rows "Shipping & delivery" and "Courier pickup" with its status, under the
payout account), the readiness banner (Home, after the notifications banner; top of Shipping) and the links `/studio/shipping`
(`#courier-pickup` or `yard://studio/shipping/courier` → the pickup form on top of Shipping).

- **Courier pickup** (`GET/PUT /api/studio/shipping/courier`): contact name (PICKUP_NAME_RE, Unicode
  spaces spelled out), phone, optional email (sent as ""), street, city, optional state, read-only
  country (from `originCountries`), weight kg → grams (`Math.round(kg × 1000)`), box L×W×H cm. "Use my
  current location" reuses bag's `UseMyLocation` (actor `brand`: the device geocoder first, else
  `POST /api/geo/reverse?as=brand`); it fills empty fields only and sends `lat`/`lng` both or neither,
  dropped once city/street stop matching. 400 `fields` land on their fields (`parcel*Cm` → box, `lat/lng`
  → street). Shows provider, sandbox note, Verified / Not verified / Not set / Yard's {city} point, the
  blocker or "Couriers collect from {formattedAddress}", and the save `notice`. City default: fields
  start empty, the parcel stays. Without `shipping.manage`: read-only with the role sentence.
- **Readiness banner** (`StudioCourierReadyBanner`, `CourierBanner.of`): `shipping.manage` only;
  `no_pickup` / `unverified` / `no_profile` with a blocker, or the softer city-point ask; closed per
  brand for this run of the app; reloads after a save (`StudioStore.courierRevision`).
- **Shipping profile** (`GET/PUT /api/studio/shipping`): editable on the phone: origin country/city,
  handling min–max, cutoff, ship days, each zone's on/off, each Standard/Express method's on/off,
  label, transit, price and (Standard) "free over". Read-only with "Edit on yardstore.space": the
  pickup point, closures, holidays, zone names/countries, adding/removing zones, extra price tiers. The
  PUT is built from the GET's raw JSON (`StudioShippingRules.body`): profile minus the GET-only keys
  (`timeZone`, `providerId`, `currency`, `updatedAt`, `updatedBy`; the body is strict), zones /
  methods / rates / closures sent back as received, only edited values changed (rate objects and ids
  kept). Validation mirrors `model.ts validate`; server `fields` use the same paths. A brand without a
  profile gets the server's 404 sentence with Retry (as the website). No estimate preview on the phone.
- Tests: `StudioShippingTest`; screenshots `StudioShippingScreenshotTest` (`studio-pickup*`,
  `studio-shipping*`, `studio-courier-banners`).

### Admin sign-in (`AdminStore`, `AdminWebSignIn` in `AdminRootView.kt`)

There is no sign-in screen. `AdminStore.open()` shows Admin when the person is signed in; otherwise the
website's sign-in page opens at once in an ephemeral Custom Tab, and the verified App Link brings them back
into Admin Home (`connect.md` › Admin sign-in callback). A second `open()` while one runs does nothing. The
app only ever says something in a toast, and before signing in no words name Admin:

| What happened | Toast |
|---|---|
| Exchanging the code | "Signing you in…" |
| Page closed | "Sign-in wasn't finished." |
| Refused, expired, or failed | the reason (`AdminHandoff.MESSAGES`), as an error |
| No browser | "No browser could open the sign-in page. Turn one on, then try again." |
| This phone doesn't hand yardstore.space links to Yard | "Your phone hasn't linked Yard to yardstore.space yet. Update or reinstall the app, then try again." The page isn't opened: it could never come back. |
| Android ended Yard while the page was open | "Sign-in wasn't finished.": the verifier went with it |
| Session ended while in Admin | "You've been signed out." and Admin closes |

- Page closed: back in Yard with no callback 700 ms after the resume. The verifier stays, so a late callback
  still completes. If Yard never left the screen (a page opened beside it) the wait is 8 s and silent.
- `AppLinkStatus.isLinked` asks `DomainVerificationManager` (Android 12+). Unknown, and Android 11 and below:
  the page opens as usual.
- Signing out as a shopper forgets a sign-in that is still open, or whose code is being exchanged.
- A session that had already ended when Admin opened (the first answer is a 401) goes to the sign-in page, as
  if there were none. The person's own sign-out closes Admin without a word.
- Admin closes the root's sheet and the brand picker when it opens: a sheet is a window of its own, above it.

## 4. Push and deep links

- `POST /api/devices` carries `studio: true` while the account is a brand member.
- Studio pushes (`data.scope == "studio"`) open `data.link`; `StudioPushTap` reads our own
  notification's extras or FCM's background extras. `StudioStore.openLink(link, brandId)` switches to
  that brand (re-switching the session), enters Studio and `StudioNav.show(link)` opens the screen.
  A cold start waits for the session (`resolvePendingLink`); accounts without Studio drop the link.
- `yard://studio` (home), `yard://studio/orders[/{id}]`, `yard://studio/inbox[/{conversationId}]`,
  `yard://studio/support`, `yard://studio/products[/{id}]`, `yard://studio/payouts`; the web paths
  (`/studio/orders/{id}`, `/studio/inbox?thread={id}`, …) map the same way.
- `/studio/products/suggestions?focus=accept-all` (the batch notification, email and Overview card)
  → `StudioLink.Suggestions(focusAcceptAll = true)`; `/studio/products/suggestions/{id}` opens the list
  (no single-suggestion screen in the app). A shopper-scoped notification whose href is a `/studio/…`
  path (tapped push or a row in Notifications) opens Studio the same way.

## Haptics and motion

`rememberYardHaptics()` (View haptics, so the system's touch-feedback setting is honoured): tick for
chips/tabs/steppers, click for buttons, rising ticks while sliding + a threshold bump + confirm on
release, success (two pulses) on submit/publish/ship, reject on errors. `SlideToComplete` must travel
90%; TalkBack double-tap / its custom action and a long-press on the pill complete it too.
Springs everywhere (`Motion.*`), all instant under reduced motion (`rememberReducedMotion`).

## Tests

`app/src/test/java/…/features/studio/StudioTest.kt`: session brands parsing, mode/brand rules, role
choice, switch-before-call / re-switch-and-retry-once on 401 / give up / brand change / switch 401,
link waiting for the session, dashboard + order detail parsing, orders page merge, application step
validation and body, review row status / completeness and Skip (no check, nothing cleared), You card state, deep links, push taps, nav routing, slide threshold and ticks,
Quick add variants / SKUs / body / prices, re-confirm parsing. `StudioQuickAddTest.kt`: categories that
failed can be tried again. `StudioPayoutAccountTest.kt`: digits,
when to check, error mapping, Save rules, body, search, cooldown; the model against MockWebServer on
virtual time (one check after the debounce, cancel on change, no repeat for an answered pair, 409 →
typed name, 429 pause, reauth then the same PUT, non-owner 403). Motion frames: `MotionFramesTest` (test clock, frames at 0–4600 ms → `build/outputs/roborazzi/motion/`). Screenshots: `ScreenScreenshotTest`
`YardScreens.studio` (FakeYardBackend serves the Studio endpoints from `StudioFixtures`); `sell-skip`
and `sell-review-missing` show Skip and the review with Missing / Check this rows and the locked slider.
`AmountPrivacyTest.kt`: the preference, the stand-in, the amount as drawn and as read, the card's level and
corners, the quick-action grid, the App Link rule. `HomeScreensUiTest.kt`: the card's level on the real
screens (shown, loading, failed, no sales, hidden, dots, Admin, a small phone), large text, and the eye button (no
money left in the semantics tree). `AdminHandoffTest.kt` and `AdminOpeningUiTest.kt`: opening Admin, one
sign-in at a time, the toasts. Home pictures (`AdminHomeScreenshotTest.kt`, into
`build/outputs/roborazzi/admin-home-v2/`): `*-inset-*` under a status bar at 393dp and 320dp, `*-tall-*` the
whole page, also at 2x text.

## Contract gaps / notes

- The application takes one `category`; the app sends the first chip tapped (documented above).
- `websiteScan` comes back only after submitting, so the website hint before that is the app's own
  sentence; the scan result shows on the success screen.
- The website validation message "Enter your website address, like yourshop.com." is in
  `studio-app.ts` but not in APP.md's list.
- No endpoint lists orders by "New" vs "To ship" beyond `fulfilment=unfulfilled|processing`;
  "Done" needs two queries (delivered, cancelled) because `fulfilment` takes one value.
- Payout account setup is native (above); payout requests stay on the website for v1.
- Inbox photos and product cards from the brand side aren't sent from the app yet (text replies);
  `POST /api/uploads?purpose=inbox_attachment&as=brand` exists for a later version.
