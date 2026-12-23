# Yard

A global, discovery-driven marketplace for independent brands and trusted stores. It has three experiences:

| Area | Route | Feel |
|---|---|---|
| Customer marketplace | `/` and everything under `src/app/(market)` | Dark, editorial, photographic |
| Brand Studio (merchants) | `/studio` (`src/app/studio`) | Graphite, structured, analytical |
| Admin Control Center (internal) | `/admin` (`src/app/admin`) | Dense, operational |

> **Status: v2 adds an embedded server** for social connections, the Inbox, Charts, Around
> and delivery estimates (see "The v2 embedded server" below). The pages that existed before
> v2 still run on the browser data layer described next.
>
> - **Navigation:** the desktop header links Discover, Brands, Charts, Around, Drops and
>   Following, then Search, Inbox, notifications, Wishlist, Cart and your profile. Phones get a
>   home bar: Home, Explore (search, opening on Charts, Around, Drops, Brands, Shop and
>   Categories), the raised Around pin, Cart and Me. Shop and Categories live in Explore, the
>   footer and Discover. The shopping bag is called the cart everywhere (the route is still `/bag`).
> - **Studio** has Inbox, Social (Social connections and Content Studio), Locations and
>   Shipping & fulfilment in its sidebar, with live badges, and an Overview card that ticks off
>   the new features from server state. **Admin** has Delivery, Messages, Content and Charts
>   queues with live counts; Moderation is now called Listings.
> - **Still labelled, not connected:** no payment provider (receipts say "Not charged" and
>   "Order received — awaiting payment confirmation. Nothing was charged."); Instagram and TikTok
>   need app keys (a development sandbox stands in); Charts and Around carry sample activity and
>   sample places; delivery dates are estimates.
>
> **Frontend phase.** Every screen runs on a typed local data layer
> (`src/lib/data/*`) and browser stores (`src/lib/stores/*`), so flows really work — cart,
> checkout, follows, Studio product editing, Admin decisions — but nothing persists beyond
> your browser, and no payment provider is connected: orders placed at checkout stay
> "pending payment" and nothing is charged. The backend phase swaps these for PostgreSQL
> (Drizzle), Better Auth, server actions and a payment-provider abstraction without
> changing the page code.

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:3000 — Brand Studio is at `/studio`, the Control Center at `/admin`.
Sign in from any "Follow", "Save" or "Checkout" prompt; in this build sign-in is local.

## Stack

Next.js 16 (App Router, Cache Components, Partial Prefetching) · React 19 · TypeScript ·
Tailwind CSS v4 · shadcn/ui (Radix) · Motion for React · Recharts · Zustand · Sonner.
Next.js 16 differs from older versions — see `AGENTS.md` and `node_modules/next/dist/docs/`.

## Design system

All shared values live in `src/app/globals.css`:

- **Palette** — Black `#080808` (~75%: backgrounds, navigation, product surfaces), Purple
  `#6D19D9` (~15%: active navigation, selected elements, interactive states, brand
  highlights), Yellow `#F5FF00` (~5%: primary CTAs, sale labels, drop announcements,
  high-priority indicators), White `#F5F5F5` / Grey `#858585` (~5%: type, secondary
  information, borders, dividers). Surfaces and hairlines are derived from the black and the
  grey; `violet` (`#9452FF`) is the same purple lifted for small text on black, and `danger`
  is reserved for errors. Bold and high-contrast — no pastels, soft gradients or glow.
- **Type** — Archivo (variable width) condensed for marketplace headlines (`.font-display`),
  expanded for the wordmark (`.font-wide`); Space Grotesk for everything else.
- **Liquid Glass** — one surface in four strengths, `.glass-bar` (floating navigation),
  `.glass-panel` (popovers, the search overlay), `.glass-menu` (dropdowns, selects) and
  `.glass-sheet` (dialogs, drawers, sheets), picked with `glass()` / `<GlassSurface>` from
  `src/components/ui/glass.tsx`; the older `.glass` (chips over photos), `.glass-strong` and
  `.glass-sheen` share the same rim. Opaque where `backdrop-filter` is unsupported or the viewer
  asks for less transparency. Used only on floating elements and overlays.
