import Link from "next/link"
import { ShopLoading } from "@/components/storefront/shop-loading"
import { Button } from "@/components/ui/button"

export default function CollectionNotFound() {
  return (
    <ShopLoading>
      <div className="mx-auto flex max-w-page flex-col items-center px-4 pt-40 pb-16 text-center md:px-8 md:pt-48">
        <h1 className="font-display text-display-lg text-ink">Collection not found</h1>
        <p className="mt-4 max-w-md text-pretty text-ink-2">This collection has ended or moved. The brand&apos;s other pieces are still in its storefront.</p>
        <Button asChild variant="primary" size="lg" className="mt-8">
          <Link href="/brands">Browse all brands</Link>
        </Button>
      </div>
    </ShopLoading>
  )
}
