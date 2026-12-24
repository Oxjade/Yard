# Activity, Personal picks, funnel steps and feedback

What the app tells Yard about what a shopper likes, how the shopper switches it off or clears it, and the
places where it asks something. Server side: `docs/APP.md` on the website's branch › "Activity and personal picks", "For You feed",
"How is it?" and "Send feedback". Faults and how well each screen does are another thing (`Docs/quality.md`); nothing else in
the app reports what someone does.

## The parts

| File | What it is |
|---|---|
| `core/activity/ActivityEvents.kt` | `ActivityKind`, `ActivitySource`, `ActivityEvent` (one event as it is sent), `ActivityBatches` (50 events, 16 KB) |
| `core/activity/ActivityRecorder.kt` | collects events in memory and sends them in batches, on a background thread (`core/networking/BatchSender.kt`) |
| `core/activity/ActivityLook.kt` | the rules without Android in them: `ActivityTrail` (what a piece was opened from), `ProductLook` (seconds in front), `SeenVisit` (seen once per visit), `SearchReports` (the same words once in ten minutes) |
| `core/activity/ActivityPlace.kt` | `ActivityPlaceHost` around every shopper screen (`RootView`), `Modifier.seenCard(productId)`, `Route.activitySource` |
| `core/activity/ActivityCenter.kt` | one for the app (`AppContainer.activity`, `LocalActivityCenter`): the recorder, the funnel, the opinions, Personal picks (`picks`) and Clear my activity, `withoutNotForMe(list)` |
| `core/activity/FunnelReporter.kt` | steps and errors of the checkout and the seller application |
| `core/activity/ShareSheet.kt` | `Context.openShareSheet(intent) { shared }`: answers only when somewhere to share to was picked |
| `features/product/PieceOpinion.kt` | "More like this" and "Not for me" |
| `features/you/PersonalPicksSetting.kt` | the switch and Clear my activity |
| `features/orders/OrderFeedback.kt` | "How is it?" |
| `features/feedback/SendFeedback.kt` | "Send feedback" |

## Rules

- **Only shopper screens record.** Only they are wrapped in `ActivityPlaceHost`; without one, `ProductTile` and
  `seenCard` record nothing. Studio and Control Center have none, and shopper screens under them aren't in front.
- **In memory only.** No event, search, note or feedback text is written to disk, to saved instance state or to the
  log (`ActivityEvent.toString()` says only its kind).
- **Never in the way.** `record` adds to a list; encoding and sending run on the app's one background thread.
  A batch goes about ten seconds after its first event and when the app leaves the screen (`ON_STOP`).
- **Nothing is tried twice.** A batch that fails is dropped with what was to go with it. At most 300 events wait.
- **Nothing is sent while Personal picks is off.** Signed in, the switch is read once per start and sign-in
  (`RootView`, after the bag). Until it is known, what happens waits in memory; a batch that is due before then
  reads the switch first, and is dropped when it can't. Off: nothing is collected.
- **A tap outlives its screen.** An opinion, the switch, Clear my activity and an order answer run in a scope that
  lives as long as the app, so going back straight after the tap doesn't stop them. What fails after that says so in
  a toast ("That wasn't saved. …").
- **Older server.** A 404 from `/api/activity` (a batch, an opinion, the setting) turns all of it off until the app is
  started again: nothing is collected, and no product shows the opinions nor Settings the rows
  (`ActivityCenter.isSupported`). `/api/funnel`, the order question and feedback each go by themselves.
- **Never sent:** saves, follows, the bag, checkouts, orders. The server sees those itself.
- **Emptied** on sign-out, when the account changes, by Clear my activity and when Personal picks is switched off.
  So are the seconds a product that is still open had counted (`ActivityCenter.forgotten`), and the pieces marked
  "Not for me". Signing in keeps what is waiting: it joins the account, as on the website.

## Events

| Event | When |
|---|---|
| `product_view` | the product screen stops being in front (left, covered, another tab, the app put away), with the seconds in front so far. Under 1 s: nothing. Back on it within 30 minutes: a larger number for the same look. Of two looks at one piece still waiting, the longer time goes. |
| `seen` | a card at least half on screen for 1 s, once per piece per visit. Leaving the tab or screen and coming back is a new visit; a sheet over it isn't. Opened before it was sent: only the view goes. |
| `search` | results shown (`SearchResultsView`), or a result opened from the type-ahead. Never per letter. `results` is left out when filters narrowed them. |
| `share` | a piece or a brand, when somewhere to share to was picked. |
| `more_like_this`, `not_for_me`, `undo_not_for_me` | at once, not with the batch. |

`source`: Home's For you `for_you`, its other tabs `home`; the Search tab and results `search`; `Route.activitySource`
for the rest; `link` for a piece opened by a link or a notification (`ActivityTrail.linkedTo`, `MainActivity`).

`seenCard` asks Compose for the card's place at most four times a second while scrolling
(`registerOnLayoutRectChanged`); one coroutine per screen waits for the second to pass. Nothing runs per frame.

Use it on a new kind of product card with `Modifier.seenCard(product.id)`; `ProductTile` and Home's tiles have it.

`/api/signals` (Charts) is another thing: this app has never called it, and nothing here does.

## Opinions, on the product screen

Two quiet text buttons under the Details card, with the website's words: "Thanks. We'll show you more like this.",
"Thanks. We'll show you less like this." + Undo, "Personal picks is off." + "Turn it on in Settings" (asked first when
signed in; nothing is sent then, and the buttons are back once it is on). Left out for a member of the piece's own
brand, for Yard's own team (`session.admin` or `AdminStore`) and with an older server.

