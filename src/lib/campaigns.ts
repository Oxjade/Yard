/**
 * Admin › Push campaigns: the rules and words shared by the composer, the server and `tsx --test`.
 * Pure: no "server-only", no database.
 *
 * A campaign is one push (title, body, a Yard link) for shoppers who switched on Offers & picks.
 * It goes through the promo outbox (src/server/promos) like every promo, so the delivery rules in
 * src/server/promos/rules.ts apply to it: opt-in again at send time, at most 1 promo a day and 3 a
 * week per shopper, quiet hours, stale after 24 hours. CAMPAIGN_RULES below is only what the screen
 * says about them (src/server/promos/campaigns.test.ts checks the two agree).
 *
 * Honest claims: a campaign is free text and, unlike the built-in kinds, is not re-checked against
 * live data before it goes out. So it may not state prices, discounts or stock, which change under
 * it; campaignClaim() refuses them in the composer and on the server.
 */
import type { PROMO_CAMPAIGN_AUDIENCES, PROMO_CAMPAIGN_STATUSES, PROMO_SKIP_REASONS } from "./api/contracts/enums"
import { isSameOriginPath } from "./api/contracts/notifications"

export type CampaignStatus = (typeof PROMO_CAMPAIGN_STATUSES)[number]
export type CampaignAudienceType = (typeof PROMO_CAMPAIGN_AUDIENCES)[number]
export type CampaignSkipReason = (typeof PROMO_SKIP_REASONS)[number]
export type CampaignAudience = { type: "opted_in" } | { type: "city"; city: string }

/* ---------- Limits ---------- */

export const CAMPAIGN_LIMITS = { title: 50, body: 140, url: 500 } as const
/** The earliest a campaign can be scheduled: a few minutes out, so "later" is never "now". */
export const CAMPAIGN_MIN_LEAD_MS = 5 * 60_000
/** And the latest: 60 days out. */
export const CAMPAIGN_MAX_LEAD_MS = 60 * 24 * 3600_000
/** Test pushes per admin per hour. */
export const CAMPAIGN_TESTS_PER_HOUR = 10

/** What the screen says about the delivery rules. The rules themselves: src/server/promos/rules.ts. */
export const CAMPAIGN_RULES = { perDay: 1, perWeek: 3, quietStart: 22, quietEnd: 8, timeZone: "Africa/Lagos", staleHours: 24, tickMinutes: 5 } as const

/* ---------- Words ---------- */

/** Tones are the Admin StatusBadge's, as in the Newsletter. */
export const campaignStatusMeta: Record<CampaignStatus, { label: string; tone: "muted" | "attention" | "info" | "success" | "danger" }> = {
  draft: { label: "Draft", tone: "muted" },
  scheduled: { label: "Scheduled", tone: "attention" },
  sending: { label: "Sending", tone: "info" },
  sent: { label: "Sent", tone: "success" },
  cancelled: { label: "Cancelled", tone: "danger" },
}

export const campaignAudienceMeta: Record<CampaignAudienceType, { label: string; body: string }> = {
  opted_in: { label: "Everyone opted in", body: "Every shopper who switched on Offers & picks." },
  city: { label: "Shoppers in a city", body: "Opted-in shoppers whose last order or checkout shipped to one city, else the city on their account." },
}

/** Why a shopper in the audience didn't get it (promo_pushes.skipped_reason). */
export const campaignSkipLabels: Record<CampaignSkipReason, string> = {
  cap_24h: "Already had a promo in the last 24 hours",
  cap_7d: "Already had 3 promos this week",
  opted_out: "Switched Offers & picks off since",
  account: "Account suspended or closing",
  stale: "Couldn't go out within 24 hours",
  no_longer_true: "No longer true",
}

/** Placeholders in the composer: Yard's voice. The admin writes the real words. */
export const campaignHints = {
  title: "New drops just landed",
  body: "Fresh pieces from independent brands, picked for this weekend. Tap in and save what you like.",
  url: "/shop",
} as const

export const CAMPAIGN_DEFAULT_TITLE = "Untitled push"

/** "Everyone opted in", or "Shoppers in Lagos" when the city's name is known. */
export function campaignAudienceLabel(a: { type: CampaignAudienceType; cityName?: string | null }): string {
  if (a.type === "city") return a.cityName ? `Shoppers in ${a.cityName}` : campaignAudienceMeta.city.label
  return campaignAudienceMeta.opted_in.label
}

/* ---------- Honest claims ---------- */

