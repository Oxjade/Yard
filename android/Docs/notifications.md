# Notifications (Android, owner: notifications)

Package: `app/src/main/java/space/yardstore/app/features/notifications/`. Mirrors `ios/Yard/Features/Notifications/`.

| File | What |
|---|---|
| `NotificationsView.kt` | `NotificationsView()` (`Route.Notifications`): top bar with **Mark all as read** (glass ✓, dimmed when nothing is unread), display header + subtitle, All / Unread `SegmentedPill`, **Today / Earlier** cards, `NotificationsListRow` (kind icon tile, title, body, "Kind · 3h ago", violet unread dot). Tap opens the route and marks it read; long-press opens a small menu with Mark as read / unread (the iOS context menu). Pull to refresh (`PullToRefreshBox`). Skeleton, empty, unread-empty, error and signed-out states. Light/dark previews. |
| `NotificationsViewModel.kt` | Loader/marker, optimistic with rollback (`setRead`, `markAllRead` run in `viewModelScope`, report errors via callback → toast). |
| `NotificationsModels.kt` | `ShopperNotification`, lossy `NotificationsListResponse`, `NotificationsReadBody/Result`, `ShopperNotificationKind` (category → icon/label), `NotificationsRouting.route(href)`. |
| `NotificationsRemotePush.kt` | FCM: `YardMessagingService` (onNewToken / onMessageReceived), `YardPushMessage` (payload → notification, href safety, background-tap extras), `YardPushNotifier` (channel `yard_updates`, or `offers` for `data.kind == "offers"`), `PushDevicesAPI` (POST/DELETE /api/devices), `YardFirebase` (safe when Firebase isn't configured). See `Docs/connect.md`. |
| `NotificationsPush.kt` | `NotificationsPermission`, `rememberNotificationsPermissionRequest`, `YardNotificationChannels`, `YardPushCenter`, `YardPushNotifications()` root host, the soft prompt sheet ("Never miss a drop" / "Get your reminder" / "Get delivery updates?" / the one-time "Want offers & picks?"). For sellers: `NotificationsPermission.standing`, `rememberNotificationsPopup`, `rememberNotificationsTurnOn`. |
| `features/studio/StudioNotifications.kt` | How sellers are asked: the rule, the words, the host in the root, the banner and Me's card (below, Sellers). |

Tests: `app/src/test/java/space/yardstore/app/features/notifications/NotificationsTest.kt` (MockWebServer; soft prompt rule and copy; Offers & picks rule, copy, kind and channel),
`NotificationsRemotePushTest.kt` (10: mapping, offers → its own channel, href safety, tap extras, exact /api/devices requests, DELETE before sign-out),
`NotificationsPrimingTest.kt` (Robolectric: `offerPermission` never asked / allowed / denied / "Not now"; `offerOffers` second follow / allowed only / signed out / already on / offline / "Not now" is final, `acceptOffers` toasts, the offers channel's importance).
`features/studio/StudioNotificationsTest.kt` (the sellers' rule, topics and words; the ask on a device and with the whole app; "Turn on"; registration with `studio: true`; `standing`).
Screenshots (`screenshots/ScreenScreenshotTest`): `notification-settings` and `offers-prompt`; `StudioNotificationsScreenshotTest`: `studio-notifications-*`.

## Endpoints

- `GET /api/notifications?as=shopper` → `{ items: [notificationDto] }`.
- `POST /api/notifications/read?as=shopper` `{ keys: [key], read }` or `{ all: true }` (nulls are never sent; the route is `.strict()`).

## Permission (Android 13+ `POST_NOTIFICATIONS`, declared in the manifest)

- `NotificationsPermission.status(context)` → `NotDetermined` / `Denied` / `Authorized`. Android can't tell "never asked" from "denied", so Yard stores `yard.push.permissionRequested` (SharedPreferences `yard.push`) when it shows the system prompt; a "no" to a system prompt shown elsewhere (drop reminder, live tracking) also reads as `Denied` once the system offers a rationale (needs an Activity context). The sellers' popup stores it with the answer, and not when it was only closed (below). Android ≤ 12: no runtime prompt, never `NotDetermined`.
- Soft prompt moments for shoppers, as iOS (`YardPushCenter.PrimingReason`, each with its title and message): after the first Follow (`Follow`, watched by `YardPushNotifications()`); `NotificationsPermission.didSetDropReminder(context, dropName)` from Drops (`DropReminder`); and after a successful order (`Order`, "Get delivery updates?"): `OrderConfirmationView` offers it 1.5 s after "Order confirmed" (payment through; not while pending or after a failure), cancelled if the screen goes away first.
- Same rule for all (`YardPushCenter.shouldOffer`): only while `NotDetermined` (allowed or denied → nothing) and not within 7 days of "Not now" (`yard.push.softPromptDeclinedAt`). "Turn on" shows the system prompt; the FCM token is registered with `POST /api/devices` on sign-in and app start whatever the permission, so nothing else is needed once allowed.
- An account Studio asks (below) never gets this sheet: `YardPushCenter.studioAsks` keeps `offerPermission` quiet.
- You › Notification settings: `val request = rememberNotificationsPermissionRequest { allowed -> }`, `NotificationsPermission.status(context)`, `NotificationsPermission.openSystemSettings(context)`.

## Sellers: asked by themselves (as iOS; Studio side in studio.md › Notifications)

A seller who never follows, sets a reminder or orders was never asked, and somebody who said no while shopping heard nothing in Studio. So a signed-in account that can open Studio, with at least one Studio push coming to it (`StudioPushTopic`, the server's `TOPIC_ROLES`), is asked by `StudioNotificationsHost`, composed once by `RootView`:

| `NotificationsStanding` | What happens |
|---|---|
| `NeverAsked` (Android 13+) | The **system popup** by itself, with no sheet of ours before it; in Studio and while shopping. |
| `CanAskAgain`, `SettingsOnly` | In Studio only: the "Notifications are off" dialog, **Turn on** / **Not now**, plus the banner and Me's card. |
| `Allowed` | Nothing. The phone registers again at once with `studio: true`. |

- The rule is `StudioNotificationsRule.step` / `.banner` (pure). At most once in 7 days per phone (`yard.push.studioAskedAt`): the popup, the dialog and a "Don't allow" on any screen's popup all start the 7 days. The sheet's "Not now" doesn't count here.
- It comes 1.5 s after the screen was last left alone, and waits while something is in the way: a sheet, dialog or system prompt (the window has no focus), the keyboard, Admin, "What brings you to Yard?", the shop application, the brand picker, quick add, the payout account, checkout and its confirmation, and Welcome ("What do you shop for?").
- The dialog closes by itself when it stops being true (`StudioNotificationsRule.alertHolds`): turned on in the settings, or the session ended under it.
- **Turn on** (dialog, banner, Me): the system popup while Android can still show it (never asked, closed without an answer, or after one "Don't allow"), else Yard's notification page in the system settings (`ACTION_APP_NOTIFICATION_SETTINGS`).
- A popup **closed without an answer** (Back, a swipe, a tap outside it) changes nothing for Android, which shows it again: it stays `NeverAsked`, "Turn on" shows it again, and it comes by itself again after the 7 days. Android reports it as a plain "no", just as it does after two refusals, when it shows nothing and says no by itself. Only the time tells them apart (`NotificationsPopupAnswer`): back within `AT_ONCE_MS` (1 s) nobody saw a popup, and "Turn on" goes on to the settings. So on Android 13+ "Turn on" always tries the popup first.
- Back in the app the standing is read again (`StudioStore.notifications`), so the banner and Me's card go away by themselves.
- Android ≤ 12 has no popup: off is `SettingsOnly`, so the dialog and banner still apply.
- A viewer isn't asked. Shoppers without a shop: all as before.

## Offers & picks prompt (one time) — as iOS (ios/Docs/notifications.md)

- `YardPushCenter.PrimingReason.Offers` on the same sheet: sparkles icon, "Want offers & picks?", the rules
  in the message (at most 1 a day and 3 a week, never 10pm–8am Lagos time, off unless you say yes,
  switch off any time in Settings), **Yes, send them** / **Not now**.
- When: `YardPushNotifications()`'s follow collector, on a Follow tap that leaves 2+ followed brands
  (`OFFERS_MIN_FOLLOWS`); never on launch, never with a first follow.
- Rule (`YardPushCenter.shouldOfferOffers`, pure; `offerOffers` applies it on the device): notifications
  `Authorized` (never asked → the notifications prompt instead; denied → nothing), not asked before on
  this install, signed in, and offers off on the server (GET preferences right before showing; on already
  → recorded as asked, never shown; unreadable/offline → a later follow tries again).
- Yes → `acceptOffers`: `PATCH {"inApp":{"offers":true},"offersSource":"prompt"}` (`YouOffersAPI.set`) on the
  host's scope (it outlives the sheet), then a success or error toast. Not now / dismissed → recorded
  (`yard.push.offersPromptDeclinedAt`, SharedPreferences `yard.push`), never asked again, nothing sent.
  Shown once: `yard.push.offersPromptAskedAt`.

## Channels

`YardNotificationChannels.create(context)` (idempotent) creates `drops`, `orders`, `messages`, `following`, `wishlist`, `account`, `offers` ("Offers & picks", low importance: below orders, no sound, so promos can be silenced apart from order updates), `general`, and `yard_updates` ("Updates", remote pushes from the website). `YardNotificationChannels.idFor(category)` / `idFor(kind)` picks one (`offers` → `offers`). The live-activity agent's ongoing order notification should use `ORDERS`.

A push with `data.kind == "offers"` is shown on `offers` (low priority) when it arrives in the foreground (`YardPushMessage.channelId`). In the background the system uses the payload's `android.notification.channel_id`, which the server sets to `yard_updates` today: for promos to land on "Offers & picks" in the background too, the server should send `"channel_id": "offers"` for them (older app versions without that channel fall back to the manifest default).

## Foundation wiring needed (orchestrator — foundation files are read-only here)

1. `RootView`: compose `YardPushNotifications()` once, inside the store/router providers (hosts the soft prompt, creates channels, routes taps).
2. `YardApp.onCreate`: `YardNotificationChannels.create(this)` (optional; the host also does it).
3. `MainActivity` (onCreate/onNewIntent): `intent.getStringExtra(YardPushCenter.EXTRA_HREF)?.let { YardPushCenter.handleTap(it) }` for notification taps.
Until 1 is done, no soft prompt appears (the in-app list works regardless).

## Not mirrored

- **Remote push**: FCM, on only when `app/google-services.json` is present at build time (Docs/connect.md). Token registered with `POST /api/devices` on sign-in / app start, removed with `DELETE /api/devices` before sign-out.
- Context menu → `DropdownMenu` on long-press.
- No realtime refresh and no unread badge elsewhere (same as iOS).

## Premium pass, round 2
- Unread dot (`UnreadDot`) and icon tint ease when marked read / unread; skeleton → list crossfade.

## Studio pushes (Docs/studio.md)

`YardPushMessage` also reads `scope`, `link` (kept only when it starts with `yard://studio`) and
`brandId`. A Studio push's tap opens `MainActivity` with `StudioPushTap.EXTRA_LINK`/`EXTRA_BRAND`
(background taps: FCM's `scope`/`link`/`brandId` extras); `StudioStore.openLink` switches brand,
enters Studio and routes. `POST /api/devices` sends `studio: true` while the account is a brand
member (`YardPushCenter.studioCapable`, set by `YardPushNotifications()` and kept across starts as
`yard.push.studio`: Firebase can hand over a new token while the app is closed, and the server takes a
new token without `studio` as a shopper's). A seller's registration that failed is sent again when the
app comes back to the front, and once more when notifications are turned on.
