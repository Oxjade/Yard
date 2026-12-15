"use client"

import { useEffect, useRef } from "react"
import { reportFunnelError, useFunnelStep } from "@/components/funnel/report-funnel"
import type { FunnelStep } from "@/lib/funnel"

/** A courier quote that takes longer than this counts as slow (the server waits up to 8 s). */
export const SLOW_QUOTE_MS = 5000

/**
 * The checkout's funnel events (src/lib/funnel.ts): each step as the shopper reaches it, a courier
 * quote that failed or took longer than SLOW_QUOTE_MS, and a Place order the server refused. Only
 * step names and short codes are sent, never what the shopper typed.
 */
export function useCheckoutFunnel({ step, quoteLoading, quoteFailed, placeError }: { step: FunnelStep<"checkout">; quoteLoading: boolean; quoteFailed: boolean; placeError: string | null }) {
  useFunnelStep("checkout", step)

  const started = useRef<number | null>(null)
  useEffect(() => {
    if (quoteLoading) {
      started.current ??= Date.now()
      return
    }
    if (started.current === null) return
    const ms = Date.now() - started.current
    started.current = null
    if (ms >= SLOW_QUOTE_MS) reportFunnelError("checkout", "shipping_quote_slow", ms >= 10_000 ? "over_10s" : "over_5s")
  }, [quoteLoading])

  useEffect(() => {
    if (quoteFailed) reportFunnelError("checkout", "shipping_quote_failed")
  }, [quoteFailed])

  useEffect(() => {
    if (placeError) reportFunnelError("checkout", "place_order_failed")
  }, [placeError])
}
