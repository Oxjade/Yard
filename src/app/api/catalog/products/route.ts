import { route } from "@/server/http/route"
import { publicProductsQuery } from "@/server/catalog/contracts"
import { listPublicProducts } from "@/server/catalog/public"

/**
 * GET /api/catalog/products (public; 120 a minute per IP). Published, non-hidden products of
 * listed brands. Filters: brand (id or handle), category, subcategory, collection (id or handle),
 * tag, drop, ids (repeat ids=), inStock=1, minPrice/maxPrice (major units of `cur`, default NGN,
 * converted to each product's currency at Yard's reference rates); sort new | fresh | price_asc |
 * price_desc | title, where fresh (the apps' For You feed) blends recency with a shuffle by `seed`
 * (0–2147483647, default today's; catalog/fresh-sql.ts); limit/offset. Prices are integer minor
 * units in the product's currency.
 * The response adds `priceRange` (the listing's lowest and highest price in `cur`, price filter left
 * out) for slider bounds; see docs/APP.md "Shop: price filter".
 */
export const GET = route(
  { auth: "public", query: publicProductsQuery, rate: { key: "catalog.products", limit: 120, windowSec: 60, anonGlobal: 3000 }, cache: { public: 30, swr: 60 } },
  async ({ query }) => listPublicProducts(query, { priceRange: true }),
)
