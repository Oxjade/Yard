import { connection } from "next/server"
import { shellAnnouncement } from "@/server/announcement"
import { OfferChrome } from "./focused-chrome"
import { OfferStrip, OfferStripNone } from "./offer-strip"

/**
 * The marketplace shell's offer strip, read at request time (inside the layout's Suspense boundary,
 * whose fallback keeps the strip's room: OfferStripReserve): one memoised read
 * (src/server/announcement), so the cost follows time, not traffic. With no live strip (or a failed
 * read) it renders nothing visible and tells the browser, so the next load reserves no room.
 */
export async function OfferStripSlot() {
  // Request time, outside any try: the prerender's bail-out must reach Next.
  await connection()
  const announcement = await shellAnnouncement()
  if (!announcement) return <OfferStripNone />
  return (
    <OfferChrome>
      <OfferStrip announcement={announcement} />
    </OfferChrome>
  )
}
