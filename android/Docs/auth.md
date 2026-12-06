# Auth (features/auth)

Mirrors `ios/Yard/Features/Auth` file for file: AuthModels, AuthService (`AuthAPI`, `AuthEmailLinks`),
AuthAppHandoff (Android: Custom Tab sign-in hand-off, replaces the WebView sheet), AuthComponents (fields, links, Google mark,
social pill, `AuthOnboarding`), SignInModel / SignInView, WelcomeModel / WelcomeView, InterestsView.

## Screens
- **SignInView()** — logo, "Sign in or join", one "Continue with …" per provider from
  GET /api/auth/providers (Auth0 Google fallback if that call fails), demo shopper button only when
  the server allows it, email + password card (eye toggle), "Email me a sign-in link",
  "Forgot password?", Create account mode → "Check your email" panel. Server sentences shown as-is;
  server `fields` go under their fields. Already signed in → "You're signed in" with Continue / Sign out.
  On success: `session.didSignIn()`, confirm a shopper exists, then Welcome (first time on this
  device) or close (dismiss sheet / pop).
- **Shop or sell** — now the root's full-screen `RoleSelectionView` ("What brings you to Yard?",
  `features/sell/`, see `Docs/studio.md`), asked once per account on this device: after a new
  sign-up (social `isNew`, a new password account) and for any existing account that never answered
  here. Brand members and the demo shopper are never asked. `SignInView` closes after sign-in when
  `LocalStudioStore.current.needsRoleChoice` and the root shows it. Shop → straight in (one optional
  "Pick what you're into" step, reusing `WelcomeModel`'s categories and `AuthOnboarding.interests`,
  only when this device never did Welcome); Sell → the in-app short application (no Custom Tab).
- **WelcomeView()** — 3 skippable steps (categories, looks, brands to follow), progress bar,
  Back / Skip / Continue bar, "Skip setup". Signed out → "Make it yours" sign-in empty state.
  Android back steps back through the steps. Steps 1 and 2 are `WelcomeCategoriesStep` /
  `WelcomeLooksStep` and the bar sits in `WelcomeBarChrome` (all `internal`, shared with Your
  interests). Finish saves through `AuthOnboarding.savePicks`.
