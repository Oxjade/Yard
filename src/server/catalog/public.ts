import "server-only"
import { and, asc, desc, eq, exists, inArray, lte, notInArray, or, sql, type SQL } from "drizzle-orm"
import { priceBand } from "../activity/core"
import { feedState, hiddenBy, type FeedPerson, type FeedState } from "../activity/feed"
import { likedBrands, likedCategories, rankForYou, type RankPiece } from "../activity/likes"
import { requestScope } from "../auth/dal"
import { memo } from "../cache"
import { db } from "../db"
import { brands, shopperFollows } from "../db/schema"
import { catalogCategories, catalogCollectionProducts, catalogCollections, catalogProducts, storefrontVersions } from "../db/schema/catalog"
import { followerCount, publicFollowerCount } from "../follows/counts"
import { notFound } from "../http/errors"
import { loadChildren, toPublicProduct } from "./dto"
import { mediaSrc } from "../media/dto"
import { brandLogoSrc, publicLogoIdSql, publicLogoSrcSql } from "../media/brand-logo"
import type { PublicBrandsQuery, PublicProductsQuery } from "./contracts"
import type { PublicBrandCard, PublicBrandsPage } from "@/lib/api/public-brands"
import { brandForSaleSql, brandListedSql, getSellableVariants, productPublicWhere } from "./sellable"
import { buyableNowSql, inStockFirstOrder, productInStockSql } from "./availability"
import { brandPageVisibility, productPageVisibility } from "@/lib/page-visibility"
import { demoSampleBrand, refusedSampleBrand } from "./sample-guard"
import { priceRangeFacet, priceRangeSql } from "./price-sql"
import { forYouOrder, freshOrder, freshScoreSql, freshSort, hasForYouPicks } from "./fresh-sql"
import { PRICE_FILTER_DEFAULT_CURRENCY } from "@/lib/price-filter"
import { parseShopColours, resolveShopPalette, type ShopPalette } from "@/lib/storefront/colours"

/**
 * Public catalogue reads. Every read goes through productPublicWhere (published, not hidden,
 * listed brand). Results are memoised in-process for 30 s (src/server/cache.ts) and dropped on any
 * catalog write, so cost scales with time, not traffic.
 */
const TTL = 30_000

const brandSummary = {
  id: brands.id,
  handle: brands.handle,
  name: brands.name,
  verified: brands.verified,
  city: brands.city,
  country: brands.country,
  currency: brands.currency,
  /** The "Founding brand" badge (admin toggle). */
  foundingBadge: brands.foundingBadge,
  /** False while a founding brand isn't selling yet: show "Notify me" instead of Add to cart. */
  forSale: sql<boolean>`${brandForSaleSql()}`,
  /** The brand has published a storefront, so its name links to /brands/<handle>. */
  hasStorefront: sql<boolean>`exists (select 1 from catalog_storefront_versions sfv where sfv.brand_id = ${brands.id})`,
  /**
   * The brand's logo (brands.logo_media_id: set by Yard for a founding brand, or by the brand in
   * Studio) while it is public media, else null for the monogram. Only public media, so the bare
   * /api/media address every visitor shares always loads (media/visibility.ts).
   */
  logoSrc: publicLogoSrcSql(brands.logoMediaId),
}

/** The most followed brands For You weighs (the shopper's newest follows). */
const FOR_YOU_MAX_FOLLOWS = 500

/**
 * How many pieces of a feed a person's likes put in order: the first this many of the plain order
 * (in stock first, picks and likes 3 to 1). Pages past them carry on in the plain order, so a feed
 * of any length costs the same to rank.
 */
const FOR_YOU_POOL = 1000

/** The brands a shopper follows (their newest). */
async function followedBrands(shopperId: string): Promise<string[]> {
  const d = await db()
  const rows = await d
    .select({ brandId: shopperFollows.brandId })
    .from(shopperFollows)
    .where(eq(shopperFollows.userId, shopperId))
    .orderBy(desc(shopperFollows.createdAt), asc(shopperFollows.brandId))
    .limit(FOR_YOU_MAX_FOLLOWS)
  return rows.map((r) => r.brandId)
}

