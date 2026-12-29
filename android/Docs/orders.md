# Orders (`features/orders/`)

Mirrors `ios/Yard/Features/Orders/` file for file (same type names, copy, endpoints, states).
References: `06-order-confirmed-ticket.jpg`, `07-order-status-timeline.jpg`.

## Screens

- **OrderConfirmationView(checkoutId)**: glowing seal badge (acid / violet pending / danger failed,
  sunburst + breathing glow), heading from the real state, the checkout as a ticket
  (`OrderTicketShape` notches + dashed perforation), details grid (with "Promo CODE −₦x" when `discountMinor` > 0), one section per brand order
  (→ order), copy order ID. Track order / Keep shopping; abandoned → Pay now (Custom Tab) / Check
  again; failed → Return to bag / See your orders. Polls every 2.5 s for 60 s while pending (every
  4th read is `POST …/verify`), then "Still confirming…" + Retry. × and system back pop the tab to
  root (iOS hides back). Reloads the cart once paid (+ haptic). Once "Order confirmed" has shown for
  1.5 s it offers delivery updates (`YardPushCenter.offerPermission(context, PrimingReason.Order)`, the
  shared soft prompt; nothing when already allowed or denied, or within 7 days of "Not now";
  Docs/notifications.md). `OrderConfirmationModel.offersDeliveryUpdates` is the gate (tested).
- **OrdersListView()**: grouped by checkout, filter chips All / In progress / Completed with counts,
  pull to refresh, "Load older orders" (also auto-loads when it scrolls into view), skeleton,
  empty, error, signed-out.
- **OrderDetailView(id)**: status icon + display status + note, brand chip, **TrackingCard** once
  shipped, Status / Details `SegmentedPill`. Status: timeline (`OrderTimelineBuilder`), estimate,
  the distance notice (`OrderDistanceNotice`: `order.delivery.tracking.message` + the website's "As the crow
  flies…" note; hidden when tracking is null/missing and once delivered, cancelled or refunded; refreshed with
  the order on load and pull to refresh; tests in `OrderTrackingDistanceTest`), carrier updates, collapsible order history. Details: items, summary (Subtotal before any discount, "Promo CODE −₦x" when `discountMinor` > 0, shipping, fee, any VAT, total), ship-to, tracking (copy +
  "Track with …"), returns (request-a-return sheet), help (message brand, refunds policy), cancel.
- **TrackingCard** + `OrderTrackingSnapshot.from(order, brandCity)`: acid card, big ETA, route arc
  (dashed, solid travelled part via `PathMeasure`, marker at progress), Details / Track.

## How is it?

Once an order is delivered, a card under Status / Details asks about each piece (`OrderFeedback.kt`: `OrderFeedbackModel`, `OrderQuestion`, `OrderFeedbackCard`; `GET`/`PUT /api/orders/{id}/feedback`). An answer saves as it is tapped; chips and a note are optional; Yard alone sees it. No card when there is nothing to ask, when it can't be loaded and with an older server. Full text in [activity.md](activity.md).

## Tablet & large screens

- **Orders → Order detail** (`OrdersListDetail`): `ListDetailLayout` on Expanded (≥ 840dp). The list
  pane opens an order in the detail pane (selected row highlighted, selection in `rememberSaveable`);
  nothing selected → "Pick an order" `EmptyState`. The pane hides back (`LocalBackAction provides null`),
  "Back to orders" (not found) clears the selection, and a cancel / return request reloads the list.
  Below Expanded a row pushes `Route.Order`; shrinking to Medium with an order open pushes it
  (`OrdersPanes.handOff`). Medium: the single list is capped at 720dp, centred.
- **Order detail**, **Order confirmation**: reading screens capped at `contentMaxWidth` via
  `OrderReadableList` (a full-width `LazyColumn` whose side padding centres the content, so the
  margins still scroll and pull to refresh); skeletons / empty states use `adaptiveContentWidth()`.
  The return request is a dialog sheet on wide windows (`presentAsDialogOnWide`).
- `@YardTabletPreviews` on the list (with and without a selection), detail and confirmation.

## Get help from Yard

Order detail › Help has "Get help from Yard" under "Message {brand}": it pushes `Route.YardSupport(orderId = order.id, orderRef = reference)`, the Yard Support thread with the order as a chip above the composer (sent as `kind: "order"` with the first message; see Docs/inbox.md). The app only shows real orders, so it is always offered.

## Endpoints

`GET /api/orders?limit=50&before=`, `GET /api/orders/{id}`, `GET /api/orders/checkouts/{checkoutId}`,
`GET /api/checkout/{id}`, `POST /api/checkout/{id}/verify`, `POST /api/orders/{id}/cancel`
`{reason, idempotencyKey}`, `POST /api/orders/{id}/returns` `{lines, reason, note, idempotencyKey}`,
`GET /api/catalog/storefronts/{handle}` (brand city, best effort).

## Differences from iOS

- **Live Activity not wired**: `TODO(liveactivity-integrator)` in `OrderDetailView.kt`
  (`orderDetailReload` = `LiveActivityManager.sync`, and the `LiveActivityTrackButton` slot).
- `confirmationDialog` (cancel) → a Yard bottom sheet with Cancel order / Keep order.
- `DisclosureGroup` → animated expandable row. `.refreshable` → Material3 `PullToRefreshBox` with
  Yard colours (`OrderRefreshBox`). SwiftUI coloured shadow on the seal → drawn radial glow.
- "Placed …" footer is hidden when the date is missing (iOS shows a dangling "Placed ").
- Same open items as iOS: delivery complaints and withdrawing a return aren't in the app; Message
  brand doesn't attach the order id; the return stepper's minus shows a trash icon at 1.

## Tests

`app/src/test/java/space/yardstore/app/features/orders/`: `OrderHelpersTest` (DTO decoding,
text helpers, timeline, tracking snapshot, grouping/filtering) and `OrderModelsTest`
(view models + OrdersAPI against MockWebServer: paging, errors, polling/verify/timeout, cancel,
returns, path encoding), `OrdersTabletTest` (pane open/hand-off, readable inset, pane widths). 39 tests.

## Premium pass, round 2
- Order timeline draws itself in once (dots settle, rails grow top to bottom, text fades up, staggered 110 ms);
  the current-step pulse and the confirmation seal's breathing are still under reduced motion; the seal lands with
  a spring once. Orders list and order detail crossfade skeleton → content.
