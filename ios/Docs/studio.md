# Studio in the app (iOS)

Contract: `docs/APP.md` › "Studio in the app" (server f235247). Code: `Yard/Features/Studio/`.

## Flow
- **Role screen** (`RoleChoiceView`, full screen from `RootView`): shown for a signed-in account with no
  recorded choice (per account, on this device) and no brands. Shop → straight in (Welcome is skipped).
  Sell → the short application. Demo accounts never see it.
- **Application** (`SellerApplicationView`, rules in `SellerApplicationForm`): name (live label) →
  Instagram/website (scan hint) → category chips (`GET /api/catalog/categories`) → city/country
  (locale default) → slide to submit → confetti. 400 field errors jump to their step; 409 offers the
  website; 422 shows the rule (and "Open Studio" when already approved). Pending shows on You.
  "Skip now, finish later": steps 1–4 have **Skip** (`YardButton(.secondary, fullWidth: false)`
  beside Continue, as in Welcome), which moves on without checking and keeps what was typed. On the
  last step a row whose step isn't complete (`SellerApplicationForm.status(of:)`, the same
  `problem(at:)` rules as Continue) shows a `Tag(.danger)` "Missing" (nothing given; the country alone
  doesn't count) or "Check this" (given but wrong) and reads Add / Fix instead of the pencil; tapping
  opens the step as before. Instagram and Website both belong to the link step: Missing on both when
  neither is given, else Check this only on the wrong one. While anything is missing, "Add the
  missing details to apply." sits above the slider and the slider is disabled (`isEnabled: false`).
- **Studio mode** (`StudioStore`, `StudioRootView`): default into Studio when a brand has
  `canOpenStudio`, remembering the last mode and brand per account. Every Studio call goes through
  `StudioStore.call`, which switches (`POST /api/studio/session/switch`) first and once more on a 401;
  a 401 from the switch itself asks for sign-in. Tabs: Home, Orders, Add (Quick add), Products, Me.
- **Money actions** (cancel/refund): a 403 `fields.reauth` shows an inline re-confirm: password
  (`POST /api/auth/reauth?as=brand`) or the provider via `ASWebAuthenticationSession` on
  `app-start?client=ios&actor=brand` + `app-exchange`, then `POST /api/auth/brand/switch` back to the
  active brand if needed, then the same idempotency key is retried.
- **Payout account** (`StudioPayoutAccountView`, rules in `StudioPayoutAccountLogic`): Me's balance card
  shows bank •••• last4, the account name, Verified, and the 24-hour cooldown; owners get Add / Change
  (others a read-only line). Full screen, two steps: bank (searchable `GET /api/studio/payouts/banks`) →
  10-digit number (grouped 4-3-3). At 10 digits, after 300 ms, `POST /api/studio/payouts/account/lookup`
  (cancelled if the bank or number changes; an answered pair is never asked again) shows the bank's
  name in a confirmation card. `lookup: false` or a 409 shows a "Name on the account" field instead.
  Save: `PUT /api/studio/payouts/account`; a 403 `fields.reauth` shows the same inline re-confirm as
  the money actions, then the same body is retried. Success bumps `dataVersion` (Me reloads).
- **Push**: `POST /api/devices { platform: "ios", token, appVersion, studio }` on sign-in / new token /
  Studio access change; `DELETE /api/devices` before sign-out. Taps with `scope: "studio"` open
  `link` (or `url`) via `StudioLink`, switching brand (`brandId`) and mode. `yard://studio/…` URLs too.

## Gaps
- Push: the app registers its **APNs** device token and the server sends iOS notifications straight to
  APNs (no Firebase on iOS). Needs the server's `APNS_*` settings (docs/DEPLOY.md › iOS pushes) and the
  Push Notifications capability (`aps-environment` entitlement, already in Entitlements/).
- Payout requests stay on the website (v1). The payout account is set in the app (Nigerian banks).
- Inbox: text replies only (no photo replies yet).
