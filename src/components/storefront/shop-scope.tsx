import type { ReactNode } from "react"
import { isSampleBrand } from "@/lib/data/sample-ids"
import { publicShopPalette } from "@/server/catalog/public"
import { getEnv } from "@/server/env"
import { DemoShopColours } from "./live-storefront"
import { ShopColours } from "./shop-colours"

/** Room before Yard's footer, whose own gap is outside the shop's page colour (globals.css, "Shop colours"). */
const footerGap = "pb-24"

/**
 * A brand's public pages in its shop's published colours: its storefront and collections
 * (brands/[handle]/layout.tsx) and its product pages (products/[slug]/layout.tsx). In the layouts,
 * so the loading states are in the shop's colours too and nothing flashes black. A shop without
 * colours gets its children back untouched.
 */
export async function ShopScope({ brandId, children }: { brandId: string; children: ReactNode }) {
  const palette = await publicShopPalette(brandId)
  if (getEnv().seedDemo && isSampleBrand(brandId))
    return (
      <DemoShopColours brandId={brandId} palette={palette} className={footerGap}>
        {children}
      </DemoShopColours>
    )
  return (
    <ShopColours palette={palette} className={footerGap}>
      {children}
    </ShopColours>
  )
}