"Not for me" takes the piece out of every list that is already open (`withoutNotForMe`: Home, the shop, a category,
search, a brand, a collection, a drop, Following, "More from…" and "You may also like") with the tap, before the
server answers; Undo and "More like this" put it back, and so does a "Not for me" that couldn't be saved. Opinions are
sent one after the other, in the order they were given. A list opened later shows what the server answers. Saved is
the shopper's own list and stays whole.

## Settings › General

**Personal picks** (signed in): "Use what I look at and save to choose what I see." It turns back when saving fails;
when no answer came at all it is read again before anything is sent. An answer from before the tap never moves it.
Off also means the plain order in Home: the phone's own list of pieces already shown (`HomeSeenStore`, which moves
those down within a page) is emptied and none is kept.
**Clear my activity**: asks once, then `DELETE /api/activity`; it also empties what Home remembers having shown
(`HomeSeenStore`). It is there signed out too, for this device's activity. The phone's "Recent" searches stay: they
have their own Clear in Search, as on the website. The app keeps no "recently viewed" list.
Both start For you over with a new seed (`ActivityCenter.feedVersion`), and so does leaving an account.

## Funnel (`POST /api/funnel`)

Each step and error once in a run. A run ends when the order is placed, when the application is opened again, on
sign-out, or after 30 minutes without anything. `detail` is always a code.

- **checkout**: `bag` (the bag shows with a piece in it), `sign_in` (checkout asks to sign in), then on the one-page
  checkout `contact` (the form shows), `address` (name and phone are filled in), `shipping` (the address is filled
  in), `payment` (every brand's delivery has a price), `review` (the pay slider is unlocked).
  Errors: `place_order_failed` (`http_<status>`, `offline`, `payment_failed`, `payment_expired`, `no_payment_page`),
  `shipping_quote_failed` (`http_<status>`, `offline`), `shipping_quote_slow` (`over_5s`, `over_10s`).
  A field someone still has to fill in isn't an error.
- **seller_setup**: `brand` (name, presence, category), `business` (where they are based), `publish` (the review),
  `submitted`. Error: `submit_failed`. The app has the short application only, so `account`, `storefront`, `product`,
  `payments`, `save_failed` and `upload_failed` never come from it.

## How is it?

On the order screen, a card under Status / Details once the order is delivered (`GET /api/orders/{id}/feedback`; no
items, a failure or an older server: no card). One question for one piece; with more, each has its picture and name.
A tap on Love it / It's okay / Not for me saves at once, with the saved chips and note, because a field left out is
emptied by the server. The order opened again while that is still on its way waits for it before it asks. Then "What stood out? (optional)", "Note (optional)" (300 characters) and Save; after that the
answer, what was added, and Edit or Say more. `canAnswer: false`: "You said: Love it", no buttons.

## Send feedback

A row in You › Help, after Help centre, and in Studio › Me › Messages, after Yard Support (`?as=brand`). A sheet:
Idea / Problem / Praise, the text (1,000 characters, counted near the end), and, signed out only, Email (optional).
Signed out it carries `X-Yard-Attest` (`APIClient.sendAttested`). A 404 hides both rows until the app is started again.
What is wrong is read out by TalkBack, and the three kinds are named "Kind of feedback".

## Google Play › Data safety

The app sends these to Yard's own server only, over HTTPS, and they must be on the form as collected, not shared:

| Type | What | Purposes | Collection |
|---|---|---|---|
| App activity › App interactions | pieces looked at and for how long, pieces seen, shares, "More like this" and "Not for me", checkout and application steps | Personalisation, Analytics, App functionality | required |
| App activity › In-app search history | searches and how many pieces they found | Personalisation, Analytics | required |
| App activity › Other user-generated content | feedback, "How is it?" answers and notes | App functionality, Analytics | optional |
| Personal info › Email address | also when someone signed out leaves it with their feedback (accounts already declare it) | App functionality | optional for feedback |
| Device or other IDs | the ID in the `yard_anon` cookie that activity belongs to while signed out | Personalisation, Analytics, App functionality | required |

"Required" because the form takes one answer for everybody: signed out there is no switch, and the steps are always
counted. Signed in with Personal picks off the app sends none of the first two rows but the steps. Nothing
here is processed only in passing. Signed in, all of it is linked to the account. People can have it deleted: Clear my
activity in the app (feedback and answers aren't part of that), and the Data deletion page.

## Tests

`core/activity/` (`ActivityBatchesTest`, `ActivityRecorderTest`, `ActivityLookTest`, `ActivityCenterTest`,
`ActivityPlaceTest`, `FunnelReporterTest`), `features/product/PieceOpinionModelTest`,
`features/you/PersonalPicksModelTest`, `features/orders/OrderFeedbackTest` and `OrderFeedbackModelTest`,
`features/feedback/SendFeedbackTest`, `features/bag/CheckoutFunnelTest`, `features/sell/SellApplicationFunnelTest`,
and `features/home/HomeFeedModelTest` and `HomeFreshnessTest` for seed, `nextOffset`, short pages and the plain order.
They talk to `core/FakeApi` (MockWebServer).
Pictures: `screenshots/LearningScreenshotTest` → `build/outputs/roborazzi/taste-*.png` with `-Proborazzi.test.record=true`.