/** Who a page is for (sort=fresh only): the signed-in shopper, else the browser by its anonymous id. */
type ListOptions = {
  priceRange?: boolean
  shopperId?: string | null
  /** Signed out: the yard_anon actor id and when the browser got it. */
  anon?: { actorId: string; issuedAt: number } | null
  /** One page and no more (the website's home): its order isn't held for the next one. */
  once?: boolean
}
const personOf = (o: ListOptions): FeedPerson | null => (o.shopperId ? { id: o.shopperId, account: true, once: o.once } : o.anon ? { id: o.anon.actorId, account: false, since: o.anon.issuedAt, once: o.once } : null)

/**
 * A page of public products. `opts.priceRange` (the public API) adds the `priceRange` facet: the
 * lowest and highest price, in `cur`, of everything the other filters match (the price filter left
 * out, so a slider keeps its full bounds). It is null for an `ids` lookup or when nothing matches.
 *
 * `sort=fresh` is the For You order (fresh-sql.ts), shuffled by `seed` and personalised by the
 * `interests` picks and by who is asking (`opts.shopperId` or `opts.anon`; the route reads the
 * session and the anonymous id): the brands they follow, and what they like from what they did on
 * Yard (src/server/activity), which puts the picks' side in order. Someone Yard knows nothing about
 * gets exactly the order without it. A page for a client's own seed is not memoised: apps send a
 * new seed on every refresh, so those keys never repeat and would only pile up in the memo (it has
 * no size cap). Nor is a personalised page, so it never shares an entry with anyone else's. Plain
 * `sort=fresh` (today's seed, no picks) is memoised like the other sorts, keyed by the day.
 */
