import type { Metadata } from "next"
import { connection } from "next/server"
import { YardLogo } from "@/components/brand/yard-logo"
import { PickupLinkForm } from "@/components/pickup/pickup-link-form"
import { pickupLinkView } from "@/server/shipping/pickup-link"

/** The token is in the path: never indexed, never sent on as a Referer (next.config.ts sets the header too). */
export const metadata: Metadata = { title: "Share your pickup spot", robots: { index: false, follow: false }, referrer: "no-referrer" }
/** One link, read per request: nothing to prerender. */
export const instant = false

/**
 * /pickup/{token}: a brand's location link (docs/SHIPPING.md › Courier readiness › Location link).
 * Opened from Yard's email or a WhatsApp message, usually on a phone at the shop: one tap fills the
 * pickup address from the device's location, the brand checks it and saves, and Yard verifies it
 * with the courier service. No sign-in and no marketplace chrome: the logo, the brand's name and
 * the form. Nothing loads from another site.
 */
export default async function PickupLinkPage({ params }: PageProps<"/pickup/[token]">) {
  await connection()
  const { token } = await params
  const view = await pickupLinkView(token)
  return (
    <div data-surface="market" className="min-h-dvh">
      <main id="main" className="mx-auto grid w-full max-w-md gap-8 px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:pt-12">
        <YardLogo className="h-7" />
        <PickupLinkForm token={token} view={view} />
      </main>
    </div>
  )
}