- **Shape** — 4–10px radii; 16px+ only for floating overlays; full rounding only for chips
  and circular icon buttons.
- **Motion** — Motion for React with `reducedMotion="user"`. One orchestrated moment (the
  Discover hero); everything else responds to what the user does. Timing lives in
  `src/lib/motion.ts` (`duration`, `ease`, `spring`, `transition`) with CSS mirrors (`--dur-*`,
  `--ease-*`); `press` is the press-feedback utility for controls that aren't `<Button>`,
  `FadeImage` fades photographs in once loaded, and `useContentReveal` / `<Loaded>` fade content
  in over the skeleton it replaces. Shopping: `media-lift` / `data-lift` lift card photographs on
  hover and compress them on touch, `<RollNumber>` rolls quantities, counts and totals,
  `flyToCart()` sends the added piece's photograph into the Cart once the server accepted the
  add, `step-pop` / `step-fill` fill order progress in sequence, and `scroll-reveal` raises
  Discover sections on a scroll timeline (CSS only).
- **Phones** — the page is edge to edge (`viewport-fit=cover`), so `env(safe-area-inset-*)`
  is live: the body steps in from the landscape notch, fixed chrome takes its own insets
  (`gutter-safe` for the header). Floating bars that ride the home bar (PDP add to cart,
  "Filter and sort", the cart's checkout bar) use `tabbar-float`: placed low and lifted by
  `translate`, so they follow the home bar on the compositor. Bottom sheets (`SheetContent
  side="bottom"`, `PhoneSheet`) close when dragged down by their handle; the cart drawer when its
  header is swiped right. Rails fade at an edge with more beyond it.

## Code map

```
src/app/(market)/      customer marketplace routes (shared shell in layout.tsx)
src/app/studio/        Brand Studio: (workspace) pages in the shell, onboarding full-screen
src/app/admin/         Admin Control Center
src/components/ui/     shadcn/ui primitives, restyled to the theme
src/components/market/ marketplace pieces: ProductCard, BrandCard, DropCard, Countdown,
                       Price, BagDrawer, SearchOverlay, AuthPrompt, SponsoredTag …
src/components/dashboard/  shared Studio/Admin pieces: AppShell, PageHeader, MetricTile,
                       TimeSeriesChart, StatusBadge, PeriodSelect, EmptyState
src/components/storefront/ StorefrontRenderer — public brand pages and the Studio preview
src/config/            site name (Yard), navigation, markets (currencies, countries, shipping)
src/lib/data/          typed sample data + query functions (the backend seam)
src/server/            the v2 server: env, db (PGlite, schema, seeds), auth, http (route
                       wrapper, CSRF), security, realtime bus, audit, notify, feature modules
src/app/api/           v2 Route Handlers (thin adapters over src/server)
src/lib/api/           typed fetch helpers, useApi and the zod contracts shared by both sides
src/lib/stores/        browser state: cart, saved, session, orders, studio, admin
                       (saved under "nocturne-*" keys, the old working name, kept on
                       purpose so browsers keep what they have saved)
public/media/          placeholder photography (Unsplash licence), with manifests
```

## Commerce rules already modelled in the frontend

- Money is integer minor units plus a currency code; brands price in their own currency and
  shoppers see an indicative conversion (`src/lib/money.ts`, `src/config/markets.ts`).
- The bag is grouped by brand; one checkout creates one checkout group and one merchant
  order per brand, each with its own shipping (`src/lib/cart.ts`, `src/lib/stores/orders.ts`).
- Checkout submits carry an idempotency key; a repeated submit returns the existing order.
- Sponsored placements sit in designated slots and are always labelled (`src/lib/data/ads.ts`).
- Admin decisions append audit entries; ledger adjustments are requests with a second
  approver (`src/lib/stores/admin.ts`).

## The v2 embedded server

v2 runs a real server layer inside the one Next.js process: an embedded Postgres (PGlite,
nothing to install), Drizzle schema and migrations, Route Handlers under `src/app/api`, server
sessions for demo accounts, and realtime over Server-Sent Events. `npm run dev` keeps working
with no setup: the first start creates the database, migrates it and seeds it (about 5 s).

**Where the data lives.** Outside the repository, in `~/.yard/<repo folder>-<hash>/` (mode
`0700`), or wherever `YARD_DATA_DIR` points:

```
<dataDir>/development/pg/            the development database
<dataDir>/development/uploads/       uploaded files (never under public/)
<dataDir>/development/secrets.json   generated development secrets (mode 0600)
<dataDir>/development.lock           the pid of the server using it
<dataDir>/production/…               the same for `next start`, kept apart
```

It sits outside the repo so a zip of the project never carries the database, private uploads
or keys. If you point `YARD_DATA_DIR` inside the repository (`/.data/` is git-ignored),
exclude it from any archive you share. One server process per data directory: a second one
refuses to start ("Another Yard server (pid N) …").

**Scripts.**

| Command | What it does |
|---|---|
| `npm run db:check` | Data-dir and secrets modes, anything under the data dir other users can reach, the lock's pid, migrations and every seed module's version (from the running dev server), then each cluster's checks in `scripts/checks/`. `node scripts/db-check.mjs lock` prints just the data dir and lock; `node scripts/db-check.mjs fix-modes` removes group and other access under the data dir |
| `npm run db:reset` | Deletes the development database and uploads (refuses while a dev server holds the lock); the next `npm run dev` reseeds |
| `npm run db:generate` | `drizzle-kit generate` after a schema change in `src/server/db/schema/*.ts`. Migrations run in-process at boot; never run `drizzle-kit push`, `migrate` or `studio` against the data directory. A schema change needs a dev restart |
| `npm test` | Unit tests beside the pure modules (`*.test.ts`, run with tsx) |
| `npm run admin:create -- --email … --name "…"` | One-time bootstrap of the **first real owner admin** on a deployment (see below). Refuses once a real owner exists |
| `npm run start:demo` | A **local demo** of the production build on port 3001 with demo sign-in on (generated production secrets in `<dataDir>/production/demo-secrets.json`). It listens on 127.0.0.1 only; `YARD_DEMO_HOST=0.0.0.0` exposes it to your network, which lets anyone there sign in without a password. Not a deployment |

**Accounts and demo data.** Shopper email/password accounts, email verification, password reset,
magic links, configured Google/Apple sign-in, brand invitations and admin MFA use server sessions.
Demo accounts remain available in development. Production demo sign-in and sample seeding are
off by default; enable both `YARD_DEMO_AUTH=1` and `YARD_SEED_DEMO=1` only for an isolated demo
deployment (add `YARD_DEMO_ADMIN=1` only when demo admin access is also intended). Demo sign-in
logs a warning, and disabling its flag ends the sessions it allowed. Production should use a
fresh data directory; the seed guard does not delete sample records from an existing database.

**What a production database contains.** Seeding has two parts. *Reference data* is seeded in
every environment, production included: the category taxonomy (Studio product create and brand
onboarding check against it) and the public-holiday calendar that delivery estimates read.
*Demo fixtures* (sample people, brands, the sample catalogue, drops, orders, places, shipping
profiles, delivery, social posts, inbox, safety reports and charts) are seeded only in
development/test or with `YARD_SEED_DEMO=1`. So a production database starts with categories and
holidays but **no brands, no products and no admins**.

> **Not launch-ready: the public shop is still the built-in sample catalogue.** The storefront
> pages (home, shop, categories, brands, product pages, quick-add) render the static sample
> products in `src/lib/data`, while the cart and checkout price against the **server** catalogue
> (`/api/cart/lines`). With demo seeding off, the server catalogue is empty, so every sample
> product is shown but **every add-to-cart fails** ("That piece isn't available"). The server
> logs a loud warning at every boot while the catalogue is empty. Before a real launch the
> storefront must be moved to the server catalogue (`/api/catalog/*`) and brands must list their
> own products. Until then, run production only as an isolated demo (`YARD_DEMO_AUTH=1` and
> `YARD_SEED_DEMO=1`), or don't open it to shoppers.

**The first admin.** Seeded admins are demo accounts and never get a password, and only an owner
admin can add admins (Admin → Team), so the first real owner is created once from the command
line, on the server machine:

```
# stop the server first: PGlite allows one process per data directory
npm run admin:create -- --email you@example.com --name "Your Name"
```

Run it with the same environment as the server (`YARD_DATA_DIR`, `YARD_PUBLIC_URL`, the secrets
and any `EMAIL_*` settings; like `next start` it reads `.env.production.local`, `.env.local`,
`.env.production` and `.env`, and `NODE_ENV` defaults to `production`). It opens the database
through the server's own TypeScript modules from the source tree, loaded with `tsx` (a regular
dependency, so it works on a production install with `npm ci --omit=dev`; run it from the
deployment's checkout, where `src/` is), creates an `owner` admin, queues a
72-hour "set your password" email and prints the link itself when no email provider is
configured (or with `--print-link`): hand it over privately. The owner sets a password, signs
in at `/admin` and enrols two-step verification. The script refuses while a server holds the
lock, refuses any role other than `owner`, and refuses once any real (non-demo) owner exists;
every later admin is added by an owner from the Control Center.

**Shared networks.** `npm run dev` listens on every interface, and its demo sign-in has no
passwords. On a network you don't control, run `npx next dev -H 127.0.0.1` instead. Even on
loopback, development only trusts requests addressed to `localhost`, `127.0.0.1`, `[::1]` or
`YARD_PUBLIC_URL`'s host, so a page that re-points its own domain at your machine (DNS
rebinding) can't pass the CSRF check.

