# Brands (features/brands)

Mirrors `ios/Yard/Features/Brands` (see `ios/Docs/brands.md`).

## Screens

- **BrandsDirectoryView()** (`Route.BrandsDirectory`): title bar + pill search field (debounced
  250 ms; name, handle or city), sort chips (A–Z / New on Yard), Founding chip, category chips (only
  categories present among listed brands, website order). `LazyVerticalGrid` at
  `LocalYardWindow.gridColumns` (2 / 3 / 4; skeleton too) of
  `BrandDirectoryCard` (cover + logo + "Opening soon", name + verified, "City, Country · Category",
  Founding badge, Follow/Following pill). Infinite scroll, pull to refresh, skeleton, "No brands
  match" + Clear search, error + Retry, "Load more brands" after a failed page, and the
  "Brands are joining Yard" state (→ Drops). Search text, category, Founding and sort live in the
  ViewModel and are mirrored to its `SavedStateHandle`, so they survive rotation and process death.
- **BrandProfileView(handle)** (`Route.Brand`), reference 02: full-bleed hero (storefront cover,
  else first product photo, else purple gradient) under the status bar, parallax on scroll, fading
  into a blurred copy then `bg`. Huge condensed name + verified, @handle, Founding badge, place,
  category; wide white Follow pill (sign-in gate, haptic, server follower count) + round Message
  button; glass back and "…" menu (Share via Android share sheet, Copy link, Report brand → /support).
  Real stats only. "Opening soon on Yard" banner with Notify me. Story card (Read more).
  Announcement row. Products (masonry, paged) / Collections / Drops tabs with loading / empty /
  error states. Not-found state. Whole page is one `LazyVerticalStaggeredGrid` (via `MasonryGrid`).

## A shop's own colours

A brand picks two colours (Studio, on the web or [Me › Shop colours](studio.md)); the server works
out the rest and sends it with the public storefront: `storefront.config.colours { page, main }` and
`storefront.config.palette` (`core/models/ShopColours.kt`). Both are decoded leniently: missing, half
or unknown values are null, and **null is today's page, exactly**. Only `palette` is drawn.

`BrandProfileContent` (and `CollectionScreen`, see [shop.md](shop.md)) wraps the page in
`ShopTheme(palette)` (`designsystem/ShopTheme.kt`), which gives every `Color.yard.*` inside it the
shop's value, so tiles, tabs, tags, empty states and skeletons follow without knowing about shops:
`bg` = page, `surface` = card, `surface2` = elevated, `acid` / `purple` / `violetFill` = main, `onAcid`
= onMain, `violet` / `success` = main as readable text, `ink3` = `ink2`. Outside it nothing changes.

- `LocalShopPalette` is the palette, or null everywhere else. `Modifier.shopMainEdge(shape)` outlines a
  main-coloured fill when the palette says it would vanish into the page (`mainEdge`).
- `YardOwnColours { }` goes back to Yard's own light or dark set (by the page's tone): glass buttons,
  hearts and the brand chip over photos, and menus. `GlassIconButton` does it itself.
- With a palette the photo is shorter (356dp, 240dp wide), melts into the page and the logo sits across
  its edge; the name, stats and story stand on the page. A white or black shade (by the page's tone) at
  its very top keeps the status bar readable, never the page's own colour. No photo at all: a plain
  block of the main colour, no shade; the status bar's icons suit that block, then the page once it is
  scrolled away. Follow, the announcement, the picked tab and Sale are main-coloured.
- Status and navigation bar icons follow the page's tone (`designsystem/SystemBars.kt`): each page
  claims them while it is on screen (`LocalScreenShown`: not on a hidden tab or under Studio), the
  newest open page wins, and the app's own come back with the last one.
- `appIsDark()` is the app's appearance on such a page (web pages open in it).

## Tablet & large screens

- Directory: grid and skeleton at `gridColumns`; search field and chip rows stay full width.
- Profile on Medium+ (`isWide`): hero 300dp instead of 470dp (skeleton too); the photo and blurred
  backdrop stay full-bleed while the identity block (name, actions, stats, opening-soon, story),
  the announcement + tab pill, drop rows and the drops skeleton are capped at `contentMaxWidth`;
  products at `gridColumns` (3–4); collection cards take one grid lane each (3–4 across) instead
  of full-width 16:10 cards.
- `@YardTabletPreviews` on both screens.

## Endpoints

- `GET /api/catalog/brands?q=&category=&founding=1&sort=name|new&limit=24&offset=`
- `GET /api/catalog/storefronts/{handle}` (decoded as `PublicStorefront` + `BrandsStorefrontExtras` for `brand.story`)
- `GET /api/catalog/products?brand={brandId}&sort=new&limit=24&offset=`
- `GET /api/drops?phase=all&brandId={brandId}&limit=50`
- `GET /api/follows/counts`, `POST /api/follows`, `DELETE /api/follows/{id}` (FollowStore)

## Differences from iOS

- Top-left glass button is a back arrow on pushed screens (× only when the screen is a sheet root),
  the Android convention; system/predictive back works as usual.
- No stretch-on-overscroll for the hero (Android overscroll is a glow/stretch of the whole list);
  parallax is kept. `Modifier.blur` only works on API 31+; below it a tiny (48 px) decode keeps the
  backdrop soft.
- The name auto-shrinks by length steps (58/48/40 sp) instead of `minimumScaleFactor`.
- Directory search is an in-page pill field (no `.searchable` navigation drawer on Android).
- The storefront JSON is decoded twice (`PublicStorefront` + story extras) on `Dispatchers.Default`.

## Tests

`app/src/test/java/space/yardstore/app/features/brands/`: `BrandProfileModelTest` (14),
`BrandsDirectoryModelTest` (9, incl. saved-state restore), `BrandsSupportTest` (7) — MockWebServer with website-shaped JSON.
Shop colours: `core/ShopColoursTest` (decoding, the stand-in, text reads in every look), `designsystem/ShopThemeTest`
(nothing changes without colours, bar icons and their way back) and `screenshots/ShopColoursScreenshotTest`
(`build/outputs/roborazzi/shop-colours-*`). Their palettes are the website's own: `src/test/resources/shop-colours.json`.

## Premium pass, round 2
- Follow pill: fill, ring and text colours animate together, "Follow" ↔ "✓ Following" crossfades, a small pop when
  your own tap turns following on (FollowStore is optimistic and rolls back, so it follows real state); the busy
  spinner is gone (the pill is disabled while the request runs). Follower / product / drop counts roll.
  Skeleton → storefront crossfade. All instant under reduced motion.