/** Prices and discounts: an amount with a currency, a percentage off, or a discount phrase. */
const PRICE: RegExp[] = [
  /[₦$£€₵¥₹]\s?\d/,
  /\b(?:NGN|GHS|KES|KSH|ZAR|USD|GBP|EUR)\s?\d/i,
  /\bN\s?\d{1,3}(?:[,.]\d{3})+\b|\bN\d{3,}\b/,
  /\b\d[\d,.]*\s?k?\s?(?:naira|cedis?|shillings?|rand|dollars?|pounds?|euros?|quid|bucks)\b/i,
  /\d\s?(?:%|percent|per cent)\s*(?:off|discount|cheaper|less|savings?)\b/i,
  /\b(?:up to|save|saving|extra|get|take)\s+\d+\s?(?:%|percent|per cent)/i,
  /(?:^|\s)-\s?\d+\s?%/,
  /\bhalf[\s-]?(?:price|off)\b/i,
  /\b(?:discount(?:s|ed)?|price drops?|prices? (?:slashed|cut|dropped)|slashed|cheaper|clearance|bogo|buy one,? get one|(?:2|two|3|three) for (?:1|one|2|two))\b/i,
  /\bfree (?:shipping|delivery)\b/i,
]

/** Stock and scarcity: counts left, selling out, low or limited stock, restocks. */
const STOCK: RegExp[] = [
  /\b(?:only|just)\s+\d+\s+(?:left|remaining|available|pieces?|units?)\b/i,
  /\b\d+\s+(?:left|remaining)\b/i,
  /\b(?:few|last)\s+(?:left|remaining|few|ones?|pieces?|units?|sizes?)\b/i,
  /\b(?:selling|sold|sells)\s+out\b/i,
  /\b(?:almost|nearly|all but)\s+gone\b/i,
  /\bgoing\s+fast\b/i,
  /\b(?:low|limited)\s+(?:on\s+)?(?:stock|pieces|quantit(?:y|ies)|units|sizes)\b/i,
  /\bwhile\s+(?:stocks?|supplies)\s+lasts?\b/i,
  /\b(?:back\s+)?in\s+stock\b/i,
  /\brestock(?:ed|s|ing)?\b/i,
]

/**
 * Whether the words make a claim a campaign can't back: "price" (amounts, % off, discounts, free
 * delivery) or "stock" (only 3 left, selling out, back in stock), else null. Built-in promo kinds
 * state these from live data and re-check them right before sending; a campaign can't.
 */
export function campaignClaim(text: string): "price" | "stock" | null {
  const t = String(text ?? "")
  if (PRICE.some((r) => r.test(t))) return "price"
  if (STOCK.some((r) => r.test(t))) return "stock"
  return null
}

export const campaignClaimMessages = {
  price: "Pushes can't state prices, discounts or free delivery: they change, and a campaign isn't re-checked before it goes out. Say what's new and link to it.",
  stock: "Pushes can't state stock (“only 3 left”, “selling out”, “back in stock”): it changes, and a campaign isn't re-checked before it goes out.",
} as const

/* ---------- Readiness ---------- */

export type CampaignContent = { title: string; body: string; url: string; audience: CampaignAudience }

/** The link check is the outbox's own (a same-origin path), so a campaign that passes here is never refused by queuePromo. */
export const campaignUrlOk = (url: string) => isSameOriginPath(url.trim())

/**
 * What still stops a campaign from being tested or sent, as { field: message }. Empty when it's
 * ready. The same check runs in the composer (to point at the field) and on the server.
 */
export function campaignProblems(c: CampaignContent): Record<string, string> {
  const p: Record<string, string> = {}
  const L = CAMPAIGN_LIMITS
  const title = c.title.trim()
  const body = c.body.trim()
  const url = c.url.trim()
  if (title.length < 3) p.title = "Give it a title."
  else if (title.length > L.title) p.title = `Keep the title to ${L.title} characters.`
  else {
    const claim = campaignClaim(title)
    if (claim) p.title = campaignClaimMessages[claim]
  }
  if (body.length < 3) p.body = "Write the line under the title."
  else if (body.length > L.body) p.body = `Keep the message to ${L.body} characters.`
  else {
    const claim = campaignClaim(body)
    if (claim) p.body = campaignClaimMessages[claim]
  }
  if (!url) p.url = "Add where the push opens, like /shop."
  else if (!campaignUrlOk(url)) p.url = "Use a Yard path that starts with /, like /shop or /brands/lagos-loom."
  if (c.audience.type === "city" && !c.audience.city) p.audience = "Choose the city."
  return p
}