export async function listPublicProducts(query: PublicProductsQuery, opts: ListOptions = {}) {
  await requestScope()
  // Only sort=fresh reads the seed and the picks; the other sorts drop them, so they can't split
  // their memo keys. `looks` is accepted but unused: nothing on a product or brand records a look.
  const { seed, interests, looks: _looks, ...q } = query
  void _looks
  const fresh = q.sort === "fresh" ? freshSort(seed) : null
  const person = fresh ? personOf(opts) : null
  const state: FeedState | null = person ? await feedState(person, seed, q.offset, async () => (person.account ? followedBrands(person.id) : [])) : null
  const likes = state?.likes ?? null
  const plainPicks = { interests: interests ?? [], brandIds: state?.follows ?? [] }
  // With likes, the categories and brands they point to are on the picks' side too.
  const allPicks = likes ? { interests: [...new Set([...plainPicks.interests, ...likedCategories(likes)])], brandIds: [...new Set([...plainPicks.brandIds, ...likedBrands(likes)])] } : plainPicks
  const picks = hasForYouPicks(allPicks) ? allPicks : null
  const hidden = state?.hidden ?? []
  // Hidden since the feed began: gone from the page, while the places of the others stay as they were.
  const gone = person && state && !state.off ? (await hiddenBy(person.id)).filter((id) => !hidden.includes(id)) : []
  const load = async () => {
    const d = await db()
    const cur = q.cur ?? PRICE_FILTER_DEFAULT_CURRENCY
    const where: (SQL | undefined)[] = [productPublicWhere()]
    if (q.brand) where.push(or(eq(catalogProducts.brandId, q.brand), eq(brands.handle, q.brand)))
    if (q.category) where.push(eq(catalogProducts.categorySlug, q.category))
    if (q.subcategory) where.push(eq(catalogProducts.subcategory, q.subcategory))
    if (q.tag) where.push(sql`${q.tag} = any(${catalogProducts.tags})`)
    if (q.drop) where.push(eq(catalogProducts.dropId, q.drop))
    if (q.ids?.length) where.push(inArray(catalogProducts.id, q.ids))
    if (q.collection)
      where.push(
        exists(
          d
            .select({ one: sql`1` })
            .from(catalogCollectionProducts)
            .innerJoin(catalogCollections, eq(catalogCollections.id, catalogCollectionProducts.collectionId))
            .where(and(eq(catalogCollectionProducts.productId, catalogProducts.id), eq(catalogCollections.status, "published"), or(eq(catalogCollections.id, q.collection), eq(catalogCollections.handle, q.collection)))),
        ),
      )
    if (q.inStock === "1") where.push(productInStockSql())
    // Everything but the price: what the priceRange facet spans.
    const facetWhere = and(...where)
    where.push(priceRangeSql({ min: q.minPrice, max: q.maxPrice }, cur))
    if (hidden.length) where.push(notInArray(catalogProducts.id, hidden))
    // Pieces a shopper can buy first, sold out last; the asked-for sort applies within each group.
    const order = [
      inStockFirstOrder(brandForSaleSql()),
      ...(q.sort === "price_asc"
        ? [asc(catalogProducts.priceMinor), asc(catalogProducts.id)]
        : q.sort === "price_desc"
          ? [desc(catalogProducts.priceMinor), asc(catalogProducts.id)]
          : q.sort === "title"
            ? [asc(catalogProducts.title), asc(catalogProducts.id)]
            : fresh
              ? picks
                ? forYouOrder(fresh, picks, buyableNowSql(brandForSaleSql()))
                : freshOrder(fresh)
              : [desc(sql`coalesce(${catalogProducts.publishedAt}, ${catalogProducts.createdAt})`), asc(catalogProducts.id)]),
    ]
    const pageOf = (limit: number, offset: number, extra?: SQL) =>
      d
        .select({ p: catalogProducts, brand: brandSummary, total: sql<number>`count(*) over ()`.mapWith(Number) })
        .from(catalogProducts)
        .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
        .where(and(...where, extra))
        .orderBy(...order)
        .limit(limit)
        .offset(offset)
    /** A page in the order of the person's likes: the first FOR_YOU_POOL pieces of `order` are put in theirs, the rest follow as they are. */
    const likedPage = async () => {
      const pool = await d
        .select({ id: catalogProducts.id, brandId: catalogProducts.brandId, category: catalogProducts.categorySlug, priceMinor: catalogProducts.priceMinor, currency: catalogProducts.currency, fresh: freshScoreSql(fresh!).mapWith(Number), buyable: buyableNowSql(brandForSaleSql()), total: sql<number>`count(*) over ()`.mapWith(Number) })
        .from(catalogProducts)
        .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
        .where(and(...where))
        .orderBy(...order)
        .limit(FOR_YOU_POOL)
      const pieces: RankPiece[] = pool.map((r) => ({ id: r.id, brandId: r.brandId, category: r.category, band: priceBand(r.priceMinor, r.currency), fresh: r.fresh, buyable: r.buyable }))
      const ids = rankForYou(pieces, { interests: plainPicks.interests, follows: plainPicks.brandIds, likes: likes! }, fresh!.seed).slice(q.offset, q.offset + q.limit)
      const at = new Map(ids.map((id, i) => [id, i]))
      const ranked = ids.length ? (await pageOf(ids.length, 0, inArray(catalogProducts.id, ids))).sort((a, b) => at.get(a.p.id)! - at.get(b.p.id)!) : []
      const from = Math.max(q.offset, FOR_YOU_POOL)
      const rest = q.offset + q.limit - from
      const tail = rest > 0 && pool.length === FOR_YOU_POOL ? await pageOf(rest, from) : []
      return [...ranked, ...tail].map((r) => ({ ...r, total: pool[0]?.total ?? 0 }))
    }
    const [found, range] = await Promise.all([
      likes ? likedPage() : pageOf(q.limit, q.offset),
      opts.priceRange && !q.ids?.length
        ? d
            .select({ currency: catalogProducts.currency, lo: sql<number | null>`min(${catalogProducts.priceMinor})`.mapWith(Number), hi: sql<number | null>`max(${catalogProducts.priceMinor})`.mapWith(Number) })
            .from(catalogProducts)
            .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
            .where(facetWhere)
            .groupBy(catalogProducts.currency)
        : Promise.resolve(null),
    ])
    const rows = gone.length ? found.filter((r) => !gone.includes(r.p.id)) : found
    // Past the last page the window count is gone with the rows: count again so `total` stays true.
    const total = found[0]?.total ?? (q.offset > 0 ? await countWhere(d, and(...where)) : 0)
    const kids = await loadChildren(
      d,
      rows.map((r) => r.p.id),
    )
    return {
      products: rows.map((r) => ({ ...toPublicProduct(r.p, kids), brand: r.brand })),
      total,
      nextOffset: q.offset + found.length < total ? q.offset + found.length : null,
      ...(opts.priceRange ? { priceRange: range ? priceRangeFacet(range, cur) : null } : {}),
    }
  }
  if (fresh && (seed !== undefined || picks || likes || hidden.length || gone.length)) return load()
  return memo(`catalog:list:${opts.priceRange ? "r:" : ""}${fresh ? `fresh:${fresh.day}:` : ""}${JSON.stringify(q)}`, TTL, load)
}