- **InterestsView()** (`Route.Interests`, InterestsView.kt; `InterestsScreen(model)` for previews and
  screenshots) — Your interests, mirrors iOS: Welcome's first two steps on one page ("What do you
  shop for?" chips from GET /api/catalog/categories, then "Which vibes feel like you?"), no brand
  step, pre-filled with the saved picks (`rememberSaveable`), Save bar (`WelcomeBarChrome` +
  `YardButton("Save")`, enabled once the chips differ from what's saved). Save →
  `AuthOnboarding.savePicks`, success toast ("Saved. For you now leads with what you picked." / "…
  shows a bit of everything for now."), then `LocalBackAction` (pops; in the two-pane Settings
  detail there is no back, so the page stays and Save turns off). Pushed from You › Settings › Your
  interests and Home's "Make For You yours" card. Signed in or out. Rules and words in
  `InterestsEditing` (pure, `InterestsEditingTest`).
- Social sign-in opens a **Custom Tab** (no in-app WebView); see `Docs/connect.md`.

## Tablets & large screens
- **SignInView**: the form column is capped at a reading width (`signInReadingWidth`: full width on
  phones, `min(contentMaxWidth, 560dp)` on Medium/Expanded) and centred with `AdaptiveContent`;
  background and top bar stay full-bleed. As a route sheet it already sits in the ≤ 560dp dialog.
- **WelcomeView**: steps in `AdaptiveContent` (720/960dp), the bottom bar's buttons capped the same
  way (its surface stays full width); suggested brands two per row on `isWide` (`welcomeBrandColumns`).
- **InterestsView**: the chips in `AdaptiveContent`, the Save bar in `WelcomeBarChrome` (as Welcome).
- `@YardTabletPreviews` on SignIn, Welcome and Your interests.

## State
- Sign-in name, email, mode and the "check your email" address live in the ViewModel's
  `SavedStateHandle` (survive process death); the password never does. Welcome picks
  (categories / looks), step and the follow baseline use `rememberSaveable`.
- Touch targets: password eye, text links and "Skip setup" are ≥ 48dp.

## Endpoints
GET /api/auth/providers · POST /api/auth/sign-in · POST /api/auth/sign-up · POST /api/auth/magic-link ·
POST /api/auth/password/forgot · GET /api/auth/oauth/{provider}/app-start (in the Custom Tab) ·
POST /api/auth/oauth/app-exchange · POST /api/auth/demo ·
GET /api/session (SessionStore) · GET /api/catalog/categories · GET /api/catalog/brands ·
POST/DELETE /api/follows (FollowStore). Helpers (not wired): POST /api/auth/magic-link/consume,
POST /api/auth/verify-email/confirm (`AuthEmailLinks`).

## Social sign-in: Custom Tab + hand-off code
Google rejects OAuth in WebViews, so every social button (google / apple / auth0 connections) opens
`/api/auth/oauth/{provider}/app-start?client=android&challenge=…` in a Custom Tab with a PKCE
challenge; the website redirects to `yard://auth/complete?code=…`, `MainActivity` hands it to
`AuthAppHandoff.complete`, which POSTs `/api/auth/oauth/app-exchange { code, verifier }` (session
cookie into the app's jar), refreshes the session and publishes the outcome that `SignInView`
finishes (shop-or-sell, Welcome, close; errors in the website's words). The verifier survives
process death (SharedPreferences, 10 min). Full flow and requests: `Docs/connect.md`.

## Local state
SharedPreferences `yard` (`Config.preferences`), same keys as iOS `@AppStorage`: `yard.onboarded`
(Boolean), `yard.interests`, `yard.aesthetics` (comma-separated). Read/write via `AuthOnboarding`
(`savePicks(interests, looks)` writes both). `AuthOnboarding.picksVersion` (snapshot state) bumps
whenever the interests or looks actually change, so Compose can follow them (the stand-in for iOS
`@AppStorage` observation): Home's For you starts over and sends them as `interests=` / `looks=`, the
"Make For You yours" card goes, the Settings row's count updates (home.md, you.md). Welcome's skip
toast ("You can add interests any time in Settings") points at You › Settings › Your interests.

## Differences from iOS
- Welcome after sign-in replaces the form in place (animated) instead of a NavigationStack push:
  the route sheet's NavHost isn't reachable from features. Finishing Welcome closes sign-in, as on iOS.
- Social sign-in: Custom Tab + `yard://auth/complete` hand-off (iOS still uses its web sheet until it moves to the same endpoints).
- Apple mark: no Apple logo in Material icons; a phone icon is used (Apple is off on the server today).
- MFA (admin-only accounts): no MFA screens, as with the password form; the hand-off says to sign in on the website.
- Haptics: LongPress / TextHandleMove feedback for success / selection.

## For the integrator
- `MainActivity.handleLink` should call `AuthEmailLinks.canHandle(url)` / `handle(url, session)`
  before `router.open(url)` so `/auth/magic` and `/auth/verify` links finish sign-in in the app.
- Password reset finishes on the website (`/auth/reset`).

## Tests
`app/src/test/java/space/yardstore/app/features/auth/`: AuthModelsTest (8), SignInModelTest (12,
MockWebServer), AuthAppHandoffTest (13: PKCE vector, app-start URL, link parsing, exchange), WelcomeModelTest (9, MockWebServer), AuthAdaptiveTest (6:
reading width, brand columns, picks saver, SavedStateHandle restore without password), InterestsEditingTest (4:
Save only on a change, toast and row words, `picksVersion` not bumped by an unchanged value). Screenshots: `interests`
(phone and tablet, `ScreenScreenshotTest`). `AuthAPI.clientOverride`
/ `baseOverride` and `WelcomeModel(api, base)` are the test hooks.
