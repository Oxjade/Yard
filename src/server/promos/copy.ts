import { localParts, PROMO_TIME_ZONE } from "./rules"

/**
 * Offers & picks copy: every title and body a promo push can carry, built only here (like the
 * notification templates). Variables are names, counts and times from Yard's own data, each cut to
 * 80 characters, never free text. The outbox re-builds the copy from fresh numbers right before
 * sending (kinds.ts re-checks), so a count or a time is true when the push goes out.
 */
export type Copy = { title: string; body: string }

const s = (v: string | null | undefined, fallback: string) => (v?.trim() || fallback).slice(0, 80)
const pieces = (n: number) => (n === 1 ? "1 new piece" : `${n} new pieces`)
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** "7pm", "7:30pm", "12pm" (noon), "12am" (midnight). */
function clock(hour: number, minute: number) {
  const h = hour % 12 === 0 ? 12 : hour % 12
  return `${h}${minute ? `:${String(minute).padStart(2, "0")}` : ""}${hour < 12 ? "am" : "pm"}`
}

/** A drop's start on the promo clock: "Fri 7pm" within the coming 6 days, "Fri 18 Dec, 7pm" further out. */
export function dropWhen(startsAt: Date, now: Date, timeZone = PROMO_TIME_ZONE) {
  const p = localParts(startsAt, timeZone)
  const n = localParts(now, timeZone)
  const days = Math.round((Date.UTC(p.year, p.month - 1, p.day) - Date.UTC(n.year, n.month - 1, n.day)) / 86_400_000)
  const time = clock(p.hour, p.minute)
  return days >= 0 && days <= 6 ? `${WEEKDAY[p.weekday]} ${time}` : `${WEEKDAY[p.weekday]} ${p.day} ${MONTH[p.month - 1]}, ${time}`
}

/** 1. New from brands you follow (one push a day): one brand, or a count of brands. */
export function newFromFollowsCopy(brands: { name: string; count: number }[]): Copy {
  const total = brands.reduce((sum, b) => sum + b.count, 0)
  if (brands.length === 1) return { title: `${s(brands[0].name, "A brand you follow")} added ${pieces(total)}`, body: "Fresh from a brand you follow." }
  return { title: `${brands.length} brands you follow added ${pieces(total)}`, body: "See what's new on Yard." }
}

/** 2. A followed brand scheduled a drop. */
export function dropAnnouncedCopy(v: { brand: string; startsAt: Date; now: Date }): Copy {
  return { title: `${s(v.brand, "A brand you follow")} announced a drop: ${dropWhen(v.startsAt, v.now)}`, body: "Set a reminder so you don't miss it." }
}

/** 3. A saved piece is down to its last 1–3. */
export function savedLowStockCopy(v: { product: string; brand: string; available: number }): Copy {
  return { title: `Only ${v.available} left: ${s(v.product, "a piece you saved")}`, body: `${s(v.brand, "The brand")}. You saved this.` }
}

/** 4. A cart left for a day or two. */
export function cartReminderCopy(v: { pieces: number; brands: string[] }): Copy {
  const what = v.pieces === 1 ? "1 piece" : `${v.pieces} pieces`
  const from = v.brands.length === 1 ? s(v.brands[0], "one brand") : `${v.brands.length} brands`
  return { title: "Still thinking? Your cart is waiting", body: `${what} from ${from}.` }
}

/** 5. Weekly picks (Fridays): the city part only when Yard knows the shopper's city. */
export function weeklyPicksCopy(v: { count: number; city: string | null }): Copy {
  return { title: `Fresh this week${v.city ? ` in ${s(v.city, "")}` : ""}: ${v.count} new pieces for you`, body: "Picked from the brands you follow and what you save and look at." }
}

/** 6. Come back after 14 days away. */
export function comeBackCopy(v: { count: number }): Copy {
  return { title: `${v.count} new pieces since your last visit`, body: "See what's new on Yard." }
}

/** 7. A followed brand is in the top 3 of its city's weekly chart. */
export function chartsCopy(v: { brand: string; rank: number; city: string }): Copy {
  return { title: `${s(v.brand, "A brand you follow")} is #${v.rank} on ${s(v.city, "City")} Charts this week`, body: "A brand you follow. See the full chart." }
}
