import Link from "next/link"
import type { ProductFact } from "@/lib/seo/page-copy"

/**
 * "About this piece on Yard": the piece's facts (brand, category, price, availability, where it
 * ships from, delivery, returns) as a plain list, server-rendered so the page holds Yard's own text
 * beside the brand's description, which stays exactly as the brand wrote it. Facts come from
 * productFacts (src/lib/seo/page-copy.ts); a fact Yard doesn't know is left out.
 */
export function ProductFacts({ facts }: { facts: ProductFact[] }) {
  if (!facts.length) return null
  return (
    <section aria-labelledby="piece-facts-title" className="mt-24 max-w-3xl md:mt-32">
      <h2 id="piece-facts-title" className="text-sm text-ink">
        About this piece on Yard
      </h2>
      <dl className="mt-3 grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] border-t border-line-soft text-sm">
        {facts.map((f) => (
          <div key={f.label} className="col-span-2 grid grid-cols-subgrid border-b border-line-soft py-3">
            <dt className="text-ink-3">{f.label}</dt>
            <dd className="min-w-0 text-pretty text-ink-2">
              {f.href ? (
                <Link href={f.href} className="underline decoration-line underline-offset-4 transition-colors hover:text-ink">
                  {f.value}
                </Link>
              ) : (
                f.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
