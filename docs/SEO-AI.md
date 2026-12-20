# Search engines and AI assistants

This page covers how Yard (yardstore.space) helps search engines, Google Shopping and AI assistants (ChatGPT, Perplexity, Claude, Google AI Overviews) read its catalogue, trust it and recommend it, and what the owner has to set up outside the code.

All of it is category-neutral. Categories, brands and products come from the database, so nothing assumes Yard sells only fashion.

## What was built

| Surface | Address | Source |
|---|---|---|
| Structured data (schema.org JSON-LD) | in the HTML of public pages | `src/lib/seo/json-ld.ts`, `src/components/seo/json-ld.tsx` |
| robots.txt | `/robots.txt` | `src/app/robots.ts` |
| llms.txt and llms-full.txt | `/llms.txt`, `/llms-full.txt` | `src/lib/seo/llms.ts`, `src/app/llms.txt`, `src/app/llms-full.txt` |
| Product feed (Google Merchant Center) | `/feeds/google.xml` | `src/lib/seo/feed.ts`, `src/app/feeds/google.xml` |
| Product feed (JSON) | `/feeds/products.json` | same items, `src/app/feeds/products.json` |
| Sitemap | `/sitemap.xml` (an index of `/sitemaps/<n>.xml` past 50,000 URLs) | `src/lib/seo/sitemap.ts`, `src/app/sitemap.xml`, `src/app/sitemaps/[part]` |
| Server reads and caching | | `src/server/seo/catalog.ts` |
| Fixed public pages in the sitemap | | `src/lib/seo/static-pages.ts` |
| Comparison pages (Selar, Bumpa, Labeld) | `/alternatives`, `/alternatives/selar`, `/alternatives/bumpa`, `/alternatives/labeld` | `src/lib/seo/alternatives.ts`, `src/components/market/alternatives/alternatives.tsx`, `src/app/(market)/alternatives` |
| Site verification meta tags | `<meta name="google-site-verification">`, `<meta name="msvalidate.01">` on every page | `src/lib/seo/site-verification.ts`, `src/app/layout.tsx` |
| Google HTML-file verification | `/googleXXXX.html` (only the configured name) | `src/app/site-files/google/[file]`, rewrite in `next.config.ts` |
| IndexNow key file | `/<INDEXNOW_KEY>.txt` | `src/app/site-files/indexnow/[file]`, rewrite in `next.config.ts` |
| IndexNow submissions | POST to `https://api.indexnow.org/indexnow` | `src/lib/seo/indexnow.ts`, `src/server/seo/indexnow.ts` |

### Structured data

Each page has one `<script type="application/ld+json">` with a single `@graph`, rendered on the server. Every `<`, `>` and `&` is escaped, so a product name can't break out of the tag.

- **Product pages**: a `Product` with name, description, images, SKU, `Brand` (name and storefront URL), category path and URL.
  - **Variants:** when a product has several variants and their options are ones schema.org can name (size, colour, material, pattern), it becomes a `ProductGroup` with `hasVariant`, `variesBy` and an `Offer` for each variant. Products with other options get one `Offer`, or one `Offer` per variant (with its `sku`) when variant prices differ: never an `AggregateOffer`, which Google's merchant listings don't read and which has no place for `shippingDetails` or `hasMerchantReturnPolicy`.
  - **Offers** carry price, currency, URL, `NewCondition` and the brand as `seller`.
  - **Availability:**
    - `InStock` or `OutOfStock` from live stock.
    - `PreOrder` with `availabilityStarts` while the piece's drop hasn't opened yet.
    - `OutOfStock` while a founding brand isn't selling yet.
  - **Delivery and returns:**
    - `shippingDetails` comes from the brand's own shipping zones and rates (the rate tier that applies to the price, and the cheapest method in each zone). Zones that don't name countries are left out. A brand checkout prices by courier (every Nigerian brand while couriers are on, docs/SHIPPING.md) has no `shippingDetails`: its flat rates and free-over tier are never charged, and the courier price depends on the address.
    - `hasMerchantReturnPolicy` states Yard's minimum policy from /legal/refunds: 7 days, Nigeria, return by mail, the customer pays return postage.
  - **BreadcrumbList:** Shop › Category › Brand › Product.
  - **No `aggregateRating`:** Yard has no reviews yet, and none are invented.
