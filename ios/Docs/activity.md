# Activity, personal picks, feedback and the funnel

Contract: `docs/APP.md` › "Activity and personal picks", "For You feed" and the funnel, on the server's
branch. Code: `Yard/Core/Activity/`, `Yard/Features/Feedback/`, plus one file each in Product, You and Orders.

## What is kept where

Everything here lives in memory. Nothing a person looked at, searched for or wrote is put on disk or in a
log by this code. (Two older things stay on the phone: Home's seen tiles, home.md, and the recent
searches, search.md. "Clear my activity" empties both.)

## The recorder (`ActivityRecorder.shared`)

- `record(_ event: ActivityEvent)` and `recordSearch(_:results:categorySlug:)` return at once; the events
  wait on a queue of their own, off the main thread.
- They go together to `POST /api/activity` 10 s after the first one, and when the app goes to the
  background (`flushInBackground()`, with a little time from iOS). At most 50 events and 16 KB a request;
  more go in the next request, in order. At most 300 wait.
- What fails is dropped: no retry, no message.
- `drop()` empties it and stops what is on its way: sign-out, Clear my activity.
- Its gate (`setGate`) follows who is signed in and their Personal picks switch; `PersonalPicks` sets it:
  - **open**: signed out, or signed in with the switch on.
  - **held**: events wait in memory and nothing is sent. From launch, sign-in or sign-out until the next
    session answer, then signed in until the switch is read (`GET /api/activity/settings`, once per person).
    When it can't be read it stays held and the next session answer (the app coming back) asks again.
  - **shut**: the switch is off. Nothing is collected, and what was waiting is dropped.

  Every answer about the switch counts: that read, Settings, and a tap on "More like this" or "Not for me". A
  switch moved on the website is noticed at the next of those, or when the app starts again; the server keeps
  nothing meanwhile.
- A 404 (an older server) ends it until the app starts again, and hides the buttons and Settings rows below
  (`PersonalPicks.isSupported`).
- `at` is when it happened, in UTC.
- Studio and the Control Center record nothing: only shopper screens ask for it.
- Off in unit tests.

| Event | When | How a screen asks for it |
|---|---|---|
| `product_view` | The product screen stops being in front, with the seconds so far (1 s or more; the same view grows) | `.countsProductView(id, source:)` on `ProductDetailView` |
| `seen` | Half of a card on screen for 1 s, once per piece per visit to the screen | `.activityScreen(.shop)` on the screen; every `ProductTile` on it counts by itself |
| `search` | A results page answered, or a result under the search field was opened. Same words once in 10 minutes | `recordSearch` |
| `share` | The share sheet was used, not when it was dismissed | `YardShareSheet.present(…, onShared:)` |

"In front" (`FrontScreen`) means: on screen, in the tab showing, the app active, and nothing of the root's
over it (`RootCover`: its sheet, the notifications prompt, "What brings you to Yard?", Yard Admin). A screen's
own sheets (sizes, photos) count as the screen. Anything new the root presents over the app goes in `RootCover`.

A product screen's seconds start from zero again when Personal picks is switched, the activity is cleared or
someone else is signed in, so an earlier look is never sent with a later one.

Sources: Home's For you `for_you`, Following `home`, category tabs `category`; Shop `shop` or `category`;
`search`, `brand`, `collection`, `drop`, `saved`, `product` (the rails under a piece), `link` (a link from
outside the app). A piece carries its source in the route: `.product(slug:, from: .shop)`. Leave `from:`
out where none fits (the Following screen, the bag, messages, Around): the view is then sent without one.

Never sent from here: saves, follows, the bag, checkouts, purchases. The server records them itself.

To add a screen with product tiles: `.activityScreen(_:)` on its root and `from:` in its links.

## "More like this" and "Not for me" (`PieceOpinion`)

Two text buttons under a product's Details. Signed in, the switch is read first; with Personal picks off the
line says so with a link to Settings and nothing is sent. Sent at once, not with the batch. "Not for me" has
Undo. Not shown to a member of the piece's brand or an admin.

"Not for me" also takes the piece off the lists already on screen (`PersonalPicks.visible(_:loadedAt:)`):
Home, the rails, Shop, Search, brands, collections, drops, Following. A list loaded later shows what the
server sent. Saved, the bag and orders keep it.

## Settings (`PersonalPicksRows`, General)

- **Personal picks** (signed in): `GET` and `PATCH /api/activity/settings`. Saved as it is switched, goes back
  when that fails.
- **Clear my activity** (signed in or not): one confirmation, then `DELETE /api/activity`.

After either, For you loads again with a new seed (`PersonalPicks.feedResets`, followed by `HomeView`). The same
when someone signs in or out, or the session ends elsewhere: the order is the person's, and the server keeps it
per person and seed, so the next page of the old feed would come from another order. The first session answer
after launch changes nothing: the feed on screen was already asked for with those cookies.

## Send feedback (`SendFeedbackSheet`)

You › Help, and Studio › Me under Yard Support. `POST /api/feedback`, from Studio `?as=brand` inside
`StudioStore.call`. Kind, message (1,000 characters, counted near the end), and an optional email signed out
only. Signed-out feedback carries `X-Yard-Attest` as sign-up does (`AppAttest.protectedPaths`). A 404 hides
both rows until the app starts again.

## How is it? (`OrderFeedbackCard`)

See orders.md.

## The funnel (`Funnel.shared`)

`POST /api/funnel`: step names and short codes, once per run through the flow, never what someone typed.
Nothing waits for it; a 404 ends it. A run ends with the order (or the application), or after 30 minutes
without a step. The same error counts once in 10 s.

**Checkout.** `bag` when the bag shows with a piece in it, `sign_in` on the signed-out screen. The app's
checkout is one page, so how far it is filled in stands for the website's steps (`CheckoutModel.funnelStep`):

| Step | Reached when |
|---|---|
| `contact` | the page shows |
| `address` | name and phone are right |
| `shipping` | the address is right |
| `payment` | every brand has a delivery price |
| `review` | the slider can pay |

Errors: `shipping_quote_failed` (`http_502`, `offline`), `shipping_quote_slow` (`over_5s`, `over_10s`),
`place_order_failed` (`http_409`, `offline`, `payment_failed`, `checkout_expired`, `no_payment_page`). A field
left empty isn't an error. `payment_failed` and `checkout_expired` count whether the first answer says so or the
checkout ends while the payment page is open or being confirmed. Leaving the payment page isn't an error.

**Seller setup** is the short application (`SellerApplicationView`): name and category `brand`, city
`business`, the last screen `publish`, sent `submitted`. It has no `account`, `storefront`, `product` or
`payments` step, saves nothing on the way and uploads nothing, so the only error is `submit_failed`. An
application that is already waiting reports nothing.

## Tests

`ActivityTests`, `FunnelTests`, `FeedbackTests` (logic), `PersonalPicksSnapshotTests` (every screen above, dark and
light: `personal-picks-*.png`).

## Notes

- The app never called `/api/signals` (Charts' own counts), and still doesn't.
- Collections, drops and Around places are shared with `ShareLink` and not recorded: the server takes a
  piece or a brand.
- The app has no privacy manifest file. The App Store privacy form must list product interaction, search
  history and customer support (feedback), linked to the person, for personalisation and analytics, not
  tracking.
