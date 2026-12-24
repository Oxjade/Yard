import { watchedFetch } from "@/components/quality/report-quality"

/**
 * GET /api/catalog/brands: the listed brands on the server (never the bundled sample brands), the
 * one brand list production pages read (/brands, "Brands in …", "Brands like this", the Following
 * suggestions, the welcome flow). Pure types and a fetcher, safe on both sides.
 */
export type PublicBrandCard = {
  id: string
  handle: string
  name: string
  city: string
  country: string
  categories: string[]
  /** About 160 characters of the story, or null. */
  story: string | null
  logoSrc: string | null
  coverSrc: string | null
  verified: boolean
  founding: boolean
  foundingBadge: boolean
  /** False while a founding brand isn't selling yet ("Opening soon"). */
  forSale: boolean
  /** When the brand went public (founding: storefront launch; others: joined). */
  listedAt: string | null
}

export type PublicBrandsPage = { brands: PublicBrandCard[]; total: number; nextOffset: number | null }

export type PublicBrandsParams = { q?: string; category?: string; country?: string; founding?: "1" | "0"; exclude?: string; sort?: "name" | "new"; limit?: number; offset?: number }

export async function fetchPublicBrands(params: PublicBrandsParams = {}, init?: RequestInit): Promise<PublicBrandsPage> {
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") query.set(k, String(v))
  const res = await watchedFetch(`/api/catalog/brands?${query}`, { credentials: "same-origin", ...init })
  if (!res.ok) throw new Error("Brands couldn't be loaded.")
  return (await res.json()) as PublicBrandsPage
}

/** The sizes a suggestion asks for: few enough that people who follow different numbers of brands share an answer. The last is the most the server gives. */
const SUGGEST_SIZES = [6, 12, 24, 60]

/**
 * Listed brands to suggest to a shopper, `count` at most: the newest in their first three
 * categories, then the newest on Yard, never one of `skip` (the brands they follow). It asks for as
 * many more as they follow, so their own brands can't use an answer up.
 */
export async function suggestBrands(categories: string[], skip: string[], count: number, page: (q: PublicBrandsParams) => Promise<PublicBrandsPage> = fetchPublicBrands): Promise<PublicBrandCard[]> {
  const out: PublicBrandCard[] = []
  const seen = new Set(skip)
  const add = async (category: string | undefined, most: number) => {
    if (out.length >= count) return
    const limit = SUGGEST_SIZES.find((n) => n >= most + skip.length) ?? SUGGEST_SIZES.at(-1)
    const { brands } = await page({ category, sort: "new", limit })
    for (const b of brands.filter((x) => !seen.has(x.id)).slice(0, Math.min(most, count - out.length))) {
      seen.add(b.id)
      out.push(b)
    }
  }
  for (const category of categories.slice(0, 3)) await add(category, 6)
  await add(undefined, 12)
  return out
}

/** Two letters for a brand without a logo. */
export const brandMonogram = (name: string) => name.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase() || "Y"
