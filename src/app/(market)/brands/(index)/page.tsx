import type { Metadata } from "next"
import { Suspense } from "react"
import { connection } from "next/server"
import { BrandDirectory, BrandDirectoryFallback } from "@/components/market/brands/directory"
import { BrandSections } from "@/components/market/brands/brand-sections"
import { BrandsJoining } from "@/components/market/brands/brands-joining"
import { LiveBrandDirectory } from "@/components/market/brands/live-brand-directory"
import { JsonLd } from "@/components/seo/json-ld"
import { brands } from "@/lib/data"
import type { PublicBrandCard, PublicBrandsPage } from "@/lib/api/public-brands"
import { brandListEntries, breadcrumbJsonLd, collectionPageJsonLd } from "@/lib/seo/json-ld"
import { publicOrigin } from "@/lib/seo/url"
import { listPublicBrands } from "@/server/catalog/public"
import { getEnv } from "@/server/env"
import { log } from "@/server/log"

const description = "Brands and trusted stores on Yard, Nigeria's marketplace. Buy anything, sell anything: search by name or category and follow the ones you like."

export const metadata: Metadata = {
  title: "Brands",
  description,
  alternates: { canonical: "/brands" },
}

const defaultBlurb = "Independent brands and trusted stores, each with its own storefront."

/**
 * The page's one h1 sits in the static shell. Only the blurb (which counts the brands) streams in:
 * a Suspense fallback holding a second copy of the header would leave two h1s in the HTML until
 * the stream swaps it.
 */
const header = (blurb: React.ReactNode) => (
  <header className="grid gap-5 lg:grid-cols-[1fr_minmax(0,26rem)] lg:items-end lg:gap-12">
    <h1 className="font-display text-display-lg text-ink">Brands</h1>
    <p className="max-w-xl text-pretty text-[0.9375rem] leading-relaxed text-ink-2 lg:pb-1">{blurb}</p>
  </header>
)

/** The first page of the directory (memoised per query by listPublicBrands, so the blurb and the list share one read). */
const firstPage = () => listPublicBrands({ sort: "name", limit: 24, offset: 0 })

/** Every listed brand, A to Z, for the structured data (pages of 60, at most 600). */
async function allPublicBrands(): Promise<PublicBrandCard[]> {
  const out: PublicBrandCard[] = []
  for (let offset: number | null = 0, n = 0; offset !== null && n < 10; n++) {
    const page = await listPublicBrands({ sort: "name", limit: 60, offset })
    out.push(...page.brands)
    offset = page.nextOffset
  }
  return out
}

/**
 * Structured data: /brands as a CollectionPage whose ItemList is every public storefront (URL,
 * name, logo when there is one), plus Home > Brands. Production lists the server's brands only;
 * demo lists the sample brands. Read at request time behind Suspense, so the shell stays static.
 */
async function BrandsJsonLd() {
  await connection()
  let list: { name: string; handle: string; logoSrc?: string | null }[] = []
  if (getEnv().seedDemo) list = brands.map((b) => ({ name: b.name, handle: b.handle, logoSrc: b.logoSrc ?? null }))
  else {
    try {
      list = await allPublicBrands()
    } catch (e) {
      log.error("[yard] /brands structured data: brand read failed", e)
      return null
    }
  }
  const base = publicOrigin()
  return (
    <JsonLd
      nodes={[
        collectionPageJsonLd(base, { name: "Brands", description, path: "/brands", entries: brandListEntries(list) }),
        breadcrumbJsonLd(base, [
          { name: "Home", path: "/" },
          { name: "Brands", path: "/brands" },
        ]),
      ]}
    />
  )
}

export default function BrandsPage() {
  // Production (no demo seed): only listed brands from the server, never the sample brands.
  // Demo and development keep the sample directory exactly as before.
  if (!getEnv().seedDemo) {
    return (
      <div className="mx-auto max-w-page px-4 pt-28 md:px-8 md:pt-32">
        <Suspense fallback={null}>
          <BrandsJsonLd />
        </Suspense>
        {header(
          <Suspense fallback={defaultBlurb}>
            <LiveBlurb />
          </Suspense>,
        )}
        <Suspense fallback={null}>
          <LiveBrands />
        </Suspense>
      </div>
    )
  }

  const countryCount = new Set(brands.map((b) => b.country)).size
  const sections = <BrandSections />

  return (
    <div className="mx-auto max-w-page px-4 pt-28 md:px-8 md:pt-32">
      <Suspense fallback={null}>
        <BrandsJsonLd />
      </Suspense>
      {header(
        <>
          {brands.length} brands and stores from {countryCount} countries, each with its own storefront. Follow the ones you like and their new pieces, drops and stories come to you.
        </>,
      )}

      {/* The URL holds the filters, so the directory reads it inside Suspense. The fallback is the unfiltered page. */}
      <Suspense fallback={<BrandDirectoryFallback>{sections}</BrandDirectoryFallback>}>
        <BrandDirectory>{sections}</BrandDirectory>
      </Suspense>
    </div>
  )
}

async function readFirstPage(): Promise<PublicBrandsPage | null> {
  await connection()
  try {
    return await firstPage()
  } catch {
    return null
  }
}

/** The header's line, with the count from the database (request time). */
async function LiveBlurb() {
  const initial = await readFirstPage()
  if (!initial) return defaultBlurb
  const countries = new Set(initial.brands.map((b) => b.country)).size
  return initial.total === 0
    ? "Independent brands and trusted stores, each with its own storefront. The first ones are opening soon."
    : initial.total === 1
      ? "One independent studio with its own storefront so far. Follow it and its new pieces, drops and stories come to you."
      : `${initial.total} brands and stores${initial.nextOffset === null && countries > 1 ? ` from ${countries} countries` : ""}, each with its own storefront. Follow the ones you like and their new pieces, drops and stories come to you.`
}

/** The server's brand list (request time). */
async function LiveBrands() {
  const initial = await readFirstPage()
  if (!initial) return <BrandsJoining className="mt-10 md:mt-14" title="Brands couldn't be loaded right now" />
  return <LiveBrandDirectory initial={initial} />
}
