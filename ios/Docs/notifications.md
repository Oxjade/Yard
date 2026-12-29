# Notifications (owner: notifications)

Folder: `ios/Yard/Features/Notifications/`

| File | What |
|---|---|
| `NotificationsView.swift` | `NotificationsView()` (route `.notifications`): the in-app list. Title + subtitle, All / Unread pill, groups **Today / Earlier**, icon tile per kind, unread dot (violet), relative time, tap → route + mark read, long-press → mark read/unread, toolbar **Mark all read**, pull to refresh. Skeleton, empty, unread-empty, error and signed-out states. `NotificationsListRow` is the row. |
| `NotificationsViewModel.swift` | `@Observable @MainActor` loader/marker, optimistic with rollback. |
| `NotificationsModels.swift` | `ShopperNotification` (the `notificationDto`), `ShopperNotificationKind` (category → icon/label), `NotificationsRouting.route(for: href)`. |
| `NotificationsPush.swift` | `NotificationsPermission`, `YardPushCenter`, `YardPushAppDelegate`, `.yardPushNotifications()`, the soft prompt sheet ("Never miss a drop" / "Get your reminder" / "Get delivery updates?" / the one-time "Want offers & picks?"). |

## Endpoints

- `GET /api/notifications?as=shopper` → `{ items: [{ id, key, recipient, category, title, body, href|null, at, read }] }` (newest first, max 100).
- `POST /api/notifications/read?as=shopper` with `{ keys: [key], read?: false }` or `{ all: true }` → `{ updated, keys, read }`. Keys are the server **event keys** (`key`), not ids.

