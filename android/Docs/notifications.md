# Notifications (Android, owner: notifications)

Package: `app/src/main/java/space/yardstore/app/features/notifications/`. Mirrors `ios/Yard/Features/Notifications/`.

| File | What |
|---|---|
| `NotificationsView.kt` | `NotificationsView()` (`Route.Notifications`): top bar with **Mark all as read** (glass ✓, dimmed when nothing is unread), display header + subtitle, All / Unread `SegmentedPill`, **Today / Earlier** cards, `NotificationsListRow` (kind icon tile, title, body, "Kind · 3h ago", violet unread dot). Tap opens the route and marks it read; long-press opens a small menu with Mark as read / unread (the iOS context menu). Pull to refresh (`PullToRefreshBox`). Skeleton, empty, unread-empty, error and signed-out states. Light/dark previews. |
| `NotificationsViewModel.kt` | Loader/marker, optimistic with rollback (`setRead`, `markAllRead` run in `viewModelScope`, report errors via callback → toast). |
| `NotificationsModels.kt` | `ShopperNotification`, lossy `NotificationsListResponse`, `NotificationsReadBody/Result`, `ShopperNotificationKind` (category → icon/label), `NotificationsRouting.route(href)`. |
| `NotificationsRemotePush.kt` | FCM: `YardMessagingService` (onNewToken / onMessageReceived), `YardPushMessage` (payload → notification, href safety, background-tap extras), `YardPushNotifier` (channel `yard_updates`), `PushDevicesAPI` (POST/DELETE /api/devices), `YardFirebase` (safe when Firebase isn't configured). See `Docs/connect.md`. |
| `NotificationsPush.kt` | `NotificationsPermission`, `rememberNotificationsPermissionRequest`, `YardNotificationChannels`, `YardPushCenter`, `YardPushNotifications()` root host, the soft prompt sheet ("Never miss a drop" / "Get your reminder" / "Get delivery updates?"). |

Tests: `app/src/test/java/space/yardstore/app/features/notifications/NotificationsTest.kt` (MockWebServer; soft prompt rule and copy),
`NotificationsRemotePushTest.kt` (9: mapping, href safety, tap extras, exact /api/devices requests, DELETE before sign-out),
`NotificationsPrimingTest.kt` (Robolectric: `offerPermission` never asked / allowed / denied / "Not now").

## Endpoints

- `GET /api/notifications?as=shopper` → `{ items: [notificationDto] }`.
- `POST /api/notifications/read?as=shopper` `{ keys: [key], read }` or `{ all: true }` (nulls are never sent; the route is `.strict()`).

## Permission (Android 13+ `POST_NOTIFICATIONS`, declared in the manifest)

- `NotificationsPermission.status(context)` → `NotDetermined` / `Denied` / `Authorized`. Android can't tell "never asked" from "denied", so Yard stores `yard.push.permissionRequested` (SharedPreferences `yard.push`) when it shows the system prompt; a "no" to a system prompt shown elsewhere (drop reminder, live tracking) also reads as `Denied` once the system offers a rationale (needs an Activity context). Android ≤ 12: no runtime prompt, never `NotDetermined`.
- Soft prompt moments as iOS (`YardPushCenter.PrimingReason`, each with its title and message): after the first Follow (`Follow`, watched by `YardPushNotifications()`); `NotificationsPermission.didSetDropReminder(context, dropName)` from Drops (`DropReminder`); and after a successful order (`Order`, "Get delivery updates?"): `OrderConfirmationView` offers it 1.5 s after "Order confirmed" (payment through; not while pending or after a failure), cancelled if the screen goes away first.
- Same rule for all (`YardPushCenter.shouldOffer`): only while `NotDetermined` (allowed or denied → nothing) and not within 7 days of "Not now" (`yard.push.softPromptDeclinedAt`). "Turn on" shows the system prompt; the FCM token is registered with `POST /api/devices` on sign-in and app start whatever the permission, so nothing else is needed once allowed.
- You › Notification settings: `val request = rememberNotificationsPermissionRequest { allowed -> }`, `NotificationsPermission.status(context)`, `NotificationsPermission.openSystemSettings(context)`.

## Channels

`YardNotificationChannels.create(context)` (idempotent) creates `drops`, `orders`, `messages`, `following`, `wishlist`, `account`, `general`, and `yard_updates` ("Updates", remote pushes from the website). `YardNotificationChannels.idFor(category)` / `idFor(kind)` picks one. The live-activity agent's ongoing order notification should use `ORDERS`.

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
