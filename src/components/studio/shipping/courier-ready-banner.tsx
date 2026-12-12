"use client"

import { useState } from "react"
import Link from "next/link"
import { MapPinIcon, TruckIcon, XIcon } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { surfaceClass } from "@/components/dashboard/insight/insight-panel"
import type { CourierSettingsDto } from "@/lib/api/contracts/shipping"
import { getCourierSettings, STUDIO_COURIER_KEY } from "@/lib/api/shipping"
import { useApi } from "@/lib/api/use-api"
import { COURIER_PICKUP_PATH } from "@/lib/brand-emails"
import { useServerSession } from "@/lib/session/use-server-session"
import type { CourierReadiness } from "@/lib/courier-readiness"
import { cn } from "@/lib/utils"

/**
 * Studio Overview and Shipping: "Shoppers already get courier prices. Add your pickup address so a
 * rider knows where to collect." while couriers are on and a brand shipping from the courier area
 * has no verified pickup address of its own (lib/courier-readiness.ts, the rule checkout uses: its
 * shoppers are priced from a stand-in, docs/SHIPPING.md › Brands without a verified pickup
 * address). On Yard's city pickup point (riders collect at Yard's point) it asks softly for the
 * brand's exact spot instead. Shown to members who can change shipping settings; it reads the same
 * request as Shipping's courier pickup form (one GET per brand). Dismissed for this browser session
 * only, and gone for good once the address is verified.
 */

const FIXABLE = new Set<CourierReadiness>(["no_pickup", "unverified", "no_profile"])
const dismissKey = (brandId: string) => `yard:courier-ready-banner:${brandId}`

function readDismissed(brandId: string) {
  try {
    return window.sessionStorage.getItem(dismissKey(brandId)) === "1"
  } catch {
    return false
  }
}

export function CourierReadyBanner({ className }: { className?: string }) {
  const member = useServerSession((s) => s.brand)
  const brandId = member?.brand.id ?? null
  const canManage = !!member?.permissions.includes("shipping.manage")
  const q = useApi<CourierSettingsDto>(brandId && canManage ? `${STUDIO_COURIER_KEY}:${brandId}` : null, () => getCourierSettings(), { revalidateOnFocus: false })
  // sessionStorage lasts for the tab's session: a reload keeps it dismissed, a new session shows it again.
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({})
  const d = q.data
  // Yard's city pickup point: live prices are on, but riders collect at Yard's point, so a softer ask.
  const onPoint = !!d?.available && d.readiness === "city_default" && !!d.settings?.cityPoint
  // Only states a pickup address fixes (no pickup, not verified, no shipping settings) for a brand
  // whose shoppers are priced from a stand-in: never "ready", "couriers off" or a brand shipping
  // from outside the provider's area (no address fixes that, and its shoppers get its own rates).
  const fixable = !!d?.readiness && FIXABLE.has(d.readiness) && (d.pricing ?? "stand_in") === "stand_in"
  if (!brandId || !d || !d.available || !d.readiness || (!onPoint && (!d.blocker || !fixable))) return null
  if (dismissed[brandId] ?? (typeof window !== "undefined" && readDismissed(brandId))) return null
  const dismiss = () => {
    try {
      window.sessionStorage.setItem(dismissKey(brandId), "1")
    } catch {
      /* private mode: dismissed for this page view only */
    }
    setDismissed((x) => ({ ...x, [brandId]: true }))
  }
  if (onPoint) {
    const point = d.settings!.cityPoint!
    return (
      <section role="status" aria-label="Deliveries start from Yard's pickup point" className={cn(surfaceClass, "relative flex flex-col gap-3 p-4 pr-12 sm:flex-row sm:items-center", className)}>
        <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-ink-2">
          <MapPinIcon className="size-5" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-ink">Your deliveries start from Yard&apos;s {point.city} pickup point. Set your exact pickup spot so riders collect from you.</span>
          <span className="mt-0.5 block text-xs text-ink-2">Shoppers already get live delivery prices. Until you set your spot, riders collect at {point.address}, so take parcels there.</span>
        </span>
        <Button asChild variant="secondary" size="sm" className="h-9 shrink-0 rounded-full px-4">
          <Link href={COURIER_PICKUP_PATH}>Set my pickup spot</Link>
        </Button>
        <button type="button" onClick={dismiss} aria-label="Dismiss for now" className="absolute top-2.5 right-2.5 inline-flex size-9 items-center justify-center rounded-full text-ink-3 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-violet">
          <XIcon className="size-4" aria-hidden />
        </button>
      </section>
    )
  }
  return (
    <section role="status" aria-label="Courier pickup address needed" className={cn(surfaceClass, "relative flex flex-col gap-3 border-purple p-4 pr-12 sm:flex-row sm:items-center", className)}>
      <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-purple/20 text-violet">
        <TruckIcon className="size-5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{d.blocker}</span>
        <span className="mt-0.5 block text-xs text-ink-2">Prices are worked out from your area for now. A rider is booked from your own address, so add it before your first order ships.</span>
      </span>
      <Button asChild variant="secondary" size="sm" className="h-9 shrink-0 rounded-full px-4">
        <Link href={COURIER_PICKUP_PATH}>Add pickup address</Link>
      </Button>
      <button type="button" onClick={dismiss} aria-label="Dismiss for now" className="absolute top-2.5 right-2.5 inline-flex size-9 items-center justify-center rounded-full text-ink-3 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-violet">
        <XIcon className="size-4" aria-hidden />
      </button>
    </section>
  )
}
