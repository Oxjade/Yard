# Faults and experience

The app notices by itself where people run into trouble and how each screen does, and tells Yard's own server (`POST
/api/quality`). The Control Center's Experience page shows it. Nothing of it is on screen in the app, nobody has to do
anything, and it chooses nothing for anyone: that is `Docs/activity.md`.

## The parts

| File | What it is |
|---|---|
| `core/quality/QualityTracker.kt` | the rules, without Android in them: visits, "is the content there?", what is a problem, the limits |
| `core/quality/QualityCenter.kt` | one for the app (`AppContainer.quality`): hears about the app, requests, photos and taps, and sends |
| `core/quality/QualityScreens.kt` | which screen is in front, from the navigation of `RootView`, `StudioRootView` and `AdminRootView` |
| `core/quality/QualityPaths.kt` | every screen as the website's page (`sitePath`) |
| `core/quality/QualityCrashes.kt` | crashes (written down by the dying app), freezes and native crashes (from Android, at the next start) |
| `core/quality/QualityWords.kt` | cleans an error's own text; the type and the place in Yard's code |
| `core/quality/TapWatcher.kt` | taps that do nothing |
| `core/quality/QualityReports.kt` | one visit, one problem, and the request bodies (20 + 20, 8 KB) |
| `core/networking/RequestWatcher.kt` | hears how every request to Yard ends, uploads too (OkHttp's own listener) |
| `core/networking/BatchSender.kt` | batches: ten seconds after the first thing and when the app is left, one try, shared with `core/activity` |

**A new screen needs nothing** but its line in `QualityPaths.kt` (the build fails without one). Only screens that
aren't in the navigation (Quick add, the payout account, the application, "What brings you to Yard?") are named by
hand, in `StudioNav.screen` and `RootView`. A new stepper, slider, gallery or map needs `Modifier.fastTapsAreFine()`.

## Visits

One for each time a screen is in front, sent when it ends: another screen takes its place, or the app is left.

- **Seconds** count only while the screen is in front and the app is on screen.
- **A route sheet** (`router.present`) is a visit of its own. The screen under it waits and goes on afterwards: one
  visit. Sheets and dialogs that belong to a screen are part of it.
- **Studio, the Control Center, the application and "What brings you to Yard?"** take the place of what is under them.
- **The app put away** ends the visit. Coming back is a new one. Android's own questions in front of the app (a
  permission) only stop the clock, and rotation, dark mode or a new text size change nothing.
- **Passing by:** a screen in front for less than 0.3 s with nothing wrong isn't a visit, and going back to the one
  before it goes on with that one's visit. So quick switching between tabs counts nothing twice.
- **Signing out** sends what is waiting first. The screen's visit goes on.

### Is the content there?

One signal for every screen: **the requests it starts within its first half second have all been answered.** `ms` is
the time the screen was in front until then.

- Only what is read counts (`GET`), and only `/api/`. Not counted, because no screen waits for them: the session,
  unread counts, the offer line, app checks, follower counts. The bag, follows and saves count only on their own
  screens.
- At the start of the app a screen can wait for the session first; then its first half second begins when that is
  known. So does it when a request is cancelled to be made again.
- A screen that asks for nothing had its content at once: 0. So has one whose content came before: back from another
  screen, or from outside the app, it is still there while it loads again.
- **Null** when it isn't known: a request failed, the person left before it was there, or the page is the website's
  own (`/legal/…`, a WebView). Left after more than 4 s of waiting: the time they waited.
- What it doesn't see: photos (they arrive one by one; a missing one is a problem of its own), drawing, and the time
  Android needs to start the app before the first screen.

## Problems

| Kind | When | `code` |
|---|---|---|
| `failed` | a request answered 5xx, 408 or 429, took too long, or got no answer | `http_500`…, `timeout`, `network` |
| `slow` | the content came, or was given up on, after more than 4 s; a request took more than 8 s | `screen`, `request` |
| `photo` | Coil couldn't load a photo from the web | |
| `stuck` | four taps on one spot (24 dp) within 1.5 s and nothing happened | |
| `crash` | the app went down | the error's type, or the signal |
| `frozen` | Android closed the app because it no longer reacted (ANR) | |

- **Not a problem:** answers that say something normal (400, 401, 403, 404, 409, 422…), cancelled requests, anything
  without an answer while the phone is offline or the app was put away meanwhile, and what the app sends by itself
  (`/api/quality`, `/api/activity`, `/api/funnel`, `/api/signals`, app checks). `/api/media` is left to `photo`. There
  are no streams or prefetches in this app.
- A failed request belongs to the screen that made it, also when that has gone.
- **Limits:** the same problem once a visit, ten different ones a visit, 50 an hour. The visit still says that
  something went wrong.

**Taps.** `MainActivity.dispatchTouchEvent` shows each touch to `TapWatcher` and passes it on untouched. "Nothing
happened" means: from the first tap until 0.6 s after the last there was no other screen, no request **and not one new
picture drawn**. That is strict on purpose. A button that lights up under the finger counts as an answer, and on a
screen where something moves all the time nothing is ever reported. Text fields with the keyboard open and
`fastTapsAreFine()` are left out, and touches in sheets and dialogs (windows of their own) aren't seen.

## Crashes and freezes

- `QualityCrashes.install` is the first thing the app does. Its handler writes the crash to a small file and **always
  passes it on** to the handler that was there before, whatever happens while writing.
- At the next start the app tells it, with the version it happened in, and deletes the file once the server has it.
  One try per start.
- **Freezes and native crashes** end the app without a word. Android keeps the reason (`ApplicationExitInfo`, Android
  11 and later); the next start reads it once. A freeze the app got over by itself, and one in the background, isn't
  told.
- `killed` is true when the app was on screen: that visit was never sent, and the server counts it.
- **On disk, in `no_backup/quality/`, and nothing else:** `screen` (the path of the screen in front and the app's
  version) and `endings` (crashes not sent yet: type, places in Yard's code, cleaned message).

**`message`** is the first line of the error's text, at most 200 characters. What is in quotes, values of fields,
e-mail addresses, phone numbers, numbers of four digits or more, queries, files and long tokens become `…`. An
`APIError` has none: its text is the server's.

**`where`** is up to three places in Yard's own code as `Type.method`, the innermost first: `CartStore.load,
BagViewKt.BagView`. A lambda counts as the function it is written in.

**In a release build** it says the same names: `proguard-rules.pro` keeps those of Yard's own types and functions,
while R8 still removes what isn't used and optimises (about 110 KB more to download, checked with
`:app:minifyReleaseWithR8`). Two things differ from a debug build: R8 folds about one in five functions, mostly small
ones, into the one that calls them, and that one is named; and the one-letter names R8 makes up for lambdas are left
out. There are no line numbers in either build.

## Sending

In memory only, a batch about ten seconds after its first line and at once when the app is left, on a background
thread. A batch that fails is dropped; at most 200 lines wait. A 404 (an older server) switches it off until the app
is started again. It works the same with Personal picks off.

Ids in a request's address are left out in the app already (`GET /api/orders/[id]`). Never sent: account ids, names,
e-mail addresses, what was typed or searched, queries, the text of a page, pictures of the screen. Conversations,
people and payouts have no id in a path (`/inbox`, `/admin/users`).

## Google Play › Data safety

On top of what `Docs/activity.md` lists; collected, not shared, sent over HTTPS to Yard's own server:

| Type | What | Purposes | Collection |
|---|---|---|---|
| App info and performance › Crash logs | the error's type, the place in Yard's code, its cleaned text, the screen, the app's version | Analytics | required |
| App info and performance › Diagnostics | how long screens take, requests that failed or were slow, freezes, photos that didn't load, taps that did nothing | Analytics | required |
| App activity › App interactions | which screens were opened and for how many seconds, also with Personal picks off | Analytics | required |
| Device or other IDs | the ID in the `yard_anon` cookie, to count how many different people a problem reached | Analytics | required |

## Tests

`core/quality/`: `QualityTrackerTest` (visits, content, problems, limits), `QualityWordsTest` (cleaning),
`QualityReportsTest`, `QualityCenterTest` (batches, older server, telling a crash later), `QualityCrashesTest`,
`TapWatcherTest`, `QualityPathsTest` (every screen has a page), `QualityScreensTest` (the whole app through its
navigation) and `QualityActivityTest` (the real activity: left, back, restarted in place, touched).
`core/networking/RequestWatcherTest`.
