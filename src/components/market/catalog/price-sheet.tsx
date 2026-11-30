"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import type { CurrencyCode } from "@/config/markets"
import type { CatalogState } from "./catalog-state"
import { PRICE_NOTE, PriceFilterFields, type FilterPatch } from "./filter-controls"
import { useDraftResults } from "./filter-sheet"
import { PhoneSheet } from "./phone-sheet"

/**
 * The Price sheet, opened from the listing's Price chip: the price filter on its own, in the
 * marketplace's bottom sheet. Like the filter sheet it edits a draft (the listing's state with
 * another price): "Show N pieces" applies it, Clear empties the range, closing discards it. The
 * other filters (category, in stock, sort…) stay as they are and count towards N.
 */
export function PriceSheet({
  open,
  onOpenChange,
  draft,
  onDraftChange,
  onApply,
  currency,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  draft: CatalogState
  onDraftChange: (patch: FilterPatch) => void
  onApply: () => void
  currency: CurrencyCode
}) {
  const { count, searchError, retry } = useDraftResults(open, draft, currency)
  const [priceValid, setPriceValid] = useState(true)
  // Bumped by Clear so a typed (not yet valid) range empties too.
  const [clears, setClears] = useState(0)
  const priced = draft.min !== undefined || draft.max !== undefined

  return (
    <PhoneSheet
      open={open}
      onOpenChange={onOpenChange}
      closeLabel="Close price filter"
      title="Price"
      footerClassName="grid grid-cols-[auto_1fr] gap-2"
      footer={
        <>
          <Button
            variant="secondary"
            size="lg"
            onClick={() => {
              setClears((n) => n + 1)
              onDraftChange({ min: undefined, max: undefined })
            }}
            disabled={!priced && priceValid}
          >
            Clear
          </Button>
          <Button
            variant={count === 0 || !priceValid || count === undefined ? "secondary" : "primary"}
            size="lg"
            onClick={searchError ? retry : onApply}
            disabled={count === 0 || !priceValid || (count === undefined && !searchError)}
            className="tabular"
          >
            {!priceValid ? "Check the price range" : searchError ? "Retry results" : count === undefined ? "Checking results…" : count === 0 ? "No pieces match" : `Show ${count} ${count === 1 ? "piece" : "pieces"}`}
          </Button>
        </>
      }
    >
      <p className="mb-4 text-xs text-ink-3">{PRICE_NOTE}</p>
      <PriceFilterFields state={draft} onChange={onDraftChange} currency={currency} mode="live" resetKey={clears} onValidityChange={setPriceValid} />
      {searchError ? (
        <p role="alert" className="mt-4 text-sm text-danger">
          {searchError}
        </p>
      ) : null}
    </PhoneSheet>
  )
}
