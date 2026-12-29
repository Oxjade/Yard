# Deploying Yard

`sudo yard-update` on the server deploys the branch the live copy is on (v3) without taking the site
down: it prepares the next release in the spare folder (`/home/yard/app-a` or `app-b`), runs the
backup and database migrations, switches the `/home/yard/app` symlink, restarts Yard and switches
back if the new release isn't healthy. `--status`, `--follow` and `--rollback` work as before.

## Builds happen on GitHub, not on the server

The server (1.6 GB RAM, with Postgres and the live site on it) is too small to run `next build`.
So GitHub Actions builds every push to v3 (`.github/workflows/build-release.yml`):

1. `npm ci`, `npm run build` (Node 22, as on the server) with the same settings the server's build
   used: `YARD_PUBLIC_URL`, `GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION` (repository
   variables, below), `YARD_DEPLOYMENT_ID` = the commit's first 12 characters, `YARD_SKIP_TYPECHECK=1`.
   `npm run build` also bundles the command-line tools into `tools/` (its postbuild,
   `scripts/bundle-tools.mjs`, with esbuild from the dev dependencies): `check-env.mjs`,
   `db-migrate.mjs`, `create-admin.mjs`, plain JavaScript that needs only `node`.
2. `npm prune --omit=dev`, then `server-scripts/yard-package.sh` packs `.next` (without its cache),
   the production `node_modules`, `tools/`, `public/`, `package.json`, `package-lock.json` and
   `release.json` (commit, build time and the settings above; `/api/health` reports this commit as
   `version`). It refuses to pack a build without `tools/`.
3. The archive `yard-build-<sha12>.tar.gz` and its `.sha256` are published as a prerelease tagged
   `build-<sha12>`. Only the 10 newest builds are kept.

`sudo yard-update` then:

| Step | What happens |
|---|---|
| [1/6] | fetches the code into the spare folder (still needed for migrations and scripts) |
| [2/6] | waits for the GitHub build of that exact commit, checking every 15 s (`… waiting for GitHub build (2m15s)`), for up to 20 minutes |
| [3/6] | downloads the archive, checks its sha256 and unpacks it. Dependencies: the shipped `node_modules` are used unless the folder already has the ones for this lockfile |
| [4/6] | backup, `db:migrate`, `geoip:update`, `search:reindex` |
| [5/6] | switch, restart, health check, automatic switch-back if unhealthy |
| [6/6] | warms the main pages |

If the GitHub build failed or didn't finish in 20 minutes, yard-update prints the Actions page
and stops: **the live site is not touched.** Fix and push again, re-run the workflow from that
page, or build on the server as before with `sudo yard-update --local` (slow; it needs the memory).

Don't deploy around **03:15 server time**: the nightly backup (`/etc/cron.d/yard-backup`) is reading every
table then. A migration that changes a table in use, such as `users`, waits for it, and the live site's own
queries on that table wait behind the migration and fail after 10 seconds. The backup in step 4 is finished
before the migrations start. For the same reason, close any `psql` window with an open transaction first.

A deploy now takes about a minute on the server once GitHub's build (5 to 10 minutes after the
push) is ready. Running `sudo yard-update` right after pushing is fine: it waits.

Only pushes to v3 build automatically. To deploy another branch, run the workflow by hand for it
(GitHub › Actions › Build release › Run workflow, pick the branch).

## One-time setup

### 1. Repository variables (GitHub)

github.com/Oxjade/Yard › Settings › Secrets and variables › Actions › **Variables** tab ›
New repository variable. Use the same values as in `/etc/yard.env` on the server:

| Name | Value |
|---|---|
| `YARD_PUBLIC_URL` | **required**, e.g. `https://yardstore.space` (the build fails without it) |
| `GOOGLE_SITE_VERIFICATION` | optional, the meta-tag token(s) from Search Console (docs/SEO-AI.md) |
| `BING_SITE_VERIFICATION` | optional, the meta-tag token(s) from Bing Webmaster Tools |

