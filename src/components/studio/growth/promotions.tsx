"use client"

import { SampleDataNote } from "@/components/dashboard/page-header"
import { useNow } from "@/hooks/use-now"
import { collectionsOf } from "@/lib/data"
import { brandById } from "@/lib/data/brands"
import { useServerSession } from "@/lib/session/use-server-session"
import { useStudio } from "@/lib/stores/studio"
import { promotionsDescription, PROMOTIONS_NOTE } from "./copy"
import { ListSkeleton } from "./form"
import { LivePromotions } from "./live-promotions"
import { PromotionsView } from "./promotions-view"
import { useGrowth, useGrowthReady } from "./store"
import { brandZone, todayIn } from "./utils"

/** Studio › Promotions: the shop's own codes from the server, or the sample shop's. */
export function PromotionsPage() {
  const session = useServerSession()
  const ready = useGrowthReady()
  const now = useNow(60_000)
  if (session.status === "loading") return <ListSkeleton title="Promotions" description={promotionsDescription} tabs={5} />
  if (session.brand && !session.brand.demo) return <LivePromotions key={session.brand.brand.id} brand={session.brand.brand} />
  if (!ready || now === null) return <ListSkeleton title="Promotions" description={promotionsDescription} tabs={5} />
  return <SamplePromotions now={now} />
}

function SamplePromotions({ now }: { now: number }) {
  const brandId = useStudio((s) => s.brandId)
  const products = useStudio((s) => s.products)
  const all = useGrowth((s) => s.promotions)
  const brand = brandById.get(brandId)!
  return (
    <PromotionsView
      promotions={all.filter((p) => p.brandId === brandId)}
      brandId={brandId}
      currency={brand.currency}
      today={todayIn(brandZone(brand).tz, now)}
      collections={collectionsOf(brandId)}
      products={products}
      note={
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <SampleDataNote />
          <p className="text-xs text-ink-3">{PROMOTIONS_NOTE}</p>
        </div>
      }
      usedHint="All promotions, sample data"
      onSave={(p) => useGrowth.getState().upsertPromotion(p)}
      onPause={(p, paused) => useGrowth.getState().setPromotionPaused(p.id, paused)}
      onRemove={(p) => useGrowth.getState().removePromotion(p.id)}
    />
  )
}