async function countWhere(d: Awaited<ReturnType<typeof db>>, where: SQL | undefined) {
  const [row] = await d.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(catalogProducts).innerJoin(brands, eq(brands.id, catalogProducts.brandId)).where(where)
  return row?.n ?? 0
}

/** One public product by slug or id; 404 for anything not public. */
export async function publicProduct(slugOrId: string) {
  await requestScope()
  return memo(`catalog:product:${slugOrId}`, TTL, async () => {
    const d = await db()
    const [row] = await d
      .select({ p: catalogProducts, brand: brandSummary })
      .from(catalogProducts)
      .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
      .where(and(or(eq(catalogProducts.slug, slugOrId), eq(catalogProducts.id, slugOrId)), productPublicWhere()))
      .limit(1)
    if (!row) throw notFound("That piece isn't available.")
    const kids = await loadChildren(d, [row.p.id])
    return { product: { ...toPublicProduct(row.p, kids), brand: row.brand } }
  })
}

/** What an "opens soon" page may show of a brand: who it is, never what it sells. */
export type OpensSoonBrand = {
  id: string
  handle: string
  name: string
  /** The logo's public address, or null. A founding brand's logo stays private until launch (media/visibility.ts), so shoppers usually get the monogram. */
  logoSrc: string | null
  /** The logo upload, for the brand's own members (served to them with ?as=brand). */
  logoMediaId: string | null
}

/** The brand columns the visibility rule (src/lib/page-visibility.ts) and the opens-soon page need. */
const visibilityBrandCols = {
  id: brands.id,
  handle: brands.handle,
  name: brands.name,
  logoMediaId: brands.logoMediaId,
  logoPublic: sql<boolean>`exists (select 1 from media_assets lm where lm.id = ${brands.logoMediaId} and lm.visibility = 'public' and lm.moderation_status <> 'removed')`,
  founding: brands.founding,
  launchedAt: brands.launchedAt,
  unpublishedAt: brands.unpublishedAt,
  reviewStatus: brands.reviewStatus,
}
type VisibilityBrandRow = { id: string; handle: string; name: string; logoMediaId: string | null; logoPublic: boolean; founding: boolean; launchedAt: Date | null; unpublishedAt: Date | null; reviewStatus: string }
const visibilityBrand = (b: VisibilityBrandRow) => ({ founding: b.founding, launchedAt: b.launchedAt, unpublishedAt: b.unpublishedAt, reviewStatus: b.reviewStatus, sample: refusedSampleBrand(b.id), demoSample: demoSampleBrand(b.id) })
const toOpensSoonBrand = (b: VisibilityBrandRow): OpensSoonBrand => ({
  id: b.id,
  handle: b.handle,
  name: b.name,
  logoSrc: b.logoMediaId && b.logoPublic ? mediaSrc(b.logoMediaId) : null,
  logoMediaId: b.logoMediaId,
})

/**
 * A product that is ready (published, moderation ok) but whose founding brand hasn't opened its
 * shop yet (page-visibility.ts "opens-soon"), or null. Only the brand and the product's id, slug
 * and title come back: the page shows the brand, never the piece's photos, price or details.
 */
