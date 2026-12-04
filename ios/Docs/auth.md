# Auth (Features/Auth)

## Screens
- **SignInView()** — logo, "Sign in or join", one "Continue with …" button per provider the server
  lists (Google via Auth0 by default), demo shopper button only when the server allows it, email +
  password card (password eye), "Email me a sign-in link", "Forgot password?", Create account mode
  (name/email/new password → "Check your email" panel). Server sentences shown as-is; server
  `fields` go under their fields. Already signed in → "You're signed in" with Continue / Sign out.
  On success: `await session.didSignIn()`, confirm `session.isSignedIn`, then Welcome (first time on
  this device) or `router.dismissSheet()` (or `dismiss()` when pushed).
- **WelcomeView()** — the website's /welcome: 3 skippable steps (categories, looks, brands to follow),
  progress bar, Back / Skip / Continue bar, "Skip setup". Signed out → sign-in empty state.
- AuthAppHandoff — social sign-in (Google, Apple, Auth0 …) through the native-app hand-off (below).

## Endpoints
GET /api/auth/providers · POST /api/auth/sign-in · POST /api/auth/sign-up · POST /api/auth/magic-link ·
POST /api/auth/password/forgot · GET /api/auth/oauth/{provider}/app-start (in the web session) ·
POST /api/auth/oauth/app-exchange · POST /api/auth/demo ·
GET /api/session (via SessionStore) · GET /api/catalog/categories · GET /api/catalog/brands ·
POST/DELETE /api/follows (via FollowStore). Helpers (not wired): POST /api/auth/magic-link/consume,
POST /api/auth/verify-email/confirm.

## Social sign-in: Safari's session + the app hand-off (AuthAppHandoff.swift)
Same contract as Android (docs/APP.md › Google / Apple / Auth0 sign-in; AuthAppHandoff.kt):
1. `AuthPKCE`: a verifier of 32 bytes from `SecRandomCopyBytes` (base64url, 43 chars), kept in memory
   only by `AuthHandoffVerifier` and handed out once; challenge = base64url(SHA-256(verifier)).
2. `AuthHandoffSession` opens
   `GET /api/auth/oauth/{provider}/app-start?client=ios&challenge=…&mode=signin&actor=shopper|brand[&connection=…]`
   in an `ASWebAuthenticationSession` (callback scheme `yard`, `prefersEphemeralWebBrowserSession =
   false`). It shares Safari's cookies, so someone already signed in to Google in Safari only picks
   their account. iOS first asks "“Yard” Wants to Use “yardstore.space” to Sign In" (system prompt).
3. The provider signs the person in; the website redirects to `yard://auth/complete?code=…` (success)
   or `?result=<refusal>` (no code). Only the session's completion handler takes it
   (`AuthHandoffCallback.parse`: exactly `yard://auth/complete`); `onOpenURL` ignores that link.
   A refusal shows the app's own words (`AuthOAuthResult.messages`; anything unknown: "Sign-in could
   not be completed."). The link's `message` is never shown. Closing the sheet is silent.
4. `POST /api/auth/oauth/app-exchange { code, verifier }` sets `yard_s` (or `yard_b` for a brand) in
   `HTTPCookieStorage.shared` and answers `{ status, result, isNew, provider, actor, profile }`.
   400 `invalid_code` → "This sign-in link expired or could not be verified. Start again.".
   Then `session.didSignIn()`; a new account (no recorded shop-or-sell choice) gets the role screen.

Callers: SignInView (sign-in and sign-up modes: both `mode=signin&actor=shopper`; `team_account`
offers "Sign in to Yard Admin"), YouAccountView "Confirm with …" before an email change
(`mode=signin&actor=shopper`: a fresh sign-in counts as re-confirmed for 10 minutes; a different
account is reported and the email isn't changed), Studio money actions (`StudioProviderReauth`,
`actor=brand`). Admin sign-in is separate (AdminHandoff.swift: ephemeral, https callback).

## Local state
`@AppStorage` keys in `AuthOnboarding`: `yard.onboarded` (Bool), `yard.interests`,
`yard.aesthetics` (comma-separated slugs). The website keeps these per browser too (no server API).
Home/You may read them (e.g. order Discover, an "Edit interests" row pushing `.welcome`).

## Unfinished / for the integrator
- Email links (`/auth/magic?token=`, `/auth/verify?token=`) open Safari: the Router sends `/auth/*`
  out of the app. `AuthEmailLinks.canHandle(_:)` / `handle(_:session:)` are ready to call from
  `onOpenURL` (needs universal links / AASA for yardstore.space to reach the app).
- Password reset finishes on the website (`/auth/reset`).
- Foundation note: `YardPillButtonStyle(style:)` is not callable outside YardButton.swift (its
  private `@Environment` property makes the memberwise init file-private). Auth uses its own
  `AuthPillButtonStyle`; giving `YardPillButtonStyle` an explicit `init(style:)` would fix it for all.
