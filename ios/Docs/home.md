# Home (owner: home)

Folder: `ios/Yard/Features/Home/`

## Files
- `HomeView.swift` — `HomeView()` (tab root, replaces the placeholder). Custom header (Yard logo; bell → `.notifications`, inbox → `.inbox`, red dot when unread), `HomeTabStrip` (For you · Following when signed in · each category with `productCount > 0`), `HomeFeedView` per tab (cached in `HomeFeedCache`, so switching tabs doesn't refetch), skeleton / error / empty states, pull to refresh, infinite scroll, `TabPillScrollSensor`.
- `HomeFeedModel.swift` — `@Observable @MainActor` per-tab loader and the feed mixing. `feedVersion` (bumped by every successful refresh; the grid cross-fades on it), `lastLoadedAt` / `isStale(now:)`, `markSeen(_:)`, `requestedPicks` / `picksChanged(now:)` (For you).
- `HomeInterests.swift` — For you, made yours, as pure rules: `HomePicks` (the device's picks from the `AuthOnboarding` keys `yard.interests` / `yard.aesthetics`; blanks and repeats dropped, order kept; `stored()`), `HomeForYouRequest`, `HomeFeedOrder.retryAfterBadRequest` (the 400 chain below) and `picksChanged(loadedWith:now:)`, `HomeInterestsPrompt` (the card's words, `shouldShow(picks:dismissedAt:now:)`, UserDefaults `yard.home.interestsCardDismissedAt`, 14-day snooze).
- `HomeFreshness.swift` — what keeps Home from feeling stuck, as pure functions: `HomeFeedOrder` (`randomSeed`, `seededShuffle` (SplitMix64 + Fisher–Yates, same vectors as Android), `seenFirst`, `isStale` (15 min), `shouldFallBackToNew` (a 400), `forYouQuery`), `HomeSeenLog.trimmed` (last 500, none older than 3 days) and `HomeSeenStore` (UserDefaults `yard.home.seen`, id → seconds since 1970; writes at most every 3 s plus `flush()`).
- `HomeTiles.swift` — `HomeProductTile` (ProductTile + NavigationLink + context menu: Save/Remove, Share link `https://yardstore.space/products/<slug>`, Open brand), `HomeBrandTile` (cover photo, name, location, Follow/Following chip via FollowStore), `HomeDropTile` + `HomeDropCountdown` (ticking badge: "Starts in", "Entries open in", "Entries close in", "Ends in"), `HomeFoundingRow`/`HomeFoundingCard`, `HomeInterestsCard` ("Make For You yours").
- `HomeModels.swift` — `HomeCategory`, `HomeTab`, `HomeFeedItem`, `HomeShape` (deterministic tile heights; stable hash), small response structs.

## Endpoints
- `GET /api/catalog/categories` → `{ categories: [{ slug, name, productCount, … }] }` (tabs)
- For you: `GET /api/catalog/products?sort=fresh&seed=<n>&limit=24&offset=&interests=<slugs>&looks=<slugs>` (paged by `nextOffset`). A new random seed (0…2147483647) on every refresh; paging keeps it. `interests` (category slugs) and `looks` are the device's picks (Welcome, You › Settings › Your interests), comma-separated, read on every refresh and each left out when empty; the server ignores unknown slugs, answers the same shape, and also boosts followed brands for a signed-in session. On a 400 (`HomeFeedOrder.retryAfterBadRequest`): a request that carried picks is asked again once without them (same seed and page; that feed then pages without them, the next refresh tries them again); a `sort=fresh` request without picks (an older server) is retried with `sort=new` and the session stays on `sort=new` (`HomeFeedModel.freshSortUnsupported`; `sort=new` never carries picks).
- Category tab: `GET /api/catalog/products?sort=new&limit=24&offset=&category=<slug>`
- `GET /api/catalog/brands?sort=new&limit=24` (brand tiles; founding brands and brands without a cover are skipped; then shuffled with the feed's seed, so they reorder on every refresh and stay put while paging)
- `GET /api/catalog/brands?founding=1&limit=8` (Founding brands row at the top of For you; hidden when empty; wording from the site's `FoundingBrandsSection`)
- `GET /api/drops?phase=live&limit=8` and `?phase=upcoming&limit=8` (drop tiles; same params as the site's upcoming-drops band)
- Following tab: mirrors the site's `LiveFollowingFeed` — `FollowStore.items` (GET /api/follows), then `GET /api/catalog/products?brand=<id>&sort=new&limit=6` for the first 24 follows, merged newest first, revealed 24 at a time.
- Badges (signed in only, once per shopper id): `GET /api/notifications?as=shopper` (count of `read == false`), `GET /api/inbox/unread` (`conversations`).

## Mixing / layout
- After every 5th product one tile is inserted, alternating drop then brand (falling back to whichever remains). Prefix-stable, so new pages append without reshuffling the masonry columns.
- Product heights come from the cover image's width/height; when the API sends none, `HomeShape.shaped` gives the cover a stable per-id aspect (4:5, 2:3, 3:4, 1:1) so the shared `ProductTile` varies.

## Make For You yours
- A `Card` at the top of For you (above the Founding brands row, loaded feed only): title "Make For You yours" (`.yardDisplay(28)`), "Pick what you're into and we'll show more of it.", buttons "Not now" (secondary) and "Pick". Shown while the device has no picks (no interests and no looks) and "Not now" wasn't tapped in the last 14 days; signed in or out (`HomeInterestsPrompt.shouldShow`). Pick pushes `.interests` (Auth's `InterestsView`, see auth.md); Not now stores the time (`@AppStorage(HomeInterestsPrompt.dismissedAtKey)`) and the card fades out. It goes away by itself once picks are saved.
- Picks change (Your interests saved, Welcome finished): `HomeView` watches the two `@AppStorage` keys (`onChange`, and `onAppear` for a change made while Home was off screen) and compares them with For you's `requestedPicks`. Different → For you starts over with a new seed: `freshRequest` when For you is the visible tab (scrolls to the top; `topOnNextFeed` scrolls again when the new feed arrives, in case Home was covered), otherwise a quiet refresh (that tab starts at the top when picked).

## Freshness (Home never looks the same twice)
- Seen pieces move down: every product tile that appears (`onAppear`) is recorded in `HomeSeenStore`. When a page arrives (first page or load more, For you and category tabs), unseen products come first, then seen ones; each group keeps the server's order and pages already on screen never move. Not applied to Following (stays newest first).
- Re-tap Home (`router.reselectCount`, only when the tab was already at its root, `router.reselectedAtRoot`) and coming back to the foreground after 15 minutes or more (`scenePhase == .active` and the visible tab's `isStale`) both bump `HomeView.freshRequest`. `HomeFeedView` then scrolls to the top (`ScrollViewReader` → the `TabPillScrollSensor` anchor) and refreshes the visible tab (For you gets a new seed). The current tiles stay up while it loads, then the grid cross-fades to the new feed (`.id(model.feedVersion)` + `.transition(.opacity)` + `yardCrossfade`): no skeleton, no blank flash. A failed refresh keeps the current feed. Re-tap from a pushed screen only pops to root, as before.
- A refresh flushes the seen record first; going to the background without a refresh flushes it too.

## Unfinished / notes
- Badges don't live-update (no realtime channel); they refresh when the shopper changes. Notifications/Inbox screens should mark read.
- Following tab shows pieces only (not the site's collection/drop/story feed items).
- No swipe between tabs (tap only).