export async function opensSoonProduct(slugOrId: string): Promise<{ brand: OpensSoonBrand; product: { id: string; slug: string; title: string } } | null> {
  await requestScope()
  return memo(`catalog:opens-soon:product:${slugOrId}`, TTL, async () => {
    const d = await db()
    const [row] = await d
      .select({ id: catalogProducts.id, slug: catalogProducts.slug, title: catalogProducts.title, status: catalogProducts.status, publishAt: catalogProducts.publishAt, moderationStatus: catalogProducts.moderationStatus, brand: visibilityBrandCols })
      .from(catalogProducts)
      .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
      .where(or(eq(catalogProducts.slug, slugOrId), eq(catalogProducts.id, slugOrId)))
      .limit(1)
    if (!row || productPageVisibility(row, visibilityBrand(row.brand)) !== "opens-soon") return null
    return { brand: toOpensSoonBrand(row.brand), product: { id: row.id, slug: row.slug, title: row.title } }
  })
}

/** A founding brand that hasn't opened its shop yet (page-visibility.ts "opens-soon"), or null. */
export async function opensSoonBrand(handleOrId: string): Promise<OpensSoonBrand | null> {
  await requestScope()
  return memo(`catalog:opens-soon:brand:${handleOrId}`, TTL, async () => {
    const d = await db()
    const [row] = await d
      .select(visibilityBrandCols)
      .from(brands)
      .where(or(eq(brands.handle, handleOrId), eq(brands.id, handleOrId)))
      .limit(1)
    if (!row || brandPageVisibility(visibilityBrand(row)) !== "opens-soon") return null
    return toOpensSoonBrand(row)
  })
}

/**
 * The owner's preview of an opens-soon product: the same shape as publicProduct, for the brand
 * `brandId` only (the caller has checked the viewer is that brand's member). Not memoised: it is
 * never served to a shopper. Null unless it is that brand's opens-soon product.
 */
export async function memberPreviewProduct(slugOrId: string, brandId: string) {
  await requestScope()
  const d = await db()
  const [row] = await d
    .select({ p: catalogProducts, brand: brandSummary, vis: visibilityBrandCols })
    .from(catalogProducts)
    .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
    .where(and(or(eq(catalogProducts.slug, slugOrId), eq(catalogProducts.id, slugOrId)), eq(catalogProducts.brandId, brandId)))
    .limit(1)
  if (!row || productPageVisibility(row.p, visibilityBrand(row.vis)) !== "opens-soon") return null
  const kids = await loadChildren(d, [row.p.id])
  const dto = toPublicProduct(row.p, kids)
  // Its photos are private until the shop opens: the member reads them as the brand.
  const images = dto.images.map((image) => (image.mediaId ? { ...image, src: mediaSrc(image.mediaId, "brand") } : image))
  // Its logo is private until then too: the member reads it as the brand as well.
  const brand = { ...row.brand, logoSrc: row.vis.logoMediaId ? mediaSrc(row.vis.logoMediaId, "brand") : null }
  return { product: { ...dto, images, brand } }
}

export async function publicCategories() {
  await requestScope()
  return memo("catalog:categories", 5 * 60_000, async () => {
    const d = await db()
    const rows = await d.select().from(catalogCategories).orderBy(asc(catalogCategories.position))
    const counts = await d
      .select({ slug: catalogProducts.categorySlug, n: sql<number>`count(*)`.mapWith(Number), brands: sql<number>`count(distinct ${catalogProducts.brandId})`.mapWith(Number) })
      .from(catalogProducts)
      .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
      .where(productPublicWhere())
      .groupBy(catalogProducts.categorySlug)
    const n = new Map(counts.map((c) => [c.slug, c]))
    return { categories: rows.map((c) => ({ slug: c.slug, name: c.name, description: c.description, imagePath: c.imagePath, subcategories: c.subcategories, productCount: n.get(c.slug)?.n ?? 0, brandCount: n.get(c.slug)?.brands ?? 0 })) }
  })
}

/** Brand columns that never leave the server on a public read. */
const PRIVATE_BRAND_FIELDS = ["createdBy", "creationKey", "claimedBy", "sellerAgreementVersion", "sellerAgreementAcceptedAt"] as const

