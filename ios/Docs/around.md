# Around (ios/Yard/Features/Around/)

Brand stores, showrooms, pop-ups and exhibitions on the website's dark 3D globe. Mirrors the
website's `/around` (`src/components/around`, `src/lib/around/{hours,labels,geo,gazetteer}.ts`) and
Android's Around (`android/Docs/around.md`), whose globe page it shares.

## Screens
- `AroundView()` (route `.around`, init kept). The website's globe (`AroundGlobeView`, see below)
  with a brand-mark pin per place (clustered when close, purple ring when selected, kind dot: store
  ink, showroom grey, live acid, upcoming outline) and the shopper's dot; top bar = city/area search
  field + locate button (`CLLocationManager` when-in-use). A non-dismissable bottom sheet (detents
  150pt / medium / large, the globe stays interactive up to medium) holds the list of places **in
  view, nearest first** (from the shopper, else the map centre) with status lines from hours/dates.
  Below zoom 4 (the whole globe) every place counts as in view, as on the website.
  States: skeleton rows, error + retry, "No places on Yard Around yet" (+ Browse brands; the sheet
  lifts to medium so the message is readable), "No places here yet. Zoom out or pick another
  city." (+ Show all places).
- `PlaceDetailView` (pushed inside the sheet's own NavigationStack): photo carousel, brand avatar +
  Follow (FollowStore; signed-out → Sign in), category · kind tag, address, distance, status,
  description, **Visit storefront** (acid), **Directions** (Apple Maps: `MKMapItem.openInMaps` for
  street-precision pins, `maps.apple.com/?daddr=<address>` for area pins; sample places say
  "Sample location — not a real address."), opening hours table (today bold, place's zone noted
  when it differs) or pop-up dates, "Happening here" events (promo, "See {drop}" → `.drop`), featured
  pieces (→ `.product`), Share link (`/around?place={id}`). 404 → "isn't on Yard Around any more".
- Leaving Around from the sheet (storefront, drop, product, brands directory, sign-in) closes the
  sheet, then pushes/presents on the main `Router`; the sheet returns on reappear / sign-in dismiss.

## The globe (same page as Android)
- `Yard/Resources/around/` is a copy of `android/app/src/main/assets/around/`: index.html, globe.js
  (line-for-line port of the website's `around-map.tsx`, `areas.ts`, `pins.ts`, `world-data.ts`,
  `svg-fallback.tsx`), globe.css, vendor/ (MapLibre GL JS **6.16.0** js/worker/css, world-atlas 2.0.2
  land-50m + land-110m + countries-110m, topojson-client 3.1.0, with licences), data/gazetteer.json
  (from `src/lib/around/gazetteer.ts`), coast/ (city coastlines, © OpenStreetMap contributors, ODbL),
  fonts/ (Archivo, Space Grotesk, OFL). The only edit is `post()` in globe.js, which answers through
  `window.webkit.messageHandlers.yardGlobe` (Android's `YardAndroid` is still tried after it) plus
  the header comments. When the Android page changes, copy it over and keep that `post()`.
- `project.yml` adds the folder as a **folder reference** (`type: folder`, excluded from the `Yard`
  source glob), so it lands as `Yard.app/around/` with its sub-folders and relative paths intact.
- `AroundGlobeView` (AroundGlobeView.swift): a `UIViewRepresentable` `WKWebView` (non-persistent data
  store, no scrolling/zoom/link previews, #050505 behind it) loading `yard-globe://app/index.html`.
  `AroundGlobeSchemeHandler` (`WKURLSchemeHandler`) serves only files inside `Yard.app/around/`
  (path traversal refused, 404 otherwise) with proper MIME types, so ES modules, the module worker
  and `fetch` of the bundled JSON work. No remote JS; the navigation delegate cancels every
  navigation that isn't `yard-globe://app/…` and pop-ups return nil. The page's CSP only lets it
  reach OpenFreeMap (`tiles.openfreemap.org`), the website's optional street detail. A killed web
  content process reloads the page, which replays the state.
- `AroundGlobeController` (`@Observable`, Android `AroundMapController`): keeps the page's state
  (pins, selection + open place's area for the title, "you" dot, chrome, reduced motion, camera)
  and replays it when the page says `ready`; de-duplicates messages; remembers the camera for the
  next visit (`AroundGlobeMemory`, website `rememberedCamera`).
- `AroundGlobeBridge` (AroundGlobeBridge.swift, Android `AroundGlobeBridge.kt`): typed messages.
  Swift → JS `window.yardGlobe.receive({type: places|select|flyTo|reveal|you|chrome|motion})`;
  JS → Swift `webkit.messageHandlers.yardGlobe.postMessage("{type: ready|placeTapped|cameraIdle|
  youHint|streets|fallback|cityTapped}")`. Camera ⇄ region maths: `region(for:bounds:)` (below
  zoom 4 = the world) and `camera(for:frame:)` (website `fitPoints` + the 56pt `fitTo` margin inside
  the padded frame: under the title, above the sheet's peek).
- `AroundGazetteer` (AroundGazetteer.swift, Android `AroundGazetteer.kt`): the bundled gazetteer,
  `search` (website `searchAreas`), `areaCamera`, `cameraForFix`.
- Camera: opens where Around was left, else the website's `GLOBE_CAMERA` (12° N 15° E, zoom 1.6:
  Africa and Europe, Nigeria in front) and stays there until Locate, a search or a pick moves it.
  **Locate** flies to the nearest gazetteer neighbourhood (13.5) or the framed city, never the fix;
  a fix that arrives on its own only draws the dot. **Search** tries the gazetteer first, then
  loaded places (city / neighbourhood / country / brand), then `CLGeocoder`. **Picking a place**
  (pin or row) opens it and sends `reveal`, which brings its own pin above the sheet (out of a
  cluster, zoom ≥ 13) only when it isn't already clear. **Show all places** fits every place.
  Reduce Motion → jumps instead of flights. No WebGL 2 → the website's simplified SVG map; tapping a
  city lists its places in the sheet.

## Endpoints
- `GET /api/around/places?scope=world` — all public places once (server/CDN cached); region
  filtering, distance and sorting happen on device, so the location never leaves the phone.
  `brand.mark` (wordmark text + face) feeds the pins; monogram in the grotesk face otherwise.
- `GET /api/around/places/{id}` — place detail.
- `GET /api/catalog/brands?limit=60&offset=` (≤3 pages, best effort) — brand logos for rows.

## Files
AroundView.swift (view + `AroundPlacesList`), AroundGlobeView.swift (`AroundGlobeView`,
`AroundGlobeController`, coordinator, `AroundGlobeSchemeHandler`), AroundGlobeBridge.swift (messages,
camera maths, `AroundJSON`), AroundGazetteer.swift, PlaceDetailView.swift (+ `AroundExit`),
AroundViewModel.swift, AroundModels.swift (DTOs, prefixed `Around*`), AroundTime.swift (port of
hours.ts/labels.ts status lines, in the place's time zone), AroundLocationManager.swift,
AroundComponents.swift (row, status text, skeleton), AroundFixtures.swift (previews only; previews
draw a placeholder disc instead of the web view). Page: `Yard/Resources/around/`.
Tests: `YardTests/AroundGlobeBridgeTests.swift` (pin JSON + marks, escaping, select/flyTo/reveal/you/
chrome/motion, parsing page messages, camera ⇄ region, the bundled page and scheme handler paths),
`YardTests/AroundGazetteerTests.swift` (bundled gazetteer, fold, area search, area cameras matching
the web build, Locate never using the fix).

## Different from Android
- Web view: `WKWebView` + `WKURLSchemeHandler` (`yard-globe://app/`) instead of `WebView` +
  `WebViewAssetLoader`; `WKScriptMessageHandler` instead of `@JavascriptInterface`.
- Sheet: the system `.sheet` with three detents (Android draws its own `AroundSheet`); the page's
  `chrome` message gets 150pt peek / about half the screen / the full map.
- Phone only (portrait iPhone app): no side panel, `wide` is always false.
- Not ported from Android: the kind chips (Stores, Showrooms, Pop-ups, Exhibitions & events, Drops &
  offers).

## Unfinished / notes
- Website's Filters panel (kind, category, "Drops & offers", open now) and the "online-only brands
  in this city" list (`/api/around/online-brands`) are not built.
- No tile-based fetching (`?tiles=`); the world list is used.
- Report place/event (web ⋯ menu) not built.
- Compiled and unit tested by the GitHub "iOS build check" only; the globe itself (WebGL in the
  simulator, streets) has not been looked at on a device from here.
