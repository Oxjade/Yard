import { api } from "@/lib/api/client"
import type { CountryCode, CurrencyCode } from "@/config/markets"
import type { Brand, BrandMark, Collection, Drop, ImageAsset, Product, ShopColourPair, StorefrontAccent, StorefrontConfig } from "@/lib/data/types"
import { toCatalogProduct, type PublicCatalogProduct } from "@/lib/api/catalog-products"
import type { ShopLook, ShopPalette } from "@/lib/storefront/colours"

export type StorefrontConfigDto = StorefrontConfig & {
  coverMediaId?: string | null
  coverAlt?: string | null
  coverPath?: string | null
  mark?: BrandMark
  social?: Brand["social"]
  /** Public reads only, with `colours`: worked out by the server for the apps, never saved (the mappers below drop it). */
  palette?: ShopPalette
}

export type StorefrontDraftDto = {
  config: StorefrontConfigDto
  revision: number
  baseVersion: number
  updatedAt: string
  updatedBy: string
  behindLive: boolean
}

export type StorefrontVersionDto = {
  version: number
  config: StorefrontConfigDto
  publishedAt: string
  note: string | null
  publishedBy?: string
}

export type StudioStorefrontDto = {
  draft: StorefrontDraftDto
  live: { version: number; config: StorefrontConfigDto; publishedAt: string } | null
  versions: Omit<StorefrontVersionDto, "config" | "publishedBy">[]
  underReview: boolean
}

export type StorefrontVersionResponse = StorefrontVersionDto

export type PublicStorefrontDto = {
  brand: {
    id: string
    handle: string
    name: string
    city: string
    citySlug: string
    country: string
    currency: string
    categories: string[]
    verified: boolean
    reviewStatus: string
    joinedAt: string | null
    followersBase: number
    /** The public count: the baseline plus real follows. */
    followers?: number
    timeZone: string
    foundingBadge?: boolean
    forSale?: boolean
    logoSrc?: string | null
  }
  storefront: { version: number; publishedAt: string; config: StorefrontConfigDto } | null
  collections: {
    id: string
    handle: string
    name: string
    description: string
    imageSrc: string | null
    imageMediaId: string | null
    productIds: string[]
  }[]
}

type PublicDropDto = {
  id: string
  slug: string
  brand: { id: string; handle: string | null; name: string | null }
  name: string
  description: string
  image: string | null
  access: string
  startsAt: string
  endsAt: string
  totalUnits: number
  limitPerCustomer: number
  productIds: string[]
  sponsored: boolean
}

export type StorefrontEditorContext = {
  studio: StudioStorefrontDto
  published: PublicStorefrontDto
  products: Product[]
  collections: Collection[]
  drops: Drop[]
}

export function storefrontConfigFromDto(dto: StorefrontConfigDto | null): StorefrontConfig {
  if (!dto) {
    return {
      template: "editorial",
      accent: "ink",
      typePreset: "grotesk",
      intro: "",
      sections: [],
    }
  }
  const { coverMediaId: _mediaId, coverAlt: _alt, coverPath: _path, mark: _mark, social: _social, palette: _palette, ...config } = dto
  void _palette
  return config
}

export function storefrontDropsFromApi(items: PublicDropDto[], products: Product[]): Drop[] {
  const productsById = new Map(products.map((product) => [product.id, product]))
  return items.map((drop) => {
    const fallbackImage = drop.productIds.flatMap((id) => productsById.get(id)?.images ?? [])[0]
    const imageSrc = drop.image
      ? drop.image.startsWith("/media/")
        ? drop.image
        : `/api/media/${encodeURIComponent(drop.image)}`
      : fallbackImage?.src ?? "/media/missing.svg"
    const access: Drop["access"] = drop.access === "draw" ? "draw" : drop.access === "early_access" ? "early-access" : "first-come"
    return {
      id: drop.id,
      slug: drop.slug,
      brandId: drop.brand.id,
      name: drop.name,
      description: drop.description,
      image: { src: imageSrc, alt: drop.name, width: 1200, height: 900 },
      productIds: drop.productIds,
      releaseOffsetHours: (Date.parse(drop.startsAt) - Date.now()) / 3_600_000,
      durationHours: Math.max(1, (Date.parse(drop.endsAt) - Date.parse(drop.startsAt)) / 3_600_000),
      access,
      limitPerCustomer: drop.limitPerCustomer,
      totalUnits: drop.totalUnits,
      unitsLeft: drop.totalUnits,
      sponsored: drop.sponsored,
    }
  })
}

