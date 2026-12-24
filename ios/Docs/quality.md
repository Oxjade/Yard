# Faults and experience

The app notices by itself where people run into trouble and sends it to `POST /api/quality`, like the website
and the Android app. The Control Center shows it under Experience. Code: `Yard/Core/Quality/`. Nothing of it is
visible in the app.

It names no one: no account, no name, no typed word, no search, no answer's body. It chooses nothing for anyone
either, so it also runs with Personal picks off. It has nothing to do with the activity recorder (activity.md),
which learns what people like.

## Which screen is in front (`ScreenWatch`)

Screens say so in the few places that build them all, not each in its own view:

- `.watchedScreen(path)` is on `RouteView` (every shopper route), on the shopper's, Studio's and the Control
  Center's tabs, and inside `studioDestinations()` and `adminDestinations()`. Quick add, the payout account, the
  seller application, "What brings you to Yard?" and Welcome after sign-in have their own.
- `.watchesScreens()` is once at the root: which part of the app shows (`ScreenStage`), how many screens are
  pushed there, and whether the app itself is in front.

The path is the website's page for the same screen (`sitePath` in `QualityPaths.swift`). The switches there have no
`default`, so a new route doesn't build until it has one. What was searched for, conversations, payouts and
accounts have no part in a path. Something new the root presents over the app goes in `ScreenStageModifier`, like
`RootCover` for activity.

One visit goes on until the screen is left:

| What happens | The visit |
|---|---|
| The root's sheet, a full-screen flow (Quick add, the payout account…) or the Control Center opens over it | Waits; goes on afterwards |
| The notifications prompt, Control Centre, a call | Waits; goes on afterwards |
| Another tab, a screen pushed or popped, Studio opened or closed | Over |
| Another screen is only passed, and they are back within 0.3 s | Goes on, as if nothing had happened |
| The app goes to the background | Over, and sent; coming back is a new visit |
| A swipe back that is let go again | Nothing |
| A screen's own sheets (sizes, filters, photos) | Count as the screen |
| Signing out | Nothing: a visit belongs to no account |

A screen in front for less than 0.3 s was only passed, as on Android: it isn't sent and wasn't opened, unless something
went wrong on it.

## When a screen's content is there (`ms`)

**When no loading placeholder shows on it any more.** Every screen draws its loading state with `Skeleton`
(Studio's and the Control Center's Home with `StudioHomeSkeleton`, a Studio chat with a spinner), so those report
themselves with `.countsAsPlaceholder()`.

- No placeholder at all is 0 ms. One part that starts to load within half a second after another is the same wait.
- An error in place of the content also ends the wait: they are no longer waiting. The failed request says the rest.
- Placeholders below the bottom edge when they appear don't count (the rails under a product), nor do photos.
- Only time in front counts. The placeholder's own fade (a quarter of a second) is part of the wait.
- Left before it was there: null, or the time they waited when that was over 4 s.
- Coming back to a screen whose content was there already: null, nothing was opened.

A loading state drawn with anything else needs `.countsAsPlaceholder()`, else the screen counts as there at once. That is
for what a screen can open with: a spinner further on (the categories in Quick add's second step) changes nothing.

## What counts as a problem

| Kind | When | Code |
|---|---|---|
| `failed` | A request to Yard got 500 to 599, 408 or 429 | `http_500`… |
| `failed` | No answer although the phone says it is online | `timeout`, `network` |
| `slow` | Content after more than 4 s | `screen` |
| `slow` | One request answered after more than 8 s | `request` |
| `photo` | A photo in `RemoteImage` couldn't be loaded | none |
| `crash` | The app died | the exception (`ns_range_exception`) or the signal (`sigtrap`) |
| `frozen` | iOS says the app hung | none |

Not a problem: 400, 401, 403, 404, 409, 422 and other normal answers, cancelled requests, no connection, a request cut
off because the app was put away, a request made before any screen was in front, and the background senders themselves
(`/api/quality`, `/api/activity`, `/api/funnel`, `/api/signals`, realtime, photos fetched ahead). Nor is the app's own
security check (`/api/app/attest`): when it fails, the app goes on without it and nobody notices.

Requests are watched where they are made: `APIClient.data`, `AdminAPI`, and the uploads that build their own request.
A new one needs three lines: `let watched = QualityRecorder.shared.watch(request)`, then `watched?.failed(error)` or
`watched?.answered(response)`. Ids in a request's path are sent as `[id]`.

The same problem is told once a visit, at most 10 different ones a visit and 50 an hour.

**Taps that do nothing (`stuck`) are not reported from iPhone.** Knowing that nothing changed on screen means listening
to every touch and comparing the screen, and that can't be shown never to hold a touch back.

## Sending (`QualityRecorder.shared`)

- Everything returns at once and is worked out on a queue of its own, off the main thread.
- What waits is sent 0.3 s after a screen is left (at most every 10 s), at the latest 10 s after a problem, and when the
  app goes to the background. At most 20 visits, 20 problems and 8 KB a request. A visit that was sent is over, also when
  they are back at once.
- What fails is dropped. A 404 (an older server) ends it until the app starts again.
- Off in unit tests.

## Crashes and freezes (`QualityCrashes.swift`)

The only things on disk, in the caches folder: the screen in front with the app's version (`screen.json`, removed when
the app goes to the background), and what an exception left (`crash.json`, removed once it arrived).

- An Objective-C exception nobody caught: `CrashWatch` notes its type, its cleaned words and Yard's own places in the
  stack, then passes it to the handler that was there before. The app dies as it would have. The next start sends it.
- Every other crash (a Swift trap, bad memory, iOS ending a stuck app) and every freeze: iOS keeps them and hands them
  over at a later start (MetricKit, `QualityDiagnostics`). MetricKit doesn't say which screen it was. A single crash of
  the version that died last time gets the screen noted then; the others, and all freezes, are sent as `/unknown`
  ("Another page").
- iOS also keeps the freezes the app got over, so those are told too. Android only tells the ones that closed the app, and
  on which screen: the two can't be compared.
- An app iOS closed for lack of memory is not told: nothing says so.

The words of an exception are cleaned (`QualityWords.message`): what is in quotes, e-mail addresses, numbers of four
digits or more, queries, files, memory addresses and long tokens become "…".

**Where it happened** (`where`): an App Store build has no names of functions in it, so a place is how far into Yard's
own code it is, in hexadecimal: `Yard.x1a2b3c`. It is the same on every phone with that build. To read it, take that
build's dSYM (Xcode's archive) and add 100000000 to the number:

    atos -arch arm64 -o Yard.app.dSYM/Contents/Resources/DWARF/Yard -l 0x100000000 0x1001a2b3c

## Tests

`QualityTests`: time and content of a visit, sheets, tabs, screens only passed, the payout account over Studio, swipe
back, limits, batches, cleaning, paths, what is and isn't a problem, crash notes, MetricKit's call stacks.
`StudioPayoutAccountTests` opens the payout account and looks whether it is watched. MetricKit itself only runs on a phone:
Xcode › Debug › Simulate MetricKit Payloads.

## Store forms

App Store privacy form: Crash Data, Performance Data and Other Diagnostic Data, for analytics and app functionality,
not used for tracking. Product Interaction is listed already (activity.md). The app has no privacy manifest file.
