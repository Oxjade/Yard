import { FUNNEL_DEVICES } from "./funnel"

/**
 * What people do on Yard that helps choose what they see (POST /api/activity, src/server/activity).
 * Plain module (no server-only): the website, the server, the schema's checks and the tests all
 * read these names. An unknown kind or source is skipped, never refused, so old and new app
 * versions can live side by side.
 */

/** Kinds a page or an app may send. */
export const ACTIVITY_SENT_KINDS = ["product_view", "seen", "search", "share", "more_like_this", "not_for_me", "undo_not_for_me"] as const
/** Kinds only Yard's server records, where the thing itself happens. `loved` and `disliked` are "Love it" and "Not for me" on a delivered order. */
export const ACTIVITY_SERVER_KINDS = ["save", "unsave", "follow", "unfollow", "bag_add", "checkout", "purchase", "loved", "disliked"] as const
export type ActivitySentKind = (typeof ACTIVITY_SENT_KINDS)[number]
export type ActivityServerKind = (typeof ACTIVITY_SERVER_KINDS)[number]

/** Kinds that become a row: everything but the undo, which takes the "Not for me" away again. */
export const ACTIVITY_KINDS = [...ACTIVITY_SENT_KINDS.filter((k) => k !== "undo_not_for_me"), ...ACTIVITY_SERVER_KINDS] as Exclude<ActivitySentKind | ActivityServerKind, "undo_not_for_me">[]
export type ActivityKind = (typeof ACTIVITY_KINDS)[number]

/** Where the person was when they did it. */
export const ACTIVITY_SOURCES = ["home", "for_you", "search", "shop", "category", "brand", "collection", "drop", "product", "saved", "link"] as const
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number]

/** What it was done on: the same five as the checkout and seller steps. */
export const ACTIVITY_DEVICES = FUNNEL_DEVICES

export const ACTIVITY_MAX_EVENTS = 50
export const ACTIVITY_MAX_BODY = 16 * 1024
/** Searches, and shares, kept of one batch: its last few. Nobody does more in the ten seconds a batch covers. */
export const ACTIVITY_MAX_FEW = 5
/** A longer look counts as this many seconds. */
export const ACTIVITY_MAX_SECONDS = 600
export const ACTIVITY_MAX_QUERY = 80

/** One event as a page or an app sends it. */
export type ActivityEvent = {
  kind: ActivitySentKind
  /** When it happened (ISO 8601); left out: when it arrives. */
  at?: string
  productId?: string
  brandId?: string
  query?: string
  /** `search`: how many pieces it found. */
  results?: number
  categorySlug?: string
  /** `product_view`: seconds the page was on screen so far. */
  seconds?: number
  source?: ActivitySource
}

/** Splits events into bodies the server takes: at most 50 events and 16 KB each. */
export function activityBatches(events: readonly ActivityEvent[]): string[] {
  const bodies: string[] = []
  const size = (s: string) => new TextEncoder().encode(s).length
  // The wrapper, {"events":[]}, and a comma after each event.
  let batch: string[] = []
  let bytes = 13
  const close = () => {
    if (batch.length) bodies.push(`{"events":[${batch.join(",")}]}`)
    batch = []
    bytes = 13
  }
  for (const e of events) {
    const text = JSON.stringify(e)
    const n = size(text) + 1
    if (batch.length === ACTIVITY_MAX_EVENTS || bytes + n > ACTIVITY_MAX_BODY) close()
    if (13 + n > ACTIVITY_MAX_BODY) continue
    batch.push(text)
    bytes += n
  }
  close()
  return bodies
}

/** The kind of page a website address is, for an event's `source`; undefined for pages that have none. */
export function activitySourceOf(pathname: string, searching = false): ActivitySource | undefined {
  const [first = "", second = ""] = pathname.split("/").filter(Boolean)
  if (searching && (first === "shop" || first === "categories")) return "search"
  if (first === "") return "home"
  if (first === "shop") return "shop"
  if (first === "categories") return second ? "category" : undefined
  if (first === "brands") return second ? "brand" : undefined
  if (first === "collections") return second ? "collection" : undefined
  if (first === "drops") return "drop"
  if (first === "products") return "product"
  if (first === "wishlist") return "saved"
  return undefined
}
