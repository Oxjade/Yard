"use client"

import { useEffect, useState } from "react"
import { suggestBrands, type PublicBrandCard } from "@/lib/api/public-brands"
import type { CategorySlug } from "@/lib/data/types"

/**
 * Listed brands to suggest (suggestBrands). null while loading, [] when they can't be read. `skip`
 * is the brands already followed, as they were when the page opened: a list that changed with every
 * follow would move the row under the shopper.
 */
export function useSuggestedBrands(on: boolean, categories: CategorySlug[], count = 6, skip: string[] = []) {
  const [list, setList] = useState<PublicBrandCard[] | null>(null)
  const key = categories.join(",")
  const skipKey = skip.join(",")
  useEffect(() => {
    if (!on) return
    let live = true
    suggestBrands(key.split(",").filter(Boolean), skipKey.split(",").filter(Boolean), count)
      .then((brands) => {
        if (live) setList(brands)
      })
      .catch(() => {
        if (live) setList([])
      })
    return () => {
      live = false
    }
  }, [on, key, skipKey, count])
  return list
}
