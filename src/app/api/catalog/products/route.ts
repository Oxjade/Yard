import { getShopper } from "@/server/auth/dal"
import { cookieToken } from "@/server/auth/session"
import { route } from "@/server/http/route"
import { publicProductsQuery } from "@/server/catalog/contracts"
import { listPublicProducts } from "@/server/catalog/public"
import { currentAnon } from "@/server/signals"

/**
 * GET /api/catalog/products (public; 120 a minute per IP). Published, non-hidden products of
 * listed brands. Filters: brand (id or handle), category, subcategory, collection (id or handle),
 * tag, drop, ids (repeat ids=), inStock=1, minPrice/maxPrice (major units of `cur`, default NGN,
 * converted to each product's currency at Yard's reference rates); sort new | fresh | price_asc |
 * price_desc | title, where fresh (the apps' For You feed) blends recency with a shuffle by `seed`
 * (0–2147483647, default today's; catalog/fresh-sql.ts); limit/offset. Prices are integer minor
 * units in the product's currency.
 * sort=fresh is personalised by `interests` (category picks), by the brands a signed-in shopper
 * follows, and by what the shopper, or a signed-out browser with its yard_anon id, did on Yard
 * (src/server/activity; not for someone who switched Personal picks off); `looks` is accepted and
 * not used yet. The session and the id are optional and only read for sort=fresh.
 * The response adds `priceRange` (the listing's lowest and highest price in `cur`, price filter left
 * out) for slider bounds; see docs/APP.md "Shop: price filter" and "For You feed".
 */
export const GET = route(
  { auth: "public", query: publicProductsQuery, rate: { key: "catalog.products", limit: 120, windowSec: 60, anonGlobal: 3000 }, cache: { public: 30, swr: 60 } },
  async ({ query }) => {
    if (query.sort !== "fresh") return listPublicProducts(query, { priceRange: true })
    const sessionCookie = (await cookieToken("shopper")) !== null
    const shopper = sessionCookie ? await getShopper() : null
    const anon = shopper ? null : await currentAnon()
    const page = await listPublicProducts(query, { priceRange: true, shopperId: shopper?.userId, anon })
    // A shared cache must never hand one shopper's feed to another, or a signed-out copy to a
    // signed-in shopper: every For You answer varies by cookie, and one to a request with a session
    // (which may also renew its cookie) or an anonymous id is never stored at all, so asking again
    // for a page after "Not for me", the switch or "Clear my activity" never shows the old one.
    return Response.json(page, { headers: { Vary: "Cookie", ...(sessionCookie || anon ? { "Cache-Control": "private, no-store" } : {}) } })
  },
)