These are public values (they are in every page's HTML), so variables, not secrets. They are baked
into prerendered pages: after changing one, re-run the workflow (Actions › Build release › Run
workflow) and deploy. yard-update warns when the build's values differ from `/etc/yard.env`.
The workflow needs no secret; it publishes with the built-in `GITHUB_TOKEN`. If Actions can't
create releases, check Settings › Actions › General › Workflow permissions (the workflow asks for
`contents: write` itself, which is enough unless the organisation restricts it).

### 2. A read-only token for the server

github.com › your avatar › Settings › Developer settings › Personal access tokens ›
**Fine-grained tokens** › Generate new token:

- Name: `yard-vps-deploy`; expiration: as long as you are comfortable with (put a reminder in the calendar).
- Resource owner: Oxjade. Repository access: **Only select repositories** › `Oxjade/Yard`.
- Repository permissions: **Contents: Read-only** (Metadata: Read-only is added automatically).
  Recommended as well: **Actions: Read-only**, so yard-update sees a failed build at once instead of
  waiting for the 20-minute timeout.

If Oxjade is an organisation that requires approval for fine-grained tokens, an owner approves it
under the organisation's Settings › Personal access tokens › Pending requests.

### 3. The server

Add the token to `/etc/yard.env` (it stays `root:yard`, mode 640):

```sh
sudo nano /etc/yard.env
```

```
GITHUB_TOKEN_DEPLOY=github_pat_…
YARD_BUILD_SOURCE=ci
```

(`YARD_BUILD_SOURCE` defaults to `ci` whenever `GITHUB_TOKEN_DEPLOY` is set; `local` brings back
building on the server.) yard-update never prints the token and passes it to curl without putting
it on a command line; it doesn't hand it to the migration scripts either.
The Yard service reads `/etc/yard.env` too, so the running app has the token in its environment;
it can only read the repository, and nothing in Yard uses it.

Install the new yard-update (as root), from v3 once this change is there:

```sh
runuser -u yard -- git -C /home/yard/app fetch origin v3 && runuser -u yard -- git -C /home/yard/app show origin/v3:server-scripts/yard-update.sh > /usr/local/bin/yard-update && chmod 755 /usr/local/bin/yard-update
```

Then push to v3 (or run the workflow by hand once), and deploy:

```sh
sudo yard-update            # waits for GitHub's build, downloads it, migrates, switches
sudo yard-update --status   # from another SSH window: which step, how long
curl -s http://127.0.0.1:3000/api/health   # "version" is the deployed commit
```

## Checking the configuration

After changing `/etc/yard.env` (and before restarting), check it with the release's bundled checker,
as the `yard` user with the file loaded, from the live release:

```sh
sudo runuser -u yard -- bash -c 'set -a; . /etc/yard.env; set +a; cd /home/yard/app && node tools/check-env.mjs'
```

It lists every problem at once and exits 1, or prints `configuration OK: production, env …, Postgres
(…), payments …` and exits 0. Nothing secret is printed. Then `sudo systemctl restart yard`.
`node scripts/check-env.mjs` in the same folder hands over to `tools/check-env.mjs` (the script itself
imports TypeScript sources through the `@/` alias, which a release can't load without the dev
tooling). A release built before the tools were bundled has no `tools/`; deploy a newer build first.

## Checkout charges: the service fee (VAT is off)

On top of the pieces and their delivery, every checkout charges the shopper Yard's **service fee**.
**No VAT is charged** unless `YARD_VAT_BPS` is set. Both are set in `/etc/yard.env` (whole numbers;
blank = the default; a bad value is listed by the checker and stops a production boot):

| Variable | Default | |
|---|---|---|
| `YARD_VAT_BPS` | `0` | VAT in basis points. Blank or `0` = no VAT and no mention of it anywhere. `750` = 7.5%, Nigeria's standard rate. |
| `YARD_BUYER_FEE_BPS` | `200` | Service fee, basis points of the items subtotal (2%). `0` = no fee. |
| `YARD_BUYER_FEE_MIN_MINOR` | `10000` | Smallest fee, NGN kobo (₦100). |
| `YARD_BUYER_FEE_MAX_MINOR` | `250000` | Largest fee, NGN kobo (₦2,500). |

- **Service fee**: one per checkout (not per brand), the bps of the items subtotal after promo codes,
  clamped to the min/max. A checkout in another currency converts the min/max from NGN with the
  site's exchange rates.
- **VAT** (only with `YARD_VAT_BPS` set): only when the delivery country is Nigeria (NG) **and** the
  checkout charges in NGN. The VAT base is the items subtotal **plus the service fee**; delivery (a
  brand's rates, a courier's price, or ₦0 for store pickup) is a pass-through charge and is not in the
  base.
- **The old name `YARD_VAT_RATE_BPS` isn't read any more.** A server that still has
  `YARD_VAT_RATE_BPS=750` charges no VAT and says so in one line at boot; delete the line when you can.
- **Orders placed while VAT was on** keep it: their receipts and pages show it, refunds return it and
  the ledger books it exactly as before.
- Each line is rounded half up once, in integer minor units. The provider (Paystack or Bachs) is
  asked for exactly items + delivery + service fee (+ VAT when on); the server re-prices at checkout and
  refuses a total the browser didn't show. The fee and VAT are split across the checkout's brand
  orders by items subtotal (largest remainder, so the parts add up to the kobo).
- **Promo codes** (docs/APP.md › Promo codes) are the shop's own and the shop pays for them: a code
  comes off its pieces before the fee and VAT above are worked out, and never off delivery. The
  brand's part of the order is smaller, so the ledger, commission and payouts need nothing extra: there
  is no posting for a discount and no cost to Yard. Nothing to set in `/etc/yard.env`.
- **Not brand earnings.** The ledger books VAT to `vat_payable` (a liability Yard remits) and the
  fee to `platform_service_fees` (Yard's revenue). Commission and the brand's share are worked out
  on the brand's part of the order only, as before. Admin › Finance shows both balances.
- **Refunds**: a full refund or a cancellation returns the VAT and the fee too. A partial refund (a
  return of some pieces) returns the pieces plus the VAT on them; the service fee is kept.
- Worked example, Lagos, NGN: ₦25,000 piece + ₦3,000 delivery → service fee ₦500 (2%), total
  ₦28,500. (With `YARD_VAT_BPS=750`: VAT ₦1,912.50, 7.5% of ₦25,500, total ₦30,412.50.)

The values reach the bag and checkout through `GET /api/checkout/options` (`charges`), so a change
applies after a restart with no new build. Orders placed before the change keep what they charged.

**Old app builds.** The first apps send `X-Yard-Client: 1` and can't show the fee (docs/APP.md). Nothing proves a request comes from the app, so any script can send that header.
`YARD_LEGACY_APP_CHECKOUT` decides what such a checkout gets:

| Value | |
|---|---|
| `refuse` (default) | Refused with 409 "Yard now adds a service fee at checkout. Update the Yard app to place your order." Every checkout pays the fee. |
| `waive` | Priced without the fee, as the old app shows. A stopgap until updated apps (`X-Yard-Client: 2`) are in the stores: a script sending `1` skips it too. |

Any other value is listed by the checker and stops a production boot. The log counts both
(`[yard] checkout: legacy app …`), so you can see when the old builds stop.

## Delivery area

Yard delivers only to the countries in `YARD_DELIVERY_COUNTRIES` (in `/etc/yard.env`):

| Variable | Default | |
|---|---|---|
| `YARD_DELIVERY_COUNTRIES` | `NG` | Comma separated two-letter codes from `src/config/markets.ts` (NG, GH, KE, ZA, GB, FR, DE, US, MX, JP, KR). Unknown codes are ignored with a warning at boot; nothing valid left means `NG`. |

- Quotes, estimates and checkouts to any other country are refused with one reason, generated from
  the list: "Yard delivers within Nigeria only for now." (several countries: "Yard delivers to
  Nigeria and Ghana only for now."). `POST /api/checkout` answers 409 before anything is held or
  charged.
- Inside the list, each brand's own shipping zones still decide ("Doesn't ship to …" for a brand
  with no zone there).
- The list reaches the website and the apps through `GET /api/checkout/options`
  (`deliveryCountries`), so a change applies after a restart with no new build or app release.
- Before adding a country, check the brands have zones (or couriers) for it and that the payment
  provider charges in a currency shoppers there can pay in (`PAYSTACK_CHARGE_CURRENCIES` /
  `BACHS_CHARGE_CURRENCIES`).

## Courier handling charge and courier wallet top-ups

With couriers on (`YARD_SHIPPING_PROVIDER=shipbubble`, docs/SHIPPING.md), Yard adds a **courier
handling charge** to every live courier price. The shopper sees one delivery price (courier +
handling); there is no extra line, and delivery stays outside the VAT base.

| Variable | Default | |
|---|---|---|
| `YARD_COURIER_HANDLING_MINOR` | `10000` | Kobo (₦100). Added to each live courier price; Yard revenue (`platform_courier_handling`), never brand earnings or courier money. `0` = off. |
| `YARD_COURIER_EXCLUDE` | (empty) | Optional. Couriers Yard never offers at checkout, comma-separated courier ids or names, case-insensitive (`gigl, DHL Express`). Yard picks Standard (cheapest) and Express (fastest) from the rest. Bad entries fail the boot check. |
| `YARD_COURIER_TOPUP_DAILY_MAX_MINOR` | `10000000` | Kobo (₦100,000). The most the automatic courier wallet top-ups send from Yard's Bachs balance per Lagos day. |
| `YARD_COURIER_ABSORB_CAP` | `100000` | Kobo. The code default is unchanged; **the owner sets `YARD_COURIER_ABSORB_CAP=0`** in `/etc/yard.env`. |

**Courier wallet top-ups** (off by default, switched on in Admin › Delivery › Courier wallet
top-ups by an Owner or Finance admin, after saving the Shipbubble wallet's funding account there):
when a brand books a pickup the wallet can't cover, Yard sends exactly that order's courier money
from Bachs (₦50 Bachs fee on top, paid by the handling charge) and books the pickup once the wallet
shows it. Needs `YARD_PAYMENTS=bachs`, and the Bachs key's payout and balance scopes. Example:
₦3,000 courier → the shopper pays ₦3,100 delivery; Bachs sends ₦3,000 and charges ₦50; Yard nets
₦50. Full rules in docs/SHIPPING.md › Courier wallet top-ups.

## Password reset links

A reset link (Forgot password, and Admin › Users › Sign-in › "Send password reset email") works
once, for **2 hours** by default; a newer link voids the older one. `YARD_RESET_LINK_MINUTES` in
`/etc/yard.env` changes that:

| Variable | Default | |
|---|---|---|
| `YARD_RESET_LINK_MINUTES` | `120` | Whole minutes from `15` to `1440` (a day). Anything else fails the boot check ("YARD_RESET_LINK_MINUTES must be a whole number of minutes from 15 to 1440"). The reset email, the `/auth/reset` page and Admin's "expires in …" all say the configured time. Links already sent keep the expiry they were sent with. |

## Email

`EMAIL_PROVIDER` (`resend` or `postmark`), `EMAIL_API_KEY` and `EMAIL_FROM` send every email. The
address in `EMAIL_FROM` must be on a domain **verified with the provider** (its SPF and DKIM records
at the domain's DNS); until then the provider refuses every email to anyone but the account's owner.
Without the three settings nothing is sent.

What happens when an email isn't taken (`src/server/email/failure.ts`):

- **Our account** (the key is wrong or stopped, the sender isn't verified, the day's or month's
  sending limit is used up) or no answer: order, payout and account emails are kept and tried again,
  after 1, 5, 15, 30 and then every 60 minutes, for up to 72 hours. They go out by themselves once it
  works again. Links that expire sooner (password reset) aren't sent late.
- **The address** (it doesn't exist, or bounced before): it fails at once.
- Orders go before newsletters. When the sending limit is used up, newsletters and other optional
  email wait so orders get what is left.
- Everyone in Control Center who can read the audit log gets one notification a day, "Emails aren't
  going out", with the reason. One email that is refused for what is in it, or gets no answer while
  others go out, isn't one.
- An email that got no answer is repeated as the same request until it is taken, whatever comes in
  between, so an outage doesn't send it twice (with Resend for 24 hours, as long as it remembers one;
  Postmark is asked first whether it has it, and while it can't say, nothing is sent).

**One order's emails**: Control Center › Orders › the order › **Messages** shows each one, to the
buyer and the shop (addresses masked): Sent, Waiting or Not sent, with the reason. **Send again**
(Owner, Support) sends it once more, to the buyer's address as it is now. An email that is waiting,
or was written while no email service was set up (it goes out by itself within 3 days of being
written, once there is one), can't be sent again meanwhile. Audited
`order.message_resent`. API: `GET /api/orders/admin/{id}/messages`,
`POST /api/orders/admin/{id}/messages/{messageId}`.

**Sign in with Apple**: a buyer who hides their address has one at `privaterelay.appleid.com`. Apple
only passes on mail from senders registered at developer.apple.com › Certificates, Identifiers &
Profiles › Services › **Sign in with Apple for Email Communication**. Add the domain and the address
in `EMAIL_FROM` there; otherwise those buyers' order emails bounce.

## Bot protection: Cloudflare Turnstile (optional)

Sign-up, password reset, magic-link requests and brand applications always use a honeypot, a minimum
fill time and rate limits. With these two keys in `/etc/yard.env` the website also shows Cloudflare
Turnstile (free), checked on the server. Without them Turnstile is simply off and never blocks anyone.

| Variable | |
|---|---|
| `TURNSTILE_SITE_KEY` | public site key (the browser sees it) |
| `TURNSTILE_SECRET_KEY` | secret key (server only) |

1. Cloudflare dashboard (a free account is enough) › **Turnstile** › **Add widget**.
2. Name it "Yard", add the site's public hostname (and `localhost` only on a test server), Widget mode **Managed**, no pre-clearance. Create.
3. Copy the **Site Key** and **Secret Key** straight into `/etc/yard.env` on the server
   (`sudo nano /etc/yard.env`, the file stays `root:yard`, mode 640). Never paste them in chat, an
   issue or a commit.
4. Check the configuration (above), then `sudo systemctl restart yard`.

Only requests from a web browser need the Turnstile token: the mobile apps call the same endpoints
without one (docs/APP.md "Bot protection"). If Cloudflare can't be reached, requests go ahead and the
log says `[yard] human-check: Turnstile unreachable`. Bot refusals are logged
(`[yard] human-check: … refused as a bot`) and counted (`human.bot.*`, `human.challenge_*`).

`YARD_MAX_BRANDS_PER_ACCOUNT` (optional, default 3): the most brands one account may own; a new
application beyond it is refused. One application may wait for review per account at a time, and a
brand application needs a verified email.

The disposable-email list is vendored (`src/server/auth/disposable-domains.data.ts`). Refresh it with
`npm run email:disposable-update` now and then, review the diff and commit it.

## App attestation: Play Integrity and App Attest (optional)

The apps prove they are the real Yard app on a real device when they sign up, ask for a password
reset or a magic link, or apply to sell (docs/APP.md "App attestation"). Without the settings below
a platform is simply off; nothing breaks before the store accounts exist.

| Variable | |
|---|---|
| `YARD_APP_ATTEST` | `off`, `monitor` (default) or `enforce` |
| `PLAY_INTEGRITY_PACKAGE_NAME` | the Android package, `space.yardstore.app` |
| `PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER` | the linked Google Cloud project's **number** (public; the app needs it) |
| `PLAY_INTEGRITY_CERT_SHA256` | the app signing certificate's SHA-256 as Play Console shows it (`AB:CD:…`); comma separated for several |
| `GOOGLE_APPLICATION_CREDENTIALS_PLAY` | **path** of the service account's JSON key file on the server, e.g. `/etc/yard/play-integrity.json` |
| `APP_ATTEST_TEAM_ID` | Apple Developer Team ID (10 characters) |
| `APP_ATTEST_BUNDLE_ID` | the iOS bundle id, `space.yardstore.app` |
| `APP_ATTEST_ENV` | `production` (App Store and TestFlight builds; default) or `development` (Xcode debug builds) |

Android needs all four `PLAY_*`/`GOOGLE_*` values and iOS both `APP_ATTEST_TEAM_ID` and
`APP_ATTEST_BUNDLE_ID`; a platform missing any is off. The boot log says which:
`[yard] App attestation: monitor; Android Play Integrity on; iOS App Attest off (set …)`.

**Android, once (Google Play Console and Google Cloud):**

1. Play Console › the Yard app › **Test and release › App integrity** › Play Integrity API › **Link a
   Cloud project** (create one if needed). In Google Cloud, **APIs & Services › Enable APIs** ›
   enable **Google Play Integrity API** for that project. Note the **project number** (Cloud
   console home › Project info) for `PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER`.
2. Same page in Play Console › **App signing**: copy the **App signing key certificate** SHA-256 into
   `PLAY_INTEGRITY_CERT_SHA256`.
3. Google Cloud › **IAM & Admin › Service accounts** › Create (e.g. `yard-play-integrity`), no roles
   needed. Open it › **Keys › Add key › JSON**. The browser downloads the key file.
4. Copy the file to the server without pasting it anywhere (e.g. `scp file.json you@server:` then
   `sudo install -o root -g yard -m 640 file.json /etc/yard/play-integrity.json`), delete the
   download, and set `GOOGLE_APPLICATION_CREDENTIALS_PLAY=/etc/yard/play-integrity.json`. Never commit
   the file or paste its contents in chat or an issue.
5. Free quota: 10,000 Play Integrity requests a day; Yard asks only on the four protected calls.

**iOS, once (Apple Developer):**

1. Certificates, Identifiers & Profiles › Identifiers › `space.yardstore.app` › enable **App
   Attest** (under Capabilities), save, and regenerate the provisioning profiles. The app already
   carries the entitlement (development for Debug, production for Release).
2. Set `APP_ATTEST_TEAM_ID` (Membership details) and `APP_ATTEST_BUNDLE_ID`. Leave `APP_ATTEST_ENV`
   unset (production) on the live server.

Then check the configuration (above) and `sudo systemctl restart yard`.

**From monitor to enforce.** Run `monitor` first (the default) with both apps released. Admin ›
Health › Auth failures shows "App attestation: monitor" and pass / fail / missing for the last 24
hours. Each failure is logged with its reason (`[yard] app attest: signup android attestation failed
(device); allowed (monitor)`, at most one line a minute per reason). When real app users show up as
**pass** and failures look like bots (sideloaded builds, emulators, replays), set
`YARD_APP_ATTEST=enforce` and restart. In enforce, an app request whose attestation fails gets the
same 400 as a failed human check; a request **without** a header is refused only once **both**
platforms are configured (while one is off, a bot could claim to be that app). Old app versions
that send no header, and phones without Google Play services, are refused at those four calls
once both are configured: they can still sign up on the website. If Google can't be reached the
request goes ahead (counted as unavailable). To back out: `YARD_APP_ATTEST=monitor` (or `off`) and
restart.

## iOS pushes: APNs (notifications and Live Activity; optional)

One APNs key sends two kinds of push straight to Apple (no Firebase on iOS):

- **Notifications**: every push the Android app gets through FCM (a shopper's in-app notifications,
  and the Studio pushes for brand members) also goes to the person's iPhones as an APNs alert push
  (docs/APP.md › Push notifications). Without the settings, iOS phones get no pushes (Android is
  unaffected) and the in-app notification list still fills.
- **Live Activity**: the iOS app tracks a shipped order on the Lock Screen and in the Dynamic Island.
  The server pushes each delivery change (shipped, in transit, arriving soon, out for delivery,
  delivered, cancelled or returned), so the activity updates even when the app is closed. Without
  the settings the activity updates only when the app refreshes the order.

Notifications need **no extra setting**: the key set up for the Live Activity below sends them too,
over the same connection and provider token. Apple charges nothing for APNs; each push is one HTTP/2
request from the server: one per iPhone per notification (as on Android), and for Live Activities
only when an order with a running activity changes, plus at most one an hour per running activity.

| Variable | |
|---|---|
| `APNS_KEY_PATH` | **path** of the `.p8` key file on the server, e.g. `/etc/yard/apns.p8` (never the key itself) |
| `APNS_KEY_ID` | the key's 10-character Key ID |
| `APNS_TEAM_ID` | Apple Developer Team ID (10 characters) |
| `APNS_BUNDLE_ID` | the iOS bundle id, `space.yardstore.app`: the topic of notifications; Live Activity pushes use `space.yardstore.app.push-type.liveactivity` |
| `APNS_ENV` | `production` (App Store and TestFlight builds; default) or `development` (Xcode debug builds; `api.sandbox.push.apple.com`). Applies to **both** kinds of push |

`APNS_ENV` must match the builds the server talks to: an Xcode debug build's tokens only work with
`development`, App Store and TestFlight tokens only with `production`. A token from the other kind of
build is refused by Apple (`BadDeviceToken`) and deleted; the app registers it again on its next
launch. So test notifications from an Xcode debug build against a server with `APNS_ENV=development`,
and keep the live server on `production`. Likewise a wrong `APNS_BUNDLE_ID` makes Apple answer
`DeviceTokenNotForTopic` and those tokens are deleted until the app registers them again.

Missing or unreadable settings: off, said once each in the boot log
(`[yard] push: iOS notifications are off (APNS_KEY_PATH not set)` and
`[yard] push: iOS Live Activity pushes are off (APNS_KEY_PATH not set); …`, or
`[yard] push: iOS notifications on (APNs production, topic space.yardstore.app, key …)` and
`[yard] push: iOS Live Activity pushes on (APNs production, topic …, key …)`).

**Once (Apple Developer, then the server):**

1. Certificates, Identifiers & Profiles › Identifiers › `space.yardstore.app` › enable **Push
   Notifications** (the app carries the `aps-environment` entitlement: development for Debug,
   production for Release), save, and regenerate the provisioning profiles.
2. **Keys** › **+** › name it (e.g. "Yard APNs") › tick **Apple Push Notifications service (APNs)** ›
   Continue › Register. Note the **Key ID**. **Download** the `.p8` file: Apple lets you download it
   **once**. Keep it out of the repository, chat, issues and email.
3. Copy it to the server and make it readable by the `yard` user only, e.g.
   `scp AuthKey_XXXXXXXXXX.p8 you@server:` then
   `sudo install -o root -g yard -m 640 AuthKey_XXXXXXXXXX.p8 /etc/yard/apns.p8` (or `-o yard -m 600`),
   and delete the other copies.
4. In `/etc/yard.env` (`sudo nano /etc/yard.env`; never in chat): `APNS_KEY_PATH=/etc/yard/apns.p8`,
   `APNS_KEY_ID=…`, `APNS_TEAM_ID=…` (Membership details), `APNS_BUNDLE_ID=space.yardstore.app`. Leave
   `APNS_ENV` unset (production) on the live server; a server that only serves Xcode debug builds
   uses `development`.
5. Check the configuration (above), `sudo systemctl restart yard`, and look for the two boot lines.

Admin › Health › Auth failures shows "iOS Live Activity pushes": sent / failed in the last 24 hours
and how many ended tokens APNs reported gone (those rows are deleted). Notification pushes are not
counted there: a refused one is logged (`[yard] push: APNs answered <status> <reason> for device …`),
and a device token APNs reports gone (410, `Unregistered`, `BadDeviceToken`, `DeviceTokenNotForTopic`)
is deleted, as FCM's are. One key serves every app of the team and doesn't expire; if it leaks,
revoke it in Keys and repeat steps 2–5.

## App links: Admin sign-in in the apps

The apps' Admin sign-in comes back from the website through a verified https link,
`https://yardstore.space/app/admin/complete` (docs/APP.md "Admin sign-in"). Only an app the site
names can receive it, through two public files the server builds from `/etc/yard.env`:

| Variable | Served at | Value |
|---|---|---|
| `YARD_IOS_APP_IDS` | `/.well-known/apple-app-site-association` | `TEAMID.space.yardstore.app` (comma-separated if several) |
| `YARD_ANDROID_CERT_SHA256` | `/.well-known/assetlinks.json` | SHA-256 fingerprints `AA:BB:…` of the app's signing keys, comma-separated |

```sh
YARD_IOS_APP_IDS=<TEAM_ID>.space.yardstore.app
YARD_ANDROID_CERT_SHA256=<PLAY_APP_SIGNING_SHA256>,<DEBUG_OR_UPLOAD_SHA256>
```

You may not need either: the server also uses what it already has for other features, merged after
these two, without repeats.

- **iOS**: `space.yardstore.app` under `APNS_TEAM_ID` (iOS pushes), `APP_ATTEST_TEAM_ID` (App Attest) and
  `APPLE_TEAM_ID` (Sign in with Apple). An empty `APNS_BUNDLE_ID` or `APP_ATTEST_BUNDLE_ID` counts as
  `space.yardstore.app`; any other value is some other app, so the Team ID next to it is skipped.
- **Android**: `PLAY_INTEGRITY_CERT_SHA256`, the app signing certificate Play Integrity checks, unless
  `PLAY_INTEGRITY_PACKAGE_NAME` is some other app. Certificates for test builds still go in
  `YARD_ANDROID_CERT_SHA256`.

The boot log says what each file names (`sudo journalctl -u yard | grep "App links" | tail -1`):
`[yard] App links (admin sign-in in the apps): iOS names ABCDE12345.space.yardstore.app; Android names
no app, so sign-in there stays in the browser (set YARD_ANDROID_CERT_SHA256).`

- **Team ID**: developer.apple.com › Account › Membership details › Team ID (10 characters; also at the
  top right of Certificates, Identifiers & Profiles).
- **Play App Signing fingerprint**: Play Console › the Yard app › Test and release › Setup › **App
  signing** › "App signing key certificate" › SHA-256 certificate fingerprint. Add the "Upload key
  certificate" one too if you install builds signed with the upload key, and the debug key's for test
  APKs (`keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android`).
- These are public identifiers, not secrets. With none set, each file is a valid empty document. The older
  `ANDROID_CERT_SHA256` is still read and merged with `YARD_ANDROID_CERT_SHA256`.

Then `sudo systemctl restart yard` and check both answer 200 JSON with your values:

```sh
curl -si https://yardstore.space/.well-known/apple-app-site-association | head -20
curl -si https://yardstore.space/.well-known/assetlinks.json | head -20
```

- **Android** verifies when the app is installed or updated: install (or reinstall) after the server
  serves the fingerprint. Check on a phone with `adb shell pm get-app-links space.yardstore.app`.
- **iOS**: Apple's CDN fetches the file (cached up to about a day; check
  `https://app-site-association.cdn-apple.com/a/v1/yardstore.space`), and the phone reads it at install.
  The App ID needs the **Associated Domains** capability: the release workflow's automatic signing
  (`-allowProvisioningUpdates`) enables it from the app's entitlements; if signing reports it missing,
  tick it under Identifiers › `space.yardstore.app` and run the release again.

### Admin sign-in in the apps says cancelled / couldn't open

iOS closes the sign-in page at once when the site doesn't name the app. Check, in this order:

1. `curl -s https://yardstore.space/.well-known/apple-app-site-association`. `"apps":[]` means the
   server names no app: set `YARD_IOS_APP_IDS=<TEAM_ID>.space.yardstore.app` in `/etc/yard.env` (or
   `APNS_TEAM_ID`, which iOS pushes need anyway), `sudo systemctl restart yard` and run it again. The id
   must start with the Team ID that signs the app. On Android the file is `assetlinks.json` (`[]` = no
   app) and the setting `YARD_ANDROID_CERT_SHA256`; there the sign-in stays in the browser.
2. `curl -s https://app-site-association.cdn-apple.com/a/v1/yardstore.space`: phones read Apple's copy,
   which can stay the old file for up to a day after the site changed.
3. The phone reads it again when the app is installed or updated: once Apple's copy is right, delete the
   app and install it again (or install an update).
4. The installed build must carry the **Associated Domains** entitlement (`applinks:yardstore.space` and
   `webcredentials:yardstore.space`). A build made before the entitlement was added, or signed without the
   capability, never links: install a newer build.

## Who can open which page (production)

With the demo switch off, `src/proxy.ts` decides before a page renders (`src/lib/access-gate.ts`
has the rules; `src/lib/access-gate.test.ts` is the matrix):

| Visitor | `/admin/**` | `/studio/**` | `/you`, `/inbox`, `/notifications`, `/wishlist`, `/following`, `/checkout` |
|---|---|---|---|
| Signed out | 307 `/admin/sign-in?next=…` | 307 `/studio/sign-in?next=…` | 307 `/sign-in?next=…` |
| Shopper with no brand | 307 `/` | 307 `/sell` | served |
| Brand member | 307 `/` | served (signed out of Studio: its sign-in) | served |
| Admin | served; a section outside the role shows "You don't have access to this" | Studio sign-in | `/sign-in` |

`/admin/sign-in`, `/studio/sign-in`, `/studio/onboarding`, `/bag` and `/sell` are open to everyone;
`/dev/**` answers 404 in every production build. The proxy only looks for the session cookie; the
Control Center (and a shopper's way into Studio) is confirmed on the server through
`GET /api/pages/access`, and every API checks the session and permission again (401/403). That check
never renews a session or sets a cookie (an expired session is still ended, as on any read); a
timeout, network error or 5xx (a restart) is asked once more after half a second, and only then does
the page fail closed to the sign-in. The demo and development are unchanged.

New brands stay `pending_review` and are invisible everywhere public (storefront 404, `/brands`,
`/shop`, search, sitemap, feeds, `llms.txt`, charts, the homepage) until an admin approves them. After
deploying this, run `npm run search:reindex` once so brands already waiting leave the search index.

## Options

| Command | |
|---|---|
| `sudo yard-update` | deploy (CI build when set up, else local build) |
| `sudo yard-update --local` | build on the server this once |
| `sudo yard-update --rollback` | switch back to the previous release |
| `sudo yard-update --status` / `--follow` | watch a running deploy |

Settings for testing the script itself (environment variables, not `/etc/yard.env`):
`YARD_HOME`, `YARD_ENV_FILE`, `YARD_USER`, `YARD_SERVICE`, `YARD_RESTART_CMD` (default
`systemctl restart $YARD_SERVICE`), `YARD_HEALTH`, `YARD_BACKUP_DIR`, `YARD_LOCK`, `YARD_STATUS`,
`YARD_LOG`, `YARD_GITHUB_API` (default `https://api.github.com`), `YARD_GITHUB_REPO` (default: from
the origin URL), `YARD_CI_TIMEOUT` (seconds, default 1200), `YARD_CI_POLL` (default 15),
`YARD_DOWNLOADS` (default `/home/yard/.yard-downloads`).
