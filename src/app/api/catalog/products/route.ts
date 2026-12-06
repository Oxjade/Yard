import { getShopper } from "@/server/auth/dal"
import { cookieToken } from "@/server/auth/session"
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
 * sort=fresh is personalised by `interests` (category picks) and, when the request carries a
 * shopper session, the brands that shopper follows; `looks` is accepted and not used yet. The
 * session is optional and only read for sort=fresh: signed out, the picks alone personalise it.
 * The response adds `priceRange` (the listing's lowest and highest price in `cur`, price filter left
 * out) for slider bounds; see docs/APP.md "Shop: price filter" and "For You feed".
 */
export const GET = route(
  { auth: "public", query: publicProductsQuery, rate: { key: "catalog.products", limit: 120, windowSec: 60, anonGlobal: 3000 }, cache: { public: 30, swr: 60 } },
  async ({ query }) => {
    if (query.sort !== "fresh") return listPublicProducts(query, { priceRange: true })
    const sessionCookie = (await cookieToken("shopper")) !== null
    const shopper = sessionCookie ? await getShopper() : null
    const page = await listPublicProducts(query, { priceRange: true, shopperId: shopper?.userId })
    // A shared cache must never hand one shopper's feed to another, or a signed-out copy to a
    // signed-in shopper: an answer to a request with a session is private (it may also renew the
    // session cookie), and every For You answer varies by cookie.
    return Response.json(page, { headers: { Vary: "Cookie", ...(sessionCookie ? { "Cache-Control": "private, max-age=30, stale-while-revalidate=60" } : {}) } })
  },
)
