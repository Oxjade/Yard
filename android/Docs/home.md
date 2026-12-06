# Home (owner: home) — Android

Package: `features/home/` (mirrors `ios/Yard/Features/Home/`).

## Files
- `HomeView.kt` — `HomeView()` (Home tab root). Custom header (Yard logo in `ink`; bell → `Route.Notifications`, forum → `Route.Inbox`, red dot when unread), `HomeTabStrip` (For you · Following when signed in · each category with `productCount > 0`; sliding underline, selected tab scrolls to centre, haptic tick), `HomeFeedView` per tab (skeleton / error / empty / masonry, pull to refresh, infinite scroll, `tabPillScrollSensor`), footer ("Couldn't load more. Try again" / "You're all caught up").
- `HomeFeedModel.kt` — `HomeFeedModel` (per-tab loader + mixing, same rules as iOS; `feedVersion` bumped by every successful refresh, `itemsFor(version)`, `lastLoadedAt` / `isStale()`, `markSeen(keys)`, `requestedPicks` / `picksChanged(now)` for For you), `HomeFeedCache` (one model per visited tab), `HomeViewModel` (the screen's ViewModel: cache, categories, unread badges).
- `HomeFreshness.kt` — what keeps Home from feeling stuck, as pure functions (mirrors iOS `HomeFreshness.swift`): `HomeFeedOrder` (`randomSeed`, `seededShuffle` (SplitMix64 + Fisher–Yates, same vectors as iOS), `seenFirst`, `isStale` (15 min), `shouldFallBackToNew` (a 400), `forYouQuery`, `productId`), `HomeSeenLog.trimmed` (last 500, none older than 3 days) and `HomeSeenStore` (SharedPreferences `yard`, key `yard.home.seen`, JSON id → ms since 1970; writes at most every 3 s plus `flush()`).
- `HomeInterests.kt` — For you, made yours (mirrors iOS `HomeInterests.swift`): `HomePicks` (the device's picks from `AuthOnboarding.interests` / `aesthetics`; blanks and repeats dropped, order kept; `stored()`), `HomeForYouRequest`, `HomeFeedOrder.retryAfterBadRequest` and `picksChanged` (extensions), `HomeInterestsPrompt` (the card's words, `shouldShow(picks, dismissedAtSeconds, nowSeconds)`, `showsNow()`, `notNow()`; SharedPreferences key `yard.home.interestsCardDismissedAt`, epoch seconds; `dismissals` snapshot counter).
- `HomeTiles.kt` — `HomeProductTile` (ProductTile, tap → product; long press → menu: Save/Remove from saved, Share `https://yardstore.space/products/<slug>` via the Android share sheet, Open <brand>), `HomeBrandTile` (cover, avatar, name, location, "Brand" tag, Follow/Following chip via FollowStore), `HomeDropTile` + `HomeDropCountdown` (ticks every second; "Starts in", "Entries open in", "Entries close in", "Ends in", "Live now", "Ending", "Coming soon"), `HomeFoundingRow`/`HomeFoundingCard` (snapping rail), `HomeInterestsCard` ("Make For You yours").
- `HomeModels.kt` — `HomeCategory`, `HomeCategoriesResponse`, `HomeInboxUnread`, `HomeNotificationsResponse`, `HomeTab`, `HomeFeedItem`, `HomeShape` (same djb2 stable hash and shapes as iOS).

## Endpoints (same as iOS)
- `GET /api/catalog/categories`
- For you: `GET /api/catalog/products?sort=fresh&seed=<n>&limit=24&offset=&interests=<slugs>&looks=<slugs>` — a new random seed (0…2147483647) per refresh, paging keeps it; `interests`/`looks` are the device's picks (comma-separated, read on every refresh, each left out when empty). On a 400 (`HomeFeedOrder.retryAfterBadRequest`): with picks, the same page is asked again once without them (this feed then pages without them; the next refresh tries them again); without picks, `sort=new` and the session stays on it (`HomeFeedModel.freshSortUnsupported`; `sort=new` never carries picks)
- Category tab: `GET /api/catalog/products?sort=new&limit=24&offset=&category=<slug>`; Following: `?brand=<id>&sort=new&limit=6` for the first 24 follows
- `GET /api/catalog/brands?sort=new&limit=24` (brand tiles shuffled with the feed's seed), `?founding=1&limit=8`
- `GET /api/drops?phase=live&limit=8`, `?phase=upcoming&limit=8`
- Badges (signed in): `GET /api/notifications?as=shopper`, `GET /api/inbox/unread`

## Make For You yours (same rules as iOS)
- `HomeInterestsCard` (`Card`, `YardDisplayText` 28sp, callout body, "Not now" secondary + "Pick" primary, Medium) is the first full-line header item of For you's grid (key `home-interests`, above the founding row, `animateItem()` so Not now fades it out). Shown while there are no picks and no "Not now" in the last 14 days, signed in or out; read through `remember(AuthOnboarding.picksVersion, HomeInterestsPrompt.dismissals)`. Pick → `router.push(Route.Interests)`; Not now → `HomeInterestsPrompt.notNow()`.
- Picks change (Your interests saved, Welcome finished): `AuthOnboarding.picksVersion` bumps; `HomeView`'s `LaunchedEffect(picksVersion)` compares the saved picks with For you's `requestedPicks` and, when they differ, calls `showFreshFeed(HomeTab.ForYou)` (new seed; the new feed version's grid starts at the top). The effect also runs when Home re-enters composition after the pushed editor pops.

## Freshness (same rules as iOS)
- Seen pieces move down: product tiles that appear in the grid (a `snapshotFlow` over the visible keys) are recorded in `HomeSeenStore`. Each page that arrives (first page or load more, For you and category tabs) puts unseen products first, then seen ones, each group in the server's order; pages already on screen never move. Following stays newest first.
- Re-tap Home: `Router.reselectCount` / `Router.reselectedAtRoot` (set in `Router.select`; only a re-tap while Home was already at its root counts) → `HomeView`'s `LaunchedEffect` → `showFreshFeed` (animated scroll to the top, then `refresh`).
- Back after 15 minutes or more: `LifecycleEventEffect(ON_RESUME)` with the visible tab's `isStale()` → `showFreshFeed` (scroll to the top without animation, then `refresh`). `ON_PAUSE` flushes the seen record.
- The current tiles stay up while the refresh loads; the new feed then cross-fades in (`YardCrossfade` over `HomeFeedFrame(phase, feedVersion)`): no skeleton, no blank flash. Each feed version has its own grid state (`HomeGridStates`, last 3 kept), so the old grid keeps its scroll while it fades out and the new one starts at the top. A failed refresh keeps the current feed and its version.

## Differences from iOS
- Loads run in `HomeViewModel.viewModelScope`, so switching tabs never cancels a load; a pull to refresh cancels an in-flight "load more", and "load more" is refused while a refresh is running (iOS fences neither — logged in ios-flaws.md).
- Each tab keeps its own scroll position (iOS resets on switch via `.id`). Tab switch cross-fades.
- `ON_RESUME` is the Home back-stack entry's lifecycle, so the 15-minute check also runs when popping back to Home from a pushed screen (iOS only checks on `scenePhase == .active`).
- Masonry is the shared `LazyVerticalStaggeredGrid` (`MasonryGrid`), balanced by measured height, so `HomeFeedItem.heightRatio` isn't needed and wasn't ported.
- Context menu → long-press `DropdownMenu`; `ShareLink` → `Intent.ACTION_SEND` chooser; `.ultraThinMaterial` on the Following chip/countdown → translucent scrim pill.
- Pull to refresh = Material 3 `PullToRefreshBox` with Yard colours.
- Touch targets: header buttons are 48dp (iOS 40pt, badge dot re-offset to stay on the icon); the Follow chip keeps its 30dp pill inside a 48dp transparent tap area; each tab's tap area starts `Spacing.s` higher (that padding moved from the header's bottom into the tab), so the layout is unchanged.

## Tablet & large screens
- Masonry (and its skeleton, 5 rows at any column count) at `gridColumns` (2 / 3 / 4); the founding rail keeps its 260dp cards and gutters (shows more cards); header and tab strip span the width.
- Empty and error states are capped at `contentMaxWidth` (`adaptiveContentWidth`). The "Make For You yours" card is capped at `contentMaxWidth` too, left-aligned on the gutter, with buttons sized to their titles.
- No list → detail or hero on Home, so no two-pane layout. `@YardTabletPreviews` on `HomeView`.

## Tests
`app/src/test/java/space/yardstore/app/features/home/` — 67 tests (models/DTO decoding, stable hash/shapes, countdown labels, feed mixing, paging, errors, Following merge, ViewModel badges/categories against MockWebServer; `sort=fresh` seed per refresh, the 400 → `sort=new` fallback, seeded brand shuffle, seen-first ordering, the seen record's trim and persistence, staleness; `HomeInterestsTest`: picks cleaning, the `interests`/`looks` query, the 400 retry chain, `picksChanged`, the card's 14-day rule; `HomeFeedModelTest`: picks sent and paged, a 400 to picks retried without them before `sort=new`; `HomeInterestsStorageTest` (Robolectric): the picks and "Not now" in SharedPreferences, `picksVersion` only on a real change). `app/RouteTest` covers `reselectCount` / `reselectedAtRoot`. Screenshot cases clear the seen record and set the picks first (`ScreenScreenshotTest`: `home` shows the card, `home-picked` doesn't).

## Unfinished / notes
- Badges don't live-update (no realtime channel); they refresh when the shopper changes.
- Following tab shows pieces only (not the site's collection/drop/story feed items). No swipe between tabs (tap only), as iOS.