- **Brand storefronts**:
  - An `Organization` with name, URL, description, logo, cover image, `sameAs` links (Instagram, TikTok, X, website) and address (city and country).
  - The brand's own words are used for the description. When it has none, the description is built from facts.
  - An `ItemList` of its live products, by link, name and photo only. Never a nested `Product` with an `Offer`: Google reads any `Offer` as a merchant listing and then flags it for missing brand, availability, delivery and returns, which only the product's own page states.
  - A `BreadcrumbList`: Brands › Brand.
- **Home**: Yard as an `Organization` (logo `/icon/512`, support contact) and the `WebSite` with a `SearchAction` on `/shop?q={search_term_string}`.
- **Categories, brand collections, drops, the drops index and charts**: a `CollectionPage` whose `mainEntity` is an `ItemList`, plus a `BreadcrumbList`.
  - Category pages stay fully static (`ensureStatic`), so their list holds the category's subcategory listings. Their products are listed in the sitemap and the feed.
  - Charts list the board on screen in rank order. Sponsored slots are left out.

### Metadata

- **Product and brand pages** have a title, a meta description, a canonical URL, Open Graph and Twitter cards with images.
- **Fallback description:** when a brand leaves a product description empty, it is built from facts: "{Product} by {Brand}, {city}. {price}. {category}." A brand with no intro or story gets "{Brand}, from {city}, {country}, sells on Yard."
- **Canonical URLs** are also set on categories, collections, drops and charts.
- The root `<head>` links `/llms.txt` as `rel="alternate"`.

### robots.txt

- **AI and search crawlers:** these get their own group that allows the site: Googlebot, Bingbot, Applebot, Applebot-Extended, Google-Extended, GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-User, Claude-SearchBot, PerplexityBot and Perplexity-User.
- **Private areas:** every group, including `*`, keeps the same disallows (admin, Studio, API, auth, account, bag, checkout, inbox and so on). A crawler with its own group ignores `*`, so the list is repeated.
- **Photos:** `/api/media/` is allowed explicitly, because product photos are served from there and `Disallow: /api/` used to hide them from Google Images and Merchant Center. Anonymous requests only ever get public media from that route.
- **Sitemap:** robots.txt points to `/sitemap.xml`.
- **Opting out of training:** to stay in AI search but out of model training, remove `GPTBot`, `ClaudeBot`, `Google-Extended` and `Applebot-Extended` from `AI_AND_SEARCH_CRAWLERS` and add a group that disallows `/` for them.

### llms.txt

- **llms.txt** follows llmstxt.org: an H1, a one-paragraph summary, who Yard is for, how buying works (one checkout for several brands, payment, delivery estimates, drops, returns, cancellations, support), key pages, legal pages, and the machine-readable surfaces.
- **llms-full.txt** adds every live brand (name, one-line description, city, product count and link) and each category with its product and brand counts.

### Selling on Yard

Brands asking an AI assistant or a search engine where to sell online in Nigeria should find Yard's
own answers. `src/lib/seo/sell-faq.ts` holds the questions brands ask (cost, what can be sold, how
to start, payouts, delivery, importing from an existing shop, how shoppers find a brand). The same
text is shown on /sell ("Questions brands ask"), carried there as FAQPage JSON-LD, and listed in
llms.txt under "Selling on Yard". Only facts the product does today: no payout timings or approval
times until the seller agreement states them. /sell's title is "Sell your brand online in Nigeria".

### Comparison pages

Brands searching for "Selar alternatives", "a better Bumpa alternative" or "a free alternative to
Labeld" should find Yard's own answer. `/alternatives` compares all three side by side, and
`/alternatives/selar`, `/alternatives/bumpa` and `/alternatives/labeld` each give a direct answer,
who should switch and who shouldn't, a sourced comparison table, how to move, and a visible FAQ.
/sell links to them ("Switching from Selar, Bumpa or Labeld?") and the footer's For brands column
links to the hub.

