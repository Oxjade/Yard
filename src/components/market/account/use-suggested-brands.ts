"use client"

import { useEffect, useState } from "react"
import { fetchPublicBrands, type PublicBrandCard } from "@/lib/api/public-brands"
import type { CategorySlug } from "@/lib/data/types"

/** Listed brands to suggest: the newest in the shopper's first three categories, then the newest on Yard. null while loading, [] when they can't be read. */
export function useSuggestedBrands(on: boolean, categories: CategorySlug[], count = 6) {
  const [list, setList] = useState<PublicBrandCard[] | null>(null)
  const key = categories.join(",")
  useEffect(() => {
    if (!on) return
    let live = true
    ;(async () => {
      const out: PublicBrandCard[] = []
      const add = (brands: PublicBrandCard[]) => {
        for (const b of brands) if (out.length < count && !out.some((x) => x.id === b.id)) out.push(b)
      }
      for (const category of key ? key.split(",").slice(0, 3) : []) add((await fetchPublicBrands({ category, sort: "new", limit: 6 })).brands)
      if (out.length < count) add((await fetchPublicBrands({ sort: "new", limit: 12 })).brands)
      if (live) setList(out)
    })().catch(() => {
      if (live) setList([])
    })
    return () => {
      live = false
    }
  }, [on, key, count])
  return list
}
