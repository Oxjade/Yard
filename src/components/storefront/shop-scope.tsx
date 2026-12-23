import type { ReactNode } from "react"
import type { ShopPalette } from "@/lib/storefront/colours"
import { demoSampleBrand } from "@/server/catalog/sample-guard"
import { ShopContextProvider, ShopPage, type Shop } from "./shop-loading"

type Props = { brandId: string; palette: ShopPalette | null | undefined; children: ReactNode }

const shopOf = ({ brandId, palette }: Props): Shop => ({ palette: palette ?? null, sampleId: demoSampleBrand(brandId) ? brandId : undefined })

/**
 * A brand's public page in its shop's published colours: its storefront, a collection or a product
 * page. A shop without colours gets its children back untouched.
 *
 * The storefront and collection pages pass the palette of the very config they draw. Next doesn't
 * fetch a shared layout again on the way from one to the other, so a palette from that layout could
 * be older than the page's accent, and the two would mix. A product page draws nothing else from
 * the config, so its scope is in its own layout (products/[slug]/layout.tsx), round its loading
 * state too.
 */
export function ShopScope(props: Props) {
  return <ShopPage {...shopOf(props)}>{props.children}</ShopPage>
}

/** Around a brand's routes (brands/[handle]/layout.tsx): draws nothing itself, tells ShopLoading inside which colours the shop has. */
export function ShopRoutes(props: Props) {
  return <ShopContextProvider {...shopOf(props)}>{props.children}</ShopContextProvider>
}