- **One data module:** every competitor fact and every line of copy is in
  `src/lib/seo/alternatives.ts`. Each competitor cell carries its sources: URL, title, what the page
  says, the date checked (`checkedOn`) and how it was read (`readVia`: `page` or `search-excerpt`).
  The page lists the sources under each table with their dates; "Checked <month year>" comes from
  the newest `checkedOn`.
- **Yard's own terms come from code**, never typed into the module: `commissionTerms` and
  `site.commissionRate` (`src/config/site.ts`, `src/lib/commission.ts`). A test fails if the module
  writes the rate or the end date by hand. Never write "free forever": the commission starts after
  the launch offer.
- **Rules for competitor facts:** true, current and sourced; if unsure, leave it out or send the
  reader to their pricing page. No disparagement, no implied affiliation; every page says Yard
  isn't affiliated and carries a trademark note. Say where each competitor is the better fit.
- **Before each deploy that touches the module, re-check every fact marked `search-excerpt` in a
  browser** (it was read from a search result, not the page itself), then update `checkedOn`.
  Prices and plans change: re-check all of them at least every three months.
- **Search surfaces:** WebPage, BreadcrumbList and FAQPage JSON-LD. Every FAQPage question is on the
  page word for word, but a question shown on more than one comparison page (`sharedFaq`: "Is Yard
  free?", "Does Yard handle delivery?") is marked up only on `/alternatives` (`faqMarkup`), because
  Google's FAQPage guidelines ask for a repeated question to be marked up once per site; a test
  checks no question is marked up twice, /sell's included. Title and description name "free". The
  pages are in the sitemap (`src/lib/seo/static-pages.ts`) with `lastModified` set to the newest
  `checkedOn`, in llms.txt under "Yard compared with Selar, Bumpa and Labeld", and in IndexNow
  (below). Nothing here can make a search engine index or rank a page; Search Console and Bing
  Webmaster show what they did.
- **The comparison table** is fixed-layout with the topic column pinned: on a 360px phone one whole
  platform column shows beside the topic (no line cut mid-sentence), and the rest scroll sideways
  inside the table, never the page. It sits on the page background, not a card, so its violet
  source links keep 4.5:1 contrast.

### Product feed

- **Format:** RSS 2.0 with the `g:` namespace, one item per sellable variant.
- **Fields:**
  - `id`: the brand handle plus the SKU. No internal ids.
  - `item_group_id`: the product slug.
  - title, description, link, `image_link`, up to 10 `additional_image_link`.
  - `availability` (`in_stock`, `out_of_stock`, or `preorder` with `availability_date` for drops that haven't opened).
  - `price`, plus `sale_price` when a compare-at price exists.
  - brand, `condition` new, `identifier_exists` no (independent brands' own goods have no GTIN), size, colour, material and pattern.
  - `product_type`: Yard's category path.
  - `google_product_category`: only where the mapping is safe (see `GOOGLE_PRODUCT_CATEGORY` in `src/lib/seo/feed.ts`).
  - `shipping` per country from the brand's rates (none for a brand priced by courier at checkout: Merchant Center then uses the account's shipping settings), and `custom_label_0` set to the brand's city and country.
- **What is included:** live, sellable products only. The SQL uses `productPublicWhere`, and each row is re-checked with the pure rule (`feedEligible` → `page-visibility.ts`). The product must be published or scheduled-and-due, not moderation-hidden, with a listed and launched brand, not restricted or suspended, never a refused sample, the brand must be selling, and the product needs at least one variant and one photo.
- **Excluded:** opens-soon pieces of founding brands, drafts, hidden pieces and restricted brands.
- **Paging:** pages of 5,000 items, with `?page=N` for the rest. The RSS gives an `atom:link rel="next"` and the JSON a `next` URL.
- **JSON feed:** `/feeds/products.json` has the same items as camelCase JSON.

### Sitemap

- **Contents:** the fixed public pages (`STATIC_PAGES` in `src/lib/seo/static-pages.ts`), then every listed brand, live product (with its photos as image entries), category, published collection and public drop, each with `lastModified`.
- **Excluded:** opens-soon brands and their pieces, drafts, hidden pieces and restricted brands.
- **Size:** up to 50,000 URLs, `/sitemap.xml` is the urlset itself. Past that it becomes a sitemap index of `/sitemaps/<n>.xml`.
- **Why a route handler:** in this Next version, `generateSitemaps` serves `/sitemap/<id>.xml` with no index and fixes its ids at build time, when the database isn't read. So `/sitemap.xml` is a route handler, not `sitemap.ts`.

### Site verification

All optional, all set in the server's environment (`/etc/yard.env`). A malformed value is logged as a warning and ignored; it never stops the site. `node tools/check-env.mjs` (or `node scripts/check-env.mjs`) prints what is in use.

| Variable | Renders | Takes effect |
|---|---|---|
| `GOOGLE_SITE_VERIFICATION` | `<meta name="google-site-verification" content="…">`. Comma separated for several tokens (one tag each). | **At build.** The tags are part of prerendered pages such as the home page, so the value the build saw is the one served. `sudo yard-update` passes it to the build; with GitHub builds (docs/DEPLOY.md) it comes from the repository variable of the same name, so set it there too. A restart alone does not change it. |
| `BING_SITE_VERIFICATION` | `<meta name="msvalidate.01" content="…">`. Comma separated for several. | At build, like the Google tag. |
| `GOOGLE_SITE_VERIFICATION_FILE` | `/googleXXXX.html` answering `google-site-verification: googleXXXX.html`. Any other name is a 404. | At runtime: a restart is enough. |

Why the meta tags are build-time: the metadata API renders them in `<head>` only for a static value. A value read per request would make Next stream all of the page's metadata (title, description, canonical) after the page shell, for every page, which is a worse trade than a rebuild.

### IndexNow

IndexNow tells Bing, Yandex, Seznam and Naver which URLs changed, so they re-crawl them in minutes rather than days. Bing's index feeds ChatGPT search. Google does not use IndexNow.

- **On/off:** off, with no database work at all, while `INDEXNOW_KEY` is unset. The key is 8 to 128 hex characters and is read at runtime (a restart is enough). The key file is served at `/<key>.txt`.
- **What is queued** (after the write commits, `src/server/catalog/hooks.ts` and `src/server/drops/jobs.ts`):
  - a product published, scheduled-and-due, unpublished, archived, edited (price, title, photos, anything on the page), hidden or restored by moderation;
  - a product's stock reaching zero after a sale, or coming back from zero;
  - a brand's storefront published (a founding brand launching queues the brand and all its pieces), its logo or details changed, or the brand restricted or suspended (its pieces too);
  - a drop opening: the drop page and its pieces.
  - a fixed page with a `lastModified` in `STATIC_PAGES` (the comparison pages): queued once after each start of the server, and only when it was never sent or its `lastModified` is newer than when it was last queued.
- **Visibility** follows `src/lib/page-visibility.ts`. Public pages are sent. Drafts, opens-soon pages and pages that were never public are never sent. The one exception is a page that **just stopped** being public: it is sent once more so the engine re-crawls it, gets the 404 and drops it. `indexnow_urls.live` remembers what the engines were last told, so that happens exactly once.
- **Batching:** the `indexnow_urls` table is the queue. Its primary key dedupes repeat changes to one URL. Every 5 minutes (`src/server/schedulers.ts`) pending URLs go out, at most 10,000 per request and 3 requests per run. 200 and 202 count as sent. 429, 5xx, 403 (key file not reachable yet) and network errors retry after 5, 10, 20… minutes (at most 6 hours), up to 8 attempts. 400 and 422 are dropped. Each run that did anything logs one line: `[yard] indexnow: N sent, N to retry, N dropped in N request(s) (HTTP 202)`.
- **Never from a non-public address:** while `YARD_PUBLIC_URL` isn't a public `https://` address (localhost, a private IP), URLs stay queued and nothing is sent.
- **Testing:** `INDEXNOW_ENDPOINT` points submissions at a mock instead of `https://api.indexnow.org/indexnow` (http:// only in development or with `YARD_ALLOW_HTTP=1`).
- **Cost:** the API is free. Requests are bounded by time (at most 3 every 5 minutes, none when the queue is empty), not by traffic.

### What is deliberately not used

- **Sitemap ping:** Google retired `google.com/ping?sitemap=` in 2023 (and Bing retired its ping earlier). It is not added. Google reads the sitemap from Search Console and robots.txt, and Bing gets changes through IndexNow.
- **Google Indexing API:** officially it only supports pages with `JobPosting` or `BroadcastEvent` (in a `VideoObject`) structured data. Using it for products is against its terms and can get the key revoked. For products the right path is Search Console, the sitemap and the Merchant Center feed.

### Cost: flat, follows time not traffic

Each whole document is built once and kept in the server's memo (`src/server/cache.ts`), however often crawlers ask:

| Document | Rebuilt at most every |
|---|---|
| feeds | 30 minutes |
| sitemap | 30 minutes |
| llms files | 1 hour |

- **HTTP caching:** responses carry `Cache-Control: public, max-age=…`, so Caddy or a CDN can serve repeats without reaching the app.
- **Catalogue writes:** the keys are outside `catalog:`, so a busy shop's sales don't trigger rebuilds. A product that is hidden or goes out of stock can still appear in the feed for up to 30 minutes. That is well inside how often Google fetches a feed (daily at most).
- **Product pages** add three small memoised reads to their JSON-LD: categories, the brand's shipping profile and the product's upcoming drop.
- **No paid services:** nothing is billed. The only scheduled addition is the IndexNow flush (free API, at most 3 requests every 5 minutes, nothing while the queue is empty or the key is unset).

### Caveats

- **Drops and `preorder`:** a drop's pieces can't be bought before the drop opens. Google's `preorder` means "taking orders now". If Merchant Center reports an availability mismatch for drop pieces, change the `PreOrder` branch in `availabilityOf` (`src/lib/seo/json-ld.ts`) to return `OutOfStock`. It is one line.
- **Returns policy:** the policy in structured data is Yard's minimum. A brand that offers longer returns is still described as 7 days.
- **Build-time addresses:** static pages (home, categories) render their absolute URLs with `YARD_PUBLIC_URL` as it was at build time, like the root `metadataBase` already does. Build with the production address set.

## Owner's steps

### 1. Google Search Console

1. Go to https://search.google.com/search-console and click **Add property**. Choose one:
   - **Domain property** (recommended: covers http, https, www and every subdomain). Enter `yardstore.space`, copy the TXT record Google shows, add it at your DNS provider, wait for it to resolve, then click **Verify**. Nothing changes on the server.
   - **URL-prefix property** (`https://yardstore.space/`). Choose one of these methods:
     - **HTML tag:** copy only the `content` value from the tag Google shows. On the server add `GOOGLE_SITE_VERIFICATION=<that value>` to `/etc/yard.env`, then run `sudo yard-update` (it rebuilds; the tag is part of the prerendered pages, so a restart alone is not enough). With GitHub builds (docs/DEPLOY.md) also set the repository variable `GOOGLE_SITE_VERIFICATION` and re-run the Build release workflow before `sudo yard-update`. Check with `curl -s https://yardstore.space/ | grep google-site-verification`, then click **Verify**.
     - **HTML file:** note the file name Google gives you (`googleXXXX.html`; you don't need to upload it). Add `GOOGLE_SITE_VERIFICATION_FILE=googleXXXX.html` to `/etc/yard.env`, then `sudo systemctl restart yard` (or `sudo yard-update`). Check with `curl https://yardstore.space/googleXXXX.html`, then click **Verify**.
   - Keep the variable set afterwards: Google re-checks verification from time to time.
2. Open **Sitemaps** and submit `https://yardstore.space/sitemap.xml`.
3. Open **URL Inspection**, paste the home page, a brand page and a product page in turn, and click **Request indexing** for each. The Enhancements and Shopping sections fill in over the following days.

### 2. Google Merchant Center: free listings

1. Go to https://merchants.google.com, create the account for Yard and claim `yardstore.space`. Linking Search Console verifies the site.
2. In **Settings › Business information**, set Yard's address, customer support contact (support@yardstore.space) and the website.
3. Turn on **free listings** (Growth › Manage programs › Free product listings).
4. **Products › Data sources › Add product source › Add products from a file › Enter a link to your file**: `https://yardstore.space/feeds/google.xml`. Schedule a daily fetch. If a feed ever grows past 5,000 items, add `?page=2`, `?page=3` and so on as further sources.
5. **Shipping and returns** (Settings › Shipping and returns): the feed carries per-item `shipping` from each brand's own rates, except for brands priced by courier at checkout (every Nigerian brand while couriers are on), which carry none.
   - Add a Nigeria shipping service as a fallback for items without one, with the typical cost and transit time.
   - Add a return policy for Nigeria: 7 days, customer pays return postage, policy URL `https://yardstore.space/legal/refunds`. International orders are final sale, so add no return policy for other countries.
6. Check **Diagnostics** after the first fetch. The usual first-run issues are photos Google can't fetch (robots.txt now allows `/api/media/`), and prices or availability that differ from the page.

### 3. Bing Webmaster Tools (also feeds ChatGPT search)

1. Go to https://www.bing.com/webmasters and sign in. Choose one:
   - **Import from Google Search Console** (fastest, once step 1 is done). The site and its sitemap come across verified.
   - **Add the site manually** and verify it with the **meta tag**: copy only the `content` value of the `msvalidate.01` tag, add `BING_SITE_VERIFICATION=<that value>` to `/etc/yard.env` (with GitHub builds also as the repository variable, then re-run the Build release workflow; docs/DEPLOY.md), run `sudo yard-update`, check with `curl -s https://yardstore.space/ | grep msvalidate`, then click **Verify**. (A DNS CNAME is the other option.)
2. Submit `https://yardstore.space/sitemap.xml` under **Sitemaps** (an import may already have done it).
3. **Turn on IndexNow:**
   1. Generate a key on any machine: `openssl rand -hex 16`.
   2. Add `INDEXNOW_KEY=<the key>` to `/etc/yard.env` and restart (`sudo systemctl restart yard` or `sudo yard-update`).
   3. Check `curl https://yardstore.space/<the key>.txt` prints the key.
   4. Changes are sent within about 5 minutes; look for `[yard] indexnow:` lines in `journalctl -u yard`. Bing Webmaster's **IndexNow** page lists the URLs it received (one key works for every engine in the protocol).
4. ChatGPT search draws on Bing's index as well as its own crawler (OAI-SearchBot), so being indexed by Bing helps Yard appear in ChatGPT answers.

### 4. Testing structured data

- **Google Rich Results Test** (https://search.google.com/test/rich-results): paste a product URL and expect "Product snippets" and "Merchant listings" with no errors. Paste a brand page and expect "Breadcrumbs". Warnings for optional fields, like a missing GTIN, are fine.
- **Schema Markup Validator** (https://validator.schema.org): paste any page URL (home, a brand, a category, a drop, charts) to check the full graph against schema.org.
- **Locally:** `npm test` runs the JSON-LD, feed, sitemap, llms, site-verification and IndexNow tests. On a running server, to see a page's JSON-LD:

  ```sh
  curl -s https://yardstore.space/products/<slug> | sed -n 's/.*<script type="application\/ld+json">\([^<]*\)<\/script>.*/\1/p'
  ```

### 5. ChatGPT, Perplexity and other AI shopping programs

These programs change often. Check each one's current availability, countries and terms before applying.

- **ChatGPT (OpenAI):** ChatGPT shows products in shopping answers from what OAI-SearchBot and Bing find. robots.txt already allows OAI-SearchBot and ChatGPT-User, and the structured data and sitemap make products readable. OpenAI has also run a merchant program for product feeds and checkout inside ChatGPT. If it is open to Yard's market, `/feeds/products.json` (or the Google feed) is the starting point.
- **Perplexity:** Perplexity's shopping results come from its crawler (PerplexityBot, allowed) and from merchant programs it has run for retailers. Check Perplexity's merchant or publisher program pages for current eligibility. The JSON feed is ready to share.
- **Google AI Overviews and AI Mode** use Google's regular index and Merchant Center data. Steps 1 and 2 cover them.
- **Claude (Anthropic)** reads the web through Claude-SearchBot and Claude-User, which are both allowed. llms.txt gives it the short version of Yard.