export function getStudioStorefront(signal?: AbortSignal) {
  return api<StudioStorefrontDto>("/api/studio/storefront", { signal })
}

/** A document without `colours` is the classic shop, and says so: left out, the server keeps the colours the draft has. */
export function saveStudioStorefrontDraft(config: StorefrontConfigDto, baseRevision: number, options?: { signal?: AbortSignal; keepalive?: boolean }) {
  return api<{ draft: StorefrontDraftDto }>("/api/studio/storefront/draft", {
    method: "PUT",
    body: { config: { ...config, colours: config.colours ?? null }, baseRevision },
    signal: options?.signal,
    keepalive: options?.keepalive,
  })
}

export function publishStudioStorefront(draftRevision: number, expectedVersion: number, signal?: AbortSignal) {
  return api<{ version: number; publishedAt: string }>("/api/studio/storefront/publish", {
    body: { draftRevision, expectedVersion },
    signal,
  })
}

/** The brand's image logo (an own storefront_cover upload), or null for the text mark. Applies at once. */
export function setStudioBrandLogo(logoMediaId: string | null) {
  return api<{ logoSrc: string | null }>("/api/studio/storefront/logo", { method: "PUT", body: { logoMediaId } })
}

/** A shop's colours with their complete palette. `colours` null is the classic black shop with its accent. */
export type ShopColoursDto = { accent: StorefrontAccent; colours: ShopColourPair | null; palette: ShopPalette }

export type StudioShopColoursDto = {
  /** The published shop's colours, or the draft's before the first publish. */
  current: ShopColoursDto
  /** Whether shoppers can see the shop now: published, and not taken down or on hold. */
  live: boolean
  looks: (ShopLook & { palette: ShopPalette })[]
}

export function getStudioShopColours(signal?: AbortSignal) {
  return api<StudioShopColoursDto>("/api/studio/storefront/colours", { signal })
}

/** The palette a pair would give (the web works it out itself with resolveShopPalette; the apps ask here). */
export function previewStudioShopColours(colours: ShopColourPair, signal?: AbortSignal) {
  return api<{ colours: ShopColourPair; palette: ShopPalette }>("/api/studio/storefront/colours/preview", { query: colours, signal })
}

/** Sets only the shop's colours, live at once when it has been published; every other draft edit stays a draft. */
export function saveStudioShopColours(accent: StorefrontAccent, colours: ShopColourPair | null) {
  return api<{ live: boolean; version: number | null; current: ShopColoursDto }>("/api/studio/storefront/colours", { method: "PUT", body: { accent, colours } })
}

export function getStudioStorefrontVersion(version: number, signal?: AbortSignal) {
  return api<StorefrontVersionResponse>(`/api/studio/storefront/versions/${version}`, { signal })
}

export function restoreStudioStorefrontVersion(version: number, baseRevision: number, signal?: AbortSignal) {
  return api<{ draft: StorefrontDraftDto }>(`/api/studio/storefront/versions/${version}/restore`, {
    body: { baseRevision },
    signal,
  })
}

export async function loadStorefrontEditorContext(handle: string, brandId: string): Promise<StorefrontEditorContext> {
  // The brand's own storefront, collections and products come from Studio's endpoint (not the public
  // catalogue), so the editor also opens for a founding brand that hasn't launched yet. `handle`
  // stays in the signature for callers; the server reads the brand from the session.
  void handle
  const [studio, own, dropPage] = await Promise.all([
    getStudioStorefront(),
    api<{ published: PublicStorefrontDto; products: PublicCatalogProduct[] }>("/api/studio/storefront/context"),
    // Drops are optional here (Yard setup can't read them, and an unlaunched brand has none public).
    api<{ items: PublicDropDto[] }>(`/api/drops?phase=all&brandId=${encodeURIComponent(brandId)}&limit=50`).catch(() => ({ items: [] as PublicDropDto[] })),
  ])
  const published = own.published
  const productRows = own.products
  const products = productRows.map(toCatalogProduct)
  const collections = published.collections.map((collection) => ({
    id: collection.id,
    brandId,
    handle: collection.handle,
    name: collection.name,
    description: collection.description,
    image: {
      src: collection.imageSrc ?? "/media/missing.svg",
      alt: collection.name,
      width: 1200,
      height: 900,
      ...(collection.imageMediaId ? { mediaId: collection.imageMediaId } : {}),
    },
    productIds: collection.productIds,
    status: "published" as const,
  }))
  const drops = storefrontDropsFromApi(dropPage.items, products)
  return { studio, published, products, collections, drops }
}

