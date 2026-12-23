import { BrandCollectionSkeleton } from "@/components/market/editorial/route-skeletons"
import { ShopLoading } from "@/components/storefront/shop-loading"

/** Inside the collection check in layout.tsx, so unknown collections still get a real 404. */
export default function Loading() {
  return (
    <ShopLoading>
      <BrandCollectionSkeleton />
    </ShopLoading>
  )
}
