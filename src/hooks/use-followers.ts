"use client"

import { useEffect, useState } from "react"
import { useFollowerCounts } from "@/lib/stores/saved"

/** A brand's follower count: the page's own, then the server's answer once the shopper follows or unfollows here. */
export function useFollowers(brandId: string, initial: number) {
  const [answered, setAnswered] = useState<number | null>(null)
  useEffect(
    () =>
      useFollowerCounts.subscribe((now, before) => {
        if (now[brandId] !== before[brandId]) setAnswered(now[brandId] ?? null)
      }),
    [brandId],
  )
  return answered ?? initial
}