async function listedBrandByHandle(handleOrId: string) {
  const d = await db()
  const [b] = await d
    .select()
    .from(brands)
    .where(and(or(eq(brands.handle, handleOrId), eq(brands.id, handleOrId)), brandListedSql()))
    .limit(1)
  if (!b) return null
  const [sale] = await d.select({ forSale: sql<boolean>`${brandForSaleSql()}`, logo: publicLogoIdSql(brands.logoMediaId) }).from(brands).where(eq(brands.id, b.id)).limit(1)
  // Only public fields: never who created or claimed it, its idempotency key or agreement details.
  const pub: Partial<typeof b> = { ...b }
  for (const k of PRIVATE_BRAND_FIELDS) delete pub[k]
  // The logo only while it is public media (media/brand-logo.ts), else the initials.
  return { ...(pub as Omit<typeof b, (typeof PRIVATE_BRAND_FIELDS)[number]>), forSale: !!sale?.forSale, logoSrc: brandLogoSrc(sale?.logo) }
}

/** A brand's published collections (with product ids that are public, or that pass `productWhere`). */
async function publicCollectionsOf(brandId: string, productWhere: SQL | undefined = productPublicWhere()) {
  const d = await db()
  const cols = await d
    .select()
    .from(catalogCollections)
    .where(and(eq(catalogCollections.brandId, brandId), eq(catalogCollections.status, "published")))
    .orderBy(asc(catalogCollections.position), asc(catalogCollections.name))
  if (!cols.length) return []
  const links = await d
    .select({ collectionId: catalogCollectionProducts.collectionId, productId: catalogCollectionProducts.productId })
    .from(catalogCollectionProducts)
    .innerJoin(catalogProducts, eq(catalogProducts.id, catalogCollectionProducts.productId))
    .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
    .where(
      and(
        inArray(
          catalogCollectionProducts.collectionId,
          cols.map((c) => c.id),
        ),
        productWhere,
      ),
    )
    .orderBy(asc(catalogCollectionProducts.position))
  return cols.map((c) => ({
    id: c.id,
    handle: c.handle,
    name: c.name,
    description: c.description,
    imageSrc: c.imageMediaId ? `/api/media/${encodeURIComponent(c.imageMediaId)}` : c.imagePath,
    imageMediaId: c.imageMediaId,
    productIds: links.filter((l) => l.collectionId === c.id).map((l) => l.productId),
  }))
}

export async function publicCollection(brandHandle: string, collection: string) {
  await requestScope()
  return memo(`catalog:collection:${brandHandle}:${collection}`, TTL, async () => {
    const b = await listedBrandByHandle(brandHandle)
    if (!b) throw notFound("That brand isn't on Yard.")
    const c = (await publicCollectionsOf(b.id)).find((x) => x.id === collection || x.handle === collection)
    if (!c) throw notFound("That collection isn't available.")
    // A shop with its own colours: its collection pages wear them too, so its storefront comes along.
    const storefront = await liveStorefrontOf(b.id)
    return { collection: c, brand: { id: b.id, handle: b.handle, name: b.name }, ...(storefront?.config.colours ? { storefront } : {}) }
  })
}

/**
 * A saved config as shoppers get it: `colours` only when the shop has a valid pair, with the
 * `palette` worked out from it (never stored, so apps draw today's rules). Without one the config
 * is exactly what it was before shops had colours.
 */
function withPalette(saved: Record<string, unknown>): Record<string, unknown> {
  const { colours: savedColours, palette: _never, ...config } = saved
  void _never
  const colours = parseShopColours(savedColours)
  return colours ? { ...config, colours, palette: resolveShopPalette(colours) } : config
}

