# Brands (Features/Brands)

## Screens

- **BrandsDirectoryView()** (`.brandsDirectory`): search (`.searchable`, debounced 250 ms; name,
  handle or city), sort chips (A–Z / New on Yard), Founding chip (shown when listed brands include
  founding brands), category chips (only categories present among listed brands, website order and
  names). Two-column grid of `BrandDirectoryCard` (cover + logo + "Opening soon" tag, name + verified
  seal, "City, Country · Category", Founding badge, Follow/Following pill). Infinite scroll, pull to
  refresh, skeleton grid, "No brands match" + Clear search, error + Retry, and the website's
  "Brands are joining Yard" state when nothing is listed yet (→ Drops).
- **BrandProfileView(handle:)** (`.brand(handle:)`), reference 02: full-bleed hero (storefront cover
  → `coverMediaId`/`coverPath`, else first product photo, else a purple gradient) that stretches on
  pull-down and parallaxes on scroll, fading into a blurred copy of itself and then into `bg`.
  Huge condensed name + verified seal, @handle, Founding badge, place and category. Wide white
  Follow pill (FollowStore, sign-in gate, haptic, shows Following) + round Message button
  (→ `Route.messageBrand(brandId:)`, sign-in gate) + glass × and "…" menu (Share through `YardShareSheet`, counted as a share of the brand, activity.md; Copy link,
  Report brand). Stats: only real ones — followers (`FollowStore.followerCounts`, updated from the
  follow result), products (`ProductsPage.total`), drops (only when the drops list is complete and
  non-empty). Story card (brands.story, else storefront intro; Read more). Storefront announcement
  row (href → app route or Safari). `forSale == false` → "Opening soon on Yard" banner with a
  Notify me action (follows the brand). Segmented Products (masonry, paged) / Collections
  (→ `CollectionView`) / Drops (→ `DropDetailView`), each with loading/empty/error states.
  Not-found state for unlisted handles.

## A shop's own colours

A brand can give its shop its own page and button colours (Studio › Me › Shop colours, or the website).
The storefront's `config` then carries `colours` (the two it picked) and `palette` (every colour, worked
out by the server so text always reads: src/lib/storefront/colours.ts). `StorefrontConfig.shopPalette` is
nil unless both arrive whole; nil is today's page, exactly.

- With a palette the brand page and its collection pages take it: page, text, lines, cards, Follow (the
  filled button), Message, the tabs, the announcement (a solid bar in the button colour) and the product
  tiles inside. The photo fades straight into the page colour (no blurred copy); the logo, ringed in the
  page colour, sits across its end and the name on the page in the shop's own text colour, with the
  verified tick in the button colour. No photo at all: a flat block of the button colour, 356 pt high
  with a straight edge and no shade (the page's quiet shade until the pieces have answered, as one may
  bring a photo). × and … are the page colour at 82 %, so they read over any photo. A filled button or
  badge too close to the page gets a 1 pt outline (`palette.mainEdge`, `.shopButtonEdge(shape)`).
- `DesignSystem/ShopTheme.swift`: `ShopTheme(palette)` works out a `YardPalette`, and
  `.shopColours(theme)` hands it down as `@Environment(\.yard)` (plus `\.shopPalette`) and sets light or
  dark from `tone`. The shared pieces read `\.yard`, which is `Color.yard` everywhere else. The page that
  sets it reads its model's `theme.yard` (its own environment is still its parent's). Pushed screens and
  sheets don't inherit it, so leaving the page is all it takes to be back in Yard's colours.
- `ShopStatusBar.swift`: `.shopStatusBar(palette, top:)` keeps the clock readable. While a page whose tone
  isn't the app's mode is on screen, an empty, untouchable window above the app asks for dark or light
  status bar text (`top`: chosen for that colour instead, the block of a shop with no photo, until it is
  scrolled away); it goes when the page is left, covered by a sheet, Yard Admin or the role screen, or
  behind another tab.
- `ShopPaletteMemory` keeps the colours of shops seen since launch, so a page opens in them while it
  loads. A shop never seen opens in Yard's colours and changes with its first answer. For a minute after
  Studio saves new colours (`saved`), an answer with others is passed over (`answered`): the public shop
  is cached for 30 seconds on the phone and again on the server.
- `GET …/collections/{handle}` carries `storefront` only when the shop has colours.

Tests: `YardTests/ShopColoursTests.swift` (decoding, tokens, the guess, the memory) and
`ShopColoursSnapshotTests.swift` (pictures of both pages, coloured and not; checks the page colour).

## Endpoints

- `GET /api/catalog/brands?q=&category=&founding=1&sort=name|new&limit=24&offset=`
- `GET /api/catalog/storefronts/{handle}` (decoded twice: shared `PublicStorefront` + private
  `BrandsStorefrontExtras` for `brand.story`, which the shared model doesn't carry)
- `GET /api/catalog/products?brand={brandId}&sort=new&limit=24&offset=`
- `GET /api/drops?phase=all&brandId={brandId}&limit=50`
- `GET /api/follows/counts`, `POST /api/follows`, `DELETE /api/follows/{id}` (via FollowStore)

## Files

`BrandsDirectoryView.swift` (model + view + card), `BrandProfileView.swift` (view, hero backdrop,
story/collection/drop cards), `BrandProfileModel.swift`, `BrandsSupport.swift` (category names,
country names, follow helper, storefront extras, glass circle label, founding badge),
`ShopStatusBar.swift` (status bar over a shop's own colours).

## Unfinished / notes

- **Report:** `POST /api/reports` has no brand subject (only message, conversation, social_post,
  location, location_event), so "Report brand" opens the website's /support page instead.
- Hiding the navigation bar (for the × / … glass buttons from the reference) also disables the
  interactive swipe-back gesture in SwiftUI; × pops the screen.
- "Brands like this" rail, storefront sections (featured, lookbook, social feed) and drop reminders
  from the profile are not built (drop reminders live in DropDetailView).
- Directory has no country filter (the API supports `country=`).