**Deployment notes.**
- Deploying to the server (`sudo yard-update`, builds on GitHub Actions, one-time setup): [docs/DEPLOY.md](docs/DEPLOY.md).
- This layer targets one long-running Node process: not serverless, not horizontally scaled.
- Run Yard behind exactly one reverse proxy that sets `X-Forwarded-For`, and set
  `YARD_TRUSTED_PROXY_HOPS=1`. Without it, Yard can't see client IPs, and IP-based abuse
  controls stay off (per-account and global limits still apply).
- `YARD_PUBLIC_URL` must be the public `https://` origin: it is the CSRF origin and the OAuth
  redirect base, and https makes the session cookies `Secure` and `__Host-` prefixed.
- Rotating `YARD_SESSION_SECRET` ends every session, OAuth state, quote token and anonymous
  visitor id, and starts a new series of IP hashes (they already rotate monthly, so at most the
  current month's link between fraud evidence is lost). `YARD_ENCRYPTION_KEY` seals social
  tokens only; rotate it with `YARD_ENCRYPTION_KEY_PREVIOUS` set to the old key.

## Brand emails

Reminders to brands (a product left in drafts for 12 hours, a founding storefront never published),
decision emails (application sent back, listing paused or back) and the admin's one-tap emails
(Admin › Brands › a brand › Email the brand) all go through the email outbox. Every email, its
trigger, schedule and copy: [docs/BRAND-EMAILS.md](docs/BRAND-EMAILS.md).

## Deleting a brand

Admin › Brands › a brand › Danger zone › **Delete brand**. The brands list and the Founding list
offer it in each row's menu too. Only owner admins can use it (permission `brands.delete`), and it
needs a re-auth in the last 5 minutes, like adding an admin. The confirmation is a modal. It shows
which of the two outcomes will happen and why, with the counts. The admin types the brand's handle
and a reason. Code: `src/server/catalog/brand-removal.ts` (checks, audit, after-commit effects) and
`brand-removal-db.ts` (the SQL). Routes: `GET /api/admin/brands/{id}/removal` (preview) and
`DELETE /api/admin/brands/{id}` `{ mode, confirmHandle, reason }`.

- **Erased** when nothing financial or legal points at the brand: no orders, refunds, returns,
  disputes, delivery complaints, payouts, transfers, ledger entries or payout account. Test brands,
  drafts, pending or rejected applications and unclaimed founding brands are usually erased. One
  transaction removes the brand and everything that belongs only to it: products, variants, stock,
  collections, storefront, application, invites and claim links, memberships, imports, website
  watch and pieces, Yard's suggestions, posts, places, drops, shipping, conversations, newsletters
  to its followers, follows, wishlist and cart lines, its notifications and anyone's that link to
  its pages, search rows, chart rows and its media rows. Uploaded files are unlinked after commit.
  User accounts stay; members only lose the membership, and their brand sessions end. Moderation
  reports stay as Yard's own records, with the brand link cleared. The handle becomes free.
- **Closed** when it has any of those records, so the money trail survives. `brands.closed_at` is
  set (migration 0030) and `review_status` becomes `suspended`, so every public read, search,
  chart and sign-in already refuses the brand. The state is final: no decision reinstates it. Its
  products are archived (kept, because order lines point at them). Drops are cancelled and
  collections go back to draft. Members are removed and signed out. Pending invites and claim
  links are revoked, social accounts are disconnected, website watch is paused and pending
  suggestions are withdrawn. Follows, wishlist saves and cart lines are cleared. Orders, refunds,
  payouts, the ledger, the payout account and the brand's conversations stay, so shoppers and
  Yard can still read the orders. The handle stays reserved, because order emails and receipts
  link to `/brands/<handle>`.

Both outcomes write one audit row (`brand.deleted` or `brand.closed`) with the admin, the
brand's id, handle and name, the reason and the counts. After commit they clear the catalogue
memos (the home grid, storefronts, product pages), the sitemap, feeds and llms.txt memos, Charts
and Around. They also re-index search and queue the removed URLs for IndexNow (when
`INDEXNOW_KEY` is set), so the brand drops out of search, the sitemap, `/feeds/*`, the home grid
and Charts. Its pages answer 404. If the brand takes an order between the preview and the
confirmation, the request is refused with a 409, so a brand is never closed without the admin
seeing that first. Live check: `node scripts/checks/v3-brand-removal.mjs`. Set
`YARD_KIT_CLOSE_BRAND=<id>` to also run the close path. That run is final for that brand.

In the demo, sample brands also come from static data. A closed sample brand's own pages answer
404, but the static sample directory and home cards still list it. That isn't the case in
production, which lists only the server's brands.

## Listing help in Studio

Brands should go from nothing to a live product in about 3 minutes, and never mistake a draft
for a listing (drafts are invisible; a founding brand also stays hidden until its storefront is
published).

- **Quick add** (`/studio/products/quick`, `src/components/studio/catalog/quick-add.tsx`): one
  question per screen: photos (camera on phones), name + kind of piece + a line of description,
  price, sizes and stock (colour optional), then a shopper-view preview with **Publish** or
  **Save as draft**, and a success screen (View it on Yard, Share link, Add another). Every "Add
  product" in Studio opens it, with "Use the full editor" beside it. It uses the full editor's form
  model, validation and request body (`product-save.ts`), so both make the same product. Progress
  is kept on the device (`localStorage` `yard-quick-add:<brandId>`, wrapped) and resumed; nothing
  reaches the server until Publish or Save as draft.
- **Set up your shop** (`/studio/storefront/quick`, `storefront-editor/shop-setup.tsx`): Add your
  logo (upload or camera, square and round crop preview), Add a banner (the real storefront hero
  at computer and phone widths), Tell people who you are (the storefront line; the city is shown
  and changed through Yard Support, since brands have no API for it), Looks fire? (preview) and
  **Publish my shop** (a founding brand launches), then "Your shop is live 🎉". Uploads use the
  editor's own `useUpload` (`POST /api/uploads`, `storefront_cover`); the banner and line autosave
  to the storefront draft; publishing is the editor's publish. The logo is the brand's own:
  `PUT /api/studio/storefront/logo { logoMediaId | null }` (content.publish; one of the brand's
  uploads, the same check as the founding-brand logo; applies at once, audited
  `brand.logo_set` / `brand.logo_removed`). The full editor's Content tab now uploads it too
  ("Logo and banner"), with a "Do it step by step" tip, and an unpublished storefront shows a
  callout to the flow.
- **Shop colours**: a storefront config can carry `colours: { page, main }` beside its `accent`; none
  = the classic black shop. Everything else a coloured shop needs (text, cards, lines, the text on
  buttons) is worked out by `src/lib/storefront/colours.ts` so it stays readable whatever is picked,
  and is never stored. The apps change them in one tap with `/api/studio/storefront/colours`:
  [docs/APP.md](docs/APP.md) › Shop colours.
- **Overview checklist** (the Overview's setup card, merged): "List your first product in 3
  minutes": Add photos, Name & price, Sizes & stock, Publish, Logo & banner, Publish your shop
  (a founding brand's counts once launched) and Add a payout account (owner, admin, finance). Live from
  `GET /api/studio/setup` → `listing` (`src/server/setup/index.ts`); the rules are pure and
  tested (`src/lib/listing-guide.ts`). A draft left behind ticks what it has and deep-links into
  that product (`#photos-panel`, `#pf-name`, `#variants-panel`, `#publishing-panel`). "Hide this"
  is per brand per browser; the card turns into "Set up the new features" once it's all done.
- **Draft vs Live**: the editor header and the products list say "Draft: only you can see this",
  "Live on Yard" or "Published: storefront not live yet". A draft has Publish beside Save (and a
  sticky Publish bar on phones); saving a draft toasts "Publish now"; the first publish is a small
  celebration with "View it on Yard". The full editor shows one dismissible tip pointing at Quick
  add for new products.
- No server-side UI preferences exist, so "seen/hidden" lives in `localStorage` (every access in
  try/catch; blocked storage just shows the help again).

Admin › Newsletter writes and sends campaigns to shoppers and brands (marketing to people who opted
in, or service notices to everyone) through the same outbox, a bounded batch a minute:
[docs/NEWSLETTER.md](docs/NEWSLETTER.md).

## Environment variables

`.env.example` is safe to copy to `.env.local` as it is: demo sign-in and demo seeding stay off
in production and development secrets are generated for you. In production `YARD_DEMO_AUTH=1`
and `YARD_SEED_DEMO=1` go together: either one without the other stops the server at boot. Never expose secrets to the browser: only
variables prefixed `NEXT_PUBLIC_` reach client code, and none of the secrets use that prefix.
The old backend-phase placeholders at the end of the file aren't read by the embedded server.

Yard's own social profiles show as icons in the footer, Your World (/you) and Support, and feed
the home page's JSON-LD `sameAs` and `/llms.txt`. Each is optional: a full `https://` URL on that
network's domain, or the icon is hidden (a malformed value is a boot warning, never fatal). They
are read at request time (through `/api/session` for the icons), so a restart picks them up
without a rebuild; `node scripts/check-env.mjs` lists the ones in use.

| Variable | Network |
|---|---|
| `YARD_SOCIAL_INSTAGRAM` | Instagram (instagram.com) |
| `YARD_SOCIAL_TIKTOK` | TikTok (tiktok.com) |
| `YARD_SOCIAL_X` | X (x.com or twitter.com) |
| `YARD_SOCIAL_YOUTUBE` | YouTube (youtube.com or youtu.be) |
| `YARD_SOCIAL_THREADS` | Threads (threads.net or threads.com), optional |
| `YARD_SOCIAL_FACEBOOK` | Facebook (facebook.com), optional |
| `YARD_SOCIAL_SNAPCHAT` | Snapchat (snapchat.com), optional |
| `YARD_SOCIAL_WHATSAPP` | WhatsApp channel (whatsapp.com or wa.me), optional |
| `YARD_SOCIAL_LINKEDIN` | LinkedIn (linkedin.com), optional |

## Sample data and photography

Brands, people and products are fictional. Photos are from Unsplash, used as placeholders
under the Unsplash licence; `public/media/*/manifest.json` records each photo's ID.
Analytics figures on Studio and Admin screens are generated sample data and are labelled
as such.
