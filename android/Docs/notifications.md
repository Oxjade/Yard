# Notifications (Android, owner: notifications)

Package: `app/src/main/java/space/yardstore/app/features/notifications/`. Mirrors `ios/Yard/Features/Notifications/`.

| File | What |
|---|---|
| `NotificationsView.kt` | `NotificationsView()` (`Route.Notifications`): top bar with **Mark all as read** (glass ✓, dimmed when nothing is unread), display header + subtitle, All / Unread `SegmentedPill`, **Today / Earlier** cards, `NotificationsListRow` (kind icon tile, title, body, "Kind · 3h ago", violet unread dot). Tap opens the route and marks it read; long-press opens a small menu with Mark as read / unread (the iOS context menu). Pull to refresh (`PullToRefreshBox`). Skeleton, empty, unread-empty, error and signed-out states. Light/dark previews. |
| `NotificationsViewModel.kt` | Loader/marker, optimistic with rollback (`setRead`, `markAllRead` run in `viewModelScope`, report errors via callback → toast). |
| `NotificationsModels.kt` | `ShopperNotification`, lossy `NotificationsListResponse`, `NotificationsReadBody/Result`, `ShopperNotificationKind` (category → icon/label), `NotificationsRouting.route(href)`. |
| `NotificationsRemotePush.kt` | FCM: `YardMessagingService` (onNewToken / onMessageReceived), `YardPushMessage` (payload → notification, href safety, background-tap extras), `YardPushNotifier` (channel `yard_updates`, or `offers` for `data.kind == "offers"`), `PushDevicesAPI` (POST/DELETE /api/devices), `YardFirebase` (safe when Firebase isn't configured). See `Docs/connect.md`. |
| `NotificationsPush.kt` | `NotificationsPermission`, `rememberNotificationsPermissionRequest`, `YardNotificationChannels`, `YardPushCenter`, `YardPushNotifications()` root host, the soft prompt sheet ("Never miss a drop" / "Get your reminder" / "Get delivery updates?" / the one-time "Want offers & picks?"). |

Tests: `app/src/test/java/space/yardstore/app/features/notifications/NotificationsTest.kt` (MockWebServer; soft prompt rule and copy; Offers & picks rule, copy, kind and channel),
`NotificationsRemotePushTest.kt` (10: mapping, offers → its own channel, href safety, tap extras, exact /api/devices requests, DELETE before sign-out),
`NotificationsPrimingTest.kt` (Robolectric: `offerPermission` never asked / allowed / denied / "Not now"; `offerOffers` second follow / allowed only / signed out / already on / offline / "Not now" is final, `acceptOffers` toasts, the offers channel's importance).
Screenshots (`screenshots/ScreenScreenshotTest`): `notification-settings` and `offers-prompt`.

## Endpoints

- `GET /api/notifications?as=shopper` → `{ items: [notificationDto] }`.
- `POST /api/notifications/read?as=shopper` `{ keys: [key], read }` or `{ all: true }` (nulls are never sent; the route is `.strict()`).

## Permission (Android 13+ `POST_NOTIFICATIONS`, declared in the manifest)

- `NotificationsPermission.status(context)` → `NotDetermined` / `Denied` / `Authorized`. Android can't tell "never asked" from "denied", so Yard stores `yard.push.permissionRequested` (SharedPreferences `yard.push`) when it shows the system prompt; a "no" to a system prompt shown elsewhere (drop reminder, live tracking) also reads as `Denied` once the system offers a rationale (needs an Activity context). Android ≤ 12: no runtime prompt, never `NotDetermined`.
- Soft prompt moments as iOS (`YardPushCenter.PrimingReason`, each with its title and message): after the first Follow (`Follow`, watched by `YardPushNotifications()`); `NotificationsPermission.didSetDropReminder(context, dropName)` from Drops (`DropReminder`); and after a successful order (`Order`, "Get delivery updates?"): `OrderConfirmationView` offers it 1.5 s after "Order confirmed" (payment through; not while pending or after a failure), cancelled if the screen goes away first.
- Same rule for all (`YardPushCenter.shouldOffer`): only while `NotDetermined` (allowed or denied → nothing) and not within 7 days of "Not now" (`yard.push.softPromptDeclinedAt`). "Turn on" shows the system prompt; the FCM token is registered with `POST /api/devices` on sign-in and app start whatever the permission, so nothing else is needed once allowed.
- You › Notification settings: `val request = rememberNotificationsPermissionRequest { allowed -> }`, `NotificationsPermission.status(context)`, `NotificationsPermission.openSystemSettings(context)`.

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
member (`YardPushCenter.studioCapable`, set by `YardPushNotifications()`).