export function storefrontBrandFromApi(
  profile: PublicStorefrontDto["brand"],
  config: StorefrontConfigDto | null,
  products: Product[],
  audience: "brand" | "public" = "public",
): Brand {
  const coverSrc = config?.coverMediaId
    ? `/api/media/${encodeURIComponent(config.coverMediaId)}${audience === "brand" ? "?as=brand" : ""}`
    : config?.coverPath ?? products[0]?.images[0]?.src ?? "/media/missing.svg"
  const cover: ImageAsset = {
    src: coverSrc,
    alt: config?.coverAlt?.trim() || `${profile.name} banner`,
    width: 1600,
    height: 700,
    ...(config?.coverMediaId ? { mediaId: config.coverMediaId } : {}),
  }
  const country = profile.country as CountryCode
  const currency = profile.currency as CurrencyCode
  const joinedAt = profile.joinedAt ?? new Date().toISOString().slice(0, 10)
  return {
    id: profile.id,
    handle: profile.handle,
    name: profile.name,
    // No tagline, founding year or founder on the server profile: leave them empty (the hero hides
    // an empty tagline and a 0 founding year) rather than show made-up facts.
    tagline: "",
    description: "",
    story: [],
    mark: config?.mark ?? { text: profile.name.slice(0, 2).toUpperCase(), style: "condensed" },
    cover,
    country,
    city: profile.city,
    currency,
    categories: profile.categories as Brand["categories"],
    aesthetics: ["contemporary"],
    founded: 0,
    founder: { name: "", role: "" },
    followers: profile.followers ?? profile.followersBase,
    followerGrowth30d: 0,
    verified: profile.verified,
    joinedAt,
    social: config?.social ?? {},
    storefront: storefrontConfigFromDto(config),
    shipsFrom: country,
    processingDays: [2, 5],
    returnsDays: 14,
    foundingBadge: !!profile.foundingBadge,
    forSale: profile.forSale !== false,
    logoSrc: profile.logoSrc ?? null,
  }
}

export type StorefrontEditorConfig = StorefrontConfig & {
  cover?: ImageAsset
  logo?: { kind: "mark"; mark: BrandMark } | { kind: "image"; image: ImageAsset }
  social?: Brand["social"]
}

export function editorConfigFromDto(dto: StorefrontConfigDto, brand: Brand): StorefrontEditorConfig {
  const { coverMediaId, coverAlt, coverPath, mark, social, palette: _palette, ...base } = dto
  void _palette
  const coverSrc = coverMediaId ? `/api/media/${encodeURIComponent(coverMediaId)}?as=brand` : coverPath
  return {
    ...base,
    ...(coverSrc ? {
      cover: {
        src: coverSrc,
        alt: coverAlt?.trim() || `${brand.name} banner`,
        width: 1600,
        height: 700,
        ...(coverMediaId ? { mediaId: coverMediaId } : {}),
      },
    } : {}),
    ...(mark ? { logo: { kind: "mark" as const, mark } } : {}),
    ...(social ? { social } : {}),
  }
}

export function editorConfigToDto(config: StorefrontEditorConfig, brand: Brand): StorefrontConfigDto {
  const cover = config.cover
  const { cover: _cover, logo, social, announcement: rawAnnouncement, ...base } = config
  const coverMediaId = cover?.mediaId ?? null
  const coverPath = cover && !cover.mediaId && cover.src.startsWith("/media/") && cover.src !== brand.cover.src ? cover.src : null
  // A bar switched on but not written yet is saved as off: the server requires its text, and
  // publishing is blocked by the editor's own check until it's written or switched off.
  const text = rawAnnouncement?.text.trim() ?? ""
  const href = rawAnnouncement?.href?.trim()
  const announcement = rawAnnouncement === undefined ? undefined : text ? { text, ...(href ? { href } : {}) } : null
  return {
    ...base,
    ...(announcement !== undefined ? { announcement } : {}),
    coverMediaId,
    coverAlt: cover?.alt ?? null,
    coverPath,
    mark: logo?.kind === "mark" ? logo.mark : brand.mark,
    social: social ?? brand.social,
  }
}
