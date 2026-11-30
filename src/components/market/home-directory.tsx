import Link from "next/link"
import { connection } from "next/server"
import { countryName } from "@/lib/seo/page-copy"
import { listPublicBrands, publicCategories } from "@/server/catalog/public"
import type { PublicBrandCard } from "@/lib/api/public-brands"
import { SectionHeader } from "./section-header"

/** At most this many brands in the list (10 pages of 60); past it, "All brands" has the rest. */
const MAX_BRANDS = 600

/**
 * The home page's plain directory: every public brand storefront and every category with pieces,
 * as server-rendered links, so a crawler that lands on / reaches every store and category in one
 * hop. Reads the same memoised public lists /brands and /categories use (brandListedSql: listed,
 * launched, never a sample in production), so cost follows time, not traffic. Renders nothing when
 * both are empty or the reads fail.
 */
export async function HomeDirectory() {
  // Request time, outside the try: the prerender's bail-out must reach Next, not the catch below.
  await connection()
  let list: PublicBrandCard[] = []
  let cats: { slug: string; name: string; productCount: number }[] = []
  try {
    const [first, categories] = await Promise.all([listPublicBrands({ sort: "name", limit: 60, offset: 0 }), publicCategories()])
    list = first.brands
    for (let offset = first.nextOffset; offset !== null && list.length < MAX_BRANDS; ) {
      const page = await listPublicBrands({ sort: "name", limit: 60, offset })
      list = list.concat(page.brands)
      offset = page.nextOffset
    }
    cats = categories.categories.filter((c) => c.productCount > 0)
  } catch {
    return null
  }
  if (!list.length && !cats.length) return null
  return (
    <section aria-labelledby="directory-title" className="mt-24 md:mt-32">
      <div id="directory-title">
        <SectionHeader title="Stores on Yard" description="Every brand and trusted store selling on Yard, A to Z." href="/brands" action="All brands" />
      </div>
      {list.length ? (
        <ul className="grid grid-cols-1 gap-x-6 sm:grid-cols-2 lg:grid-cols-4">
          {list.map((b) => (
            <li key={b.id} className="min-w-0 border-t border-line-soft">
              <Link href={`/brands/${encodeURIComponent(b.handle)}`} className="flex min-h-12 min-w-0 items-baseline justify-between gap-3 py-3 text-sm transition-colors hover:text-ink">
                <span className="truncate text-ink">{b.name}</span>
                {b.city || b.country ? <span className="shrink-0 truncate text-xs text-ink-3">{b.city || countryName(b.country)}</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {cats.length ? (
        <nav aria-label="Shop by category" className="mt-10">
          <h3 className="text-sm text-ink">Shop by category</h3>
          <ul className="mt-3 flex flex-wrap gap-2">
            {cats.map((c) => (
              <li key={c.slug}>
                <Link href={`/categories/${encodeURIComponent(c.slug)}`} className="inline-flex min-h-10 items-center rounded-full border border-line px-4 text-sm text-ink-2 transition-colors hover:text-ink">
                  {c.name}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </section>
  )
}