/** A brand's live storefront version as shoppers get it, or null before its first publish. */
async function liveStorefrontOf(brandId: string) {
  const d = await db()
  const [v] = await d.select().from(storefrontVersions).where(eq(storefrontVersions.brandId, brandId)).orderBy(desc(storefrontVersions.version)).limit(1)
  if (!v) return null
  const config = withPalette(v.config)
  // Drop section product ids that aren't public any more (hidden, unpublished) at read time.
  if (Array.isArray(config.sections)) {
    const ids = new Set<string>()
    for (const s of config.sections as { productIds?: string[] }[]) for (const id of s.productIds ?? []) ids.add(id)
    if (ids.size) {
      const visible = await d
        .select({ id: catalogProducts.id })
        .from(catalogProducts)
        .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
        .where(and(inArray(catalogProducts.id, [...ids]), eq(catalogProducts.brandId, brandId), productPublicWhere()))
      const ok = new Set(visible.map((r) => r.id))
      config.sections = (config.sections as { productIds?: string[] }[]).map((s) => (s.productIds ? { ...s, productIds: s.productIds.filter((id) => ok.has(id)) } : s))
    }
  }
  return { version: v.version, publishedAt: v.publishedAt.toISOString(), config }
}

/** The colours a brand's product pages wear: its live shop's palette, or null for the classic black shop. */
export async function publicShopPalette(brandId: string): Promise<ShopPalette | null> {
  await requestScope()
  return memo(`catalog:palette:${brandId}`, TTL, async () => {
    const d = await db()
    const [v] = await d
      .select({ colours: sql<unknown>`${storefrontVersions.config} -> 'colours'` })
      .from(storefrontVersions)
      .where(eq(storefrontVersions.brandId, brandId))
      .orderBy(desc(storefrontVersions.version))
      .limit(1)
    const colours = parseShopColours(v?.colours)
    return colours ? resolveShopPalette(colours) : null
  })
}

/** The live storefront: the latest published version, its brand (with its follower count) and published collections. */
export async function publicStorefront(handle: string) {
  await requestScope()
  const page = await memo(`catalog:storefront:${handle}`, TTL, async () => {
    const b = await listedBrandByHandle(handle)
    if (!b) throw notFound("That brand isn't on Yard.")
    return {
      brand: { ...b, joinedAt: b.joinedAt },
      storefront: await liveStorefrontOf(b.id),
      collections: await publicCollectionsOf(b.id),
    }
  })
  return { ...page, brand: { ...page.brand, followers: await publicFollowerCount(page.brand.id) } }
}

/** Live price and availability for a cart or PDP (not memoised: availability must be current). */
export async function publicVariants(ids: string[]) {
  await requestScope()
  return { variants: await getSellableVariants(ids) }
}

/**
 * GET /api/catalog/brands: listed brands from the server (brandListedSql: not restricted or
 * suspended, founding brands once launched, and never a sample brand in production). Paged by
 * offset (rule 7); memoised 30 s under catalog:, so cost follows time, not traffic.
 */
