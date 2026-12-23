"use client"

import { createContext, useContext, useMemo, type ReactNode } from "react"
import type { ShopPalette } from "@/lib/storefront/colours"
import { DemoShopColours } from "./live-storefront"
import { ShopColours } from "./shop-colours"

export type Shop = {
  palette: ShopPalette | null
  /** Set for a sample brand in the demo, whose Studio publishes in this browser. */
  sampleId?: string
}

/** Room before Yard's footer, whose own gap is outside the shop's page colour (globals.css, "Shop colours"). */
const footerGap = "pb-24"

/** One public page of a shop in its colours; see ShopScope (shop-scope.tsx), which pages and layouts use. */
export function ShopPage({ palette, sampleId, children }: Shop & { children: ReactNode }) {
  if (sampleId)
    return (
      <DemoShopColours brandId={sampleId} palette={palette} className={footerGap}>
        {children}
      </DemoShopColours>
    )
  return (
    <ShopColours palette={palette} className={footerGap}>
      {children}
    </ShopColours>
  )
}

const ShopContext = createContext<Shop>({ palette: null })

export function ShopContextProvider({ palette, sampleId, children }: Shop & { children: ReactNode }) {
  const shop = useMemo(() => ({ palette, sampleId }), [palette, sampleId])
  return <ShopContext.Provider value={shop}>{children}</ShopContext.Provider>
}

/**
 * What a brand's address shows before its page, or instead of it (loading states, a missing
 * collection), in the colours its layout found (ShopRoutes), so nothing flashes black.
 */
export function ShopLoading({ children }: { children: ReactNode }) {
  return <ShopPage {...useContext(ShopContext)}>{children}</ShopPage>
}