Routing of `href` (always a same-origin path): `/inbox?thread=cv_…` → `.conversation(id:)` (handled here because `Route(url:)` doesn't read `thread`), everything else through `Route(url:)` (`/you/orders/{id}`, `/drops/{slug}`, `/products/{slug}`, `/brands/{handle}`, `/wishlist`, `/charts`). Unknown Yard paths open on the website.

Kinds: drop (`drop_update`), order (`delivery_update`, …), message (`new_message`), follow (`followed_activity`, `chart_movement`, …), wishlist (`price_drop`, `back_in_stock`), account, offers (`offers`: Offers & picks, label "Offers & picks", `sparkles`), other.

## Foundation: lines to add to `App/YardApp.swift`

```swift
@UIApplicationDelegateAdaptor(YardPushAppDelegate.self) private var pushDelegate   // property in YardApp
...
RootView()
    .environment(...)            // all the existing .environment calls first
    .yardPushNotifications()     // needs Router, FollowStore, SessionStore
```

Also needed in `project.yml` for real pushes: the Push Notifications capability (`aps-environment` entitlement, `development`/`production`). Without it registration fails quietly (`YardPushCenter.registrationError`).

## Permission timing

Sellers get the system popup by itself (Docs/studio.md › Asking for notifications). Shoppers are never asked on launch: Yard asks them at three moments, each with the same soft sheet (`YardPushCenter.PrimingReason` → its title and message) before the system prompt:

- **First follow** (`.follow`, "Never miss a drop"): `.yardPushNotifications()` watches `FollowStore.followedIds`; the first time the shopper taps Follow (one id added after the list has loaded).
- **Drop reminder** (`.dropReminder(name)`, "Get your reminder"): Drops agent calls `NotificationsPermission.didSetDropReminder(dropName:)` (or `didSetDropReminder()`) after a reminder is set.
- **Successful order** (`.order`, "Get delivery updates?" / "We'll tell you when your order ships, when it's close, and when it arrives."): `OrderConfirmationView` offers it 1.5 s after the screen shows "Order confirmed" (payment through; not while pending or after a failure), so the badge lands first. Leaving the screen before then cancels it.

Same rule for all three (`YardPushCenter.shouldOffer`): not for an account Studio asks by itself (`studioAsks`), only while the system prompt has never been shown (`.notDetermined`; allowed or denied → nothing, no nagging) and not within 7 days of "Not now". "Turn on" shows the system prompt and, when allowed, registers for remote notifications, which uploads the token (`POST /api/devices`) as on every sign-in. You agent: `NotificationsPermission.status()` / `request()` / `openNotificationSettings()` (Yard's own notifications page) are available for the notification-settings screen.

Tests: `YardTests/NotificationsPrimingTests.swift` (the offer rule, each moment's copy).

## Offers & picks prompt (one time)

Promotional notifications are opt-in and off by default (docs/APP.md › Offers & picks; the switch is
in You › Settings › Notifications › From Yard, Docs/you.md). The app asks **once ever** with the same
soft sheet (`PrimingReason.offers`: sparkles icon, "Want offers & picks?", "New from brands you
follow, drops, price and stock alerts, weekly picks. At most 1 a day and 3 a week, never 10pm–8am
Lagos time. Off unless you say yes; switch off any time in Settings.", **Yes, send them** /
**Not now**; a taller sheet, `.fraction(0.75)`, so the rules fit).

- **When**: `.yardPushNotifications()`'s follow hook, on a Follow tap that leaves the shopper following
  **two or more** brands (`offersMinimumFollows`), never on launch and never with a first follow.
- **Rule** (`YardPushCenter.shouldOfferOffers`, pure): notifications already allowed (authorized,
  provisional, ephemeral; never asked → the notifications prompt's moment instead; denied → nothing),
  not asked before on this phone, signed in, and offers still off on the server
  (`GET /api/notifications/preferences?as=shopper` right before showing; already on from Settings, the
  website or another phone → recorded as asked, never shown). Offline → nothing, a later follow tries again.
- **Yes**: `PATCH /api/notifications/preferences?as=shopper { "inApp": { "offers": true }, "offersSource": "prompt" }`
  (`YouOffersAPI.set`), then a toast ("Offers & picks on. Switch them off any time in Settings." or the error).
- **Not now** (or swiped away): recorded in `UserDefaults` (`yard.push.offersPromptDeclinedAt`), never asked
  again; nothing is sent (offers stay off). The notifications prompt's 7-day "Not now" is separate.
- Shown once: `yard.push.offersPromptAskedAt` is set when it appears.

Tests: `YardTests/OffersPicksTests.swift` (the rule, copy, "Not now" is final, the `offers` kind, the PATCH body).

## Device token

The token is stored as hex in `UserDefaults` (`yard.push.apnsToken`) and `YardPushCenter.shared.deviceToken`. `YardPushCenter.uploadTokenIfPossible()` is the single place that sends it: `POST /api/devices { platform: "ios", token, appVersion, studio }` (shopper session). The phone is registered:

- right after sign-in (`accountChanged(to:)`), also when another account signs in after a session that ended without a sign-out;
- right after notifications are allowed (`NotificationsPermission.request()` → APNs token → upload);
- on launch and on every return to the app while notifications are allowed, so allowing them in the Settings app, a new token or a failed try is picked up;
- when the account's Studio access is known (`setStudioCapable`), again with `studio: true` if the token went first. One request at a time, so an earlier one never lands last.

`PushRegistration` remembers what the server has (token, Studio access, account), so nothing is sent twice. `DELETE /api/devices` before sign-out (`unregisterDevice()`) is the last thing sent: a registration on its way lands first (cut off after 3 s) and none follows until someone is signed in again. Tests: `YardTests/NotificationsPrimingTests.swift`, `YardTests/StudioNotificationsTests.swift`.

`YardPushCenter.systemStatus` is what the system allows, read on launch, on every return to the app and after the system popup; the Studio banner and card follow it by themselves.

Push payload: `{ "aps": { "alert": { "title", "body" } }, "href": "/you/orders/ord_1", "key": "<event key>" }`. A tap routes `href` (orders/inbox in the You tab, the rest in Home); no `href` → the notifications list.

## Unfinished

- No realtime (`notification.created` over the web's realtime bus); the list refreshes on open and pull-to-refresh.
- No unread badge elsewhere in the app (no shared bell); `NotificationsViewModel.unreadCount` exists if one is wanted.
- Mark-read on a push tap is not sent (needs the `key` in the payload; the list marks it read when opened from there).