export async function listPublicBrands(q: PublicBrandsQuery): Promise<PublicBrandsPage> {
  await requestScope()
  return memo(`catalog:brands:${JSON.stringify(q)}`, TTL, async () => {
    const d = await db()
    const where: (SQL | undefined)[] = [brandListedSql()]
    if (q.q) {
      const like = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      where.push(or(sql`${brands.name} ilike ${like}`, sql`${brands.handle} ilike ${like}`, sql`${brands.city} ilike ${like}`))
    }
    if (q.category) where.push(sql`${q.category} = any(${brands.categories})`)
    if (q.country) where.push(eq(brands.country, q.country))
    if (q.founding) where.push(eq(brands.founding, q.founding === "1"))
    if (q.exclude) where.push(sql`${brands.id} <> ${q.exclude} and ${brands.handle} <> ${q.exclude}`)
    const listedAt = sql<string | null>`coalesce(${brands.launchedAt}, ${brands.joinedAt}::timestamptz)`
    const order = q.sort === "new" ? [desc(listedAt), asc(brands.id)] : [asc(sql`lower(${brands.name})`), asc(brands.id)]
    const rows = await d
      .select({
        id: brands.id,
        handle: brands.handle,
        name: brands.name,
        city: brands.city,
        country: brands.country,
        categories: brands.categories,
        story: brands.story,
        logo: publicLogoIdSql(brands.logoMediaId),
        verified: brands.verified,
        founding: brands.founding,
        foundingBadge: brands.foundingBadge,
        forSale: sql<boolean>`${brandForSaleSql()}`,
        listedAt: sql<Date | string | null>`${listedAt}`,
        // Qualified by hand (see founding.ts listFoundingBrandsForHome).
        cover: sql<string | null>`(select sv.config ->> 'coverMediaId' from catalog_storefront_versions sv where sv.brand_id = "brands"."id" order by sv.version desc limit 1)`,
        total: sql<number>`count(*) over ()`.mapWith(Number),
      })
      .from(brands)
      .where(and(...where))
      .orderBy(...order)
      .limit(q.limit)
      .offset(q.offset)
    const total = rows[0]?.total ?? 0
    const list: PublicBrandCard[] = rows.map((r) => ({
      id: r.id,
      handle: r.handle,
      name: r.name,
      city: r.city,
      country: r.country,
      categories: r.categories,
      story: r.story ? (r.story.length > 160 ? `${r.story.slice(0, 157).trimEnd()}…` : r.story) : null,
      logoSrc: brandLogoSrc(r.logo),
      coverSrc: r.cover ? `/api/media/${encodeURIComponent(r.cover)}` : null,
      verified: r.verified,
      founding: r.founding,
      foundingBadge: r.foundingBadge,
      forSale: !!r.forSale,
      listedAt: r.listedAt ? new Date(r.listedAt).toISOString() : null,
    }))
    return { brands: list, total, nextOffset: q.offset + rows.length < total ? q.offset + rows.length : null }
  })
}


/** A brand's own live-ready products: published (or scheduled and due) and not hidden by moderation. No launch check. */
function ownProductWhere(now = new Date()) {
  return and(or(eq(catalogProducts.status, "published"), and(eq(catalogProducts.status, "scheduled"), lte(catalogProducts.publishAt, now))), eq(catalogProducts.moderationStatus, "ok"))
}

/**
 * GET /api/studio/storefront/context: what the Studio storefront editor needs about the session's
 * OWN brand: the same shape as the public storefront plus its publishable products. Unlike the
 * public reads it has no "launched" check, so a founding brand's storefront can be edited (and
 * first published) before the brand is public. Never memoised: the editor must see fresh data.
 */
export async function ownStorefrontContext(brandId: string) {
  const d = await db()
  const [b] = await d.select().from(brands).where(eq(brands.id, brandId)).limit(1)
  if (!b) throw notFound("That brand isn't on Yard.")
  const [sale] = await d.select({ forSale: sql<boolean>`${brandForSaleSql()}` }).from(brands).where(eq(brands.id, b.id)).limit(1)
  const pub: Partial<typeof b> = { ...b }
  for (const k of PRIVATE_BRAND_FIELDS) delete pub[k]
  const brand = { ...(pub as Omit<typeof b, (typeof PRIVATE_BRAND_FIELDS)[number]>), forSale: !!sale?.forSale, logoSrc: b.logoMediaId ? `/api/media/${encodeURIComponent(b.logoMediaId)}?as=brand` : null }
  const [v] = await d.select().from(storefrontVersions).where(eq(storefrontVersions.brandId, b.id)).orderBy(desc(storefrontVersions.version)).limit(1)
  const rows = await d
    .select({ p: catalogProducts, brand: brandSummary })
    .from(catalogProducts)
    .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
    .where(and(eq(catalogProducts.brandId, b.id), ownProductWhere()))
    .orderBy(desc(sql`coalesce(${catalogProducts.publishedAt}, ${catalogProducts.createdAt})`), asc(catalogProducts.id))
    .limit(2000)
  const kids = await loadChildren(
    d,
    rows.map((r) => r.p.id),
  )
  return {
    published: {
      brand: { ...brand, joinedAt: brand.joinedAt, followers: await followerCount(b.id) },
      storefront: v ? { version: v.version, publishedAt: v.publishedAt.toISOString(), config: { ...v.config } } : null,
      collections: await publicCollectionsOf(b.id, ownProductWhere()),
    },
    products: rows.map((r) => ({ ...toPublicProduct(r.p, kids), brand: r.brand })),
  }
}
