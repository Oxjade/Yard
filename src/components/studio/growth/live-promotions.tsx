"use client"

import { useMemo } from "react"
import { ArrowCounterClockwiseIcon as RetryIcon } from "@phosphor-icons/react"
import { PageHeader } from "@/components/dashboard/page-header"
import { fromStudioCollection, fromStudioProduct, loadStudioCollections, loadStudioProductDtos, studioCollectionsKey } from "@/components/studio/catalog/live"
import { Button } from "@/components/ui/button"
import type { CountryCode, CurrencyCode } from "@/config/markets"
import { useNow } from "@/hooks/use-now"
import { api } from "@/lib/api/client"
import type { PromotionResponse, PromotionsResponse } from "@/lib/api/contracts/promotions"
import type { BrandProfile } from "@/lib/api/contracts/session"
import { errorMessage } from "@/lib/api/errors"
import { useApi } from "@/lib/api/use-api"
import { formatMoney } from "@/lib/money"
import { promotionsDescription } from "./copy"
import { ListSkeleton } from "./form"
import { fromPromotionDto, promotionChanges, promotionCreateRequest } from "./live-promotion-form"
import { PromotionsView } from "./promotions-view"
import { countryZone, todayIn } from "./utils"

const PATH = "/api/studio/promotions"
const pathOf = (id: string) => `${PATH}/${encodeURIComponent(id)}`

/** A real shop's discount codes, from /api/studio/promotions. */
export function LivePromotions({ brand }: { brand: BrandProfile["brand"] }) {
  const now = useNow(60_000)
  // Refreshed every minute, so uses at checkout and changes made elsewhere show up.
  const query = useApi(`studio.promotions:${brand.id}`, () => api<PromotionsResponse>(PATH), { keepPrevious: false, refreshInterval: 60_000 })
  const collectionsQuery = useApi(studioCollectionsKey(brand.id), loadStudioCollections, { keepPrevious: false })
  const productsQuery = useApi(`studio.catalog:${brand.id}`, loadStudioProductDtos, { keepPrevious: false })
  const promotions = useMemo(() => (query.data?.promotions ?? []).map((dto) => fromPromotionDto(dto, brand.id)), [query.data, brand.id])
  const collections = useMemo(() => (collectionsQuery.data ?? []).map((dto) => fromStudioCollection(dto, brand.id)), [collectionsQuery.data, brand.id])
  const products = useMemo(() => (productsQuery.data ?? []).map(fromStudioProduct), [productsQuery.data])

  if (now === null || (query.isLoading && !query.data)) return <ListSkeleton title="Promotions" description={promotionsDescription} tabs={5} />

  if (!query.data) {
    return (
      <div className="grid gap-6">
        <PageHeader title="Promotions" description={promotionsDescription} />
        <div role="alert" className="grid max-w-xl gap-3 rounded-lg border border-line bg-surface p-5">
          <h2 className="text-base text-ink">Promotions couldn&apos;t be loaded</h2>
          <p className="text-sm text-ink-2">{errorMessage(query.error)}</p>
          <div><Button variant="secondary" size="sm" loading={query.isValidating} onClick={() => void query.revalidate()}><RetryIcon /> Try again</Button></div>
        </div>
      </div>
    )
  }

  const { canEdit } = query.data
  const currency = (query.data.promotions[0]?.currency ?? brand.currency ?? "NGN") as CurrencyCode
  const saved = query.data.promotions.reduce((sum, p) => sum + p.savedMinor, 0)

  return (
    <div className="grid gap-6">
      <PromotionsView
        live
        canEdit={canEdit}
        promotions={promotions}
        brandId={brand.id}
        currency={currency}
        today={todayIn((countryZone[brand.country as CountryCode] ?? countryZone.NG).tz, now)}
        collections={collections}
        products={products}
        catalogue={{
          loading: (collectionsQuery.isLoading && !collectionsQuery.data) || (productsQuery.isLoading && !productsQuery.data),
          failed: (!!collectionsQuery.error && !collectionsQuery.data) || (!!productsQuery.error && !productsQuery.data),
          retry: () => {
            void collectionsQuery.revalidate()
            void productsQuery.revalidate()
          },
        }}
        usedHint={saved > 0 ? `${formatMoney(saved, currency)} off paid orders` : "No paid orders yet"}
        onSave={async (p, isNew) => {
          if (isNew) return void (await api<PromotionResponse>(PATH, { body: promotionCreateRequest(p) }))
          const before = promotions.find((x) => x.id === p.id)
          const changes = promotionChanges(before ?? null, p)
          if (Object.keys(changes).length) await api<PromotionResponse>(pathOf(p.id), { method: "PATCH", body: changes })
        }}
        onPause={async (p, paused) => void (await api<PromotionResponse>(pathOf(p.id), { method: "PATCH", body: { paused } }))}
        onRemove={async (p) => void (await api(pathOf(p.id), { method: "DELETE" }))}
        onChanged={async () => void (await query.revalidate())}
      />
      {query.error ? <p role="status" className="text-xs text-ink-3">Showing the last loaded data. Refresh to retry the latest changes.</p> : null}
      {!canEdit ? <p className="text-xs text-ink-3">Your Studio role can view promotions but cannot manage them.</p> : null}
    </div>
  )
}
