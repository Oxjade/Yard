import type { QuoteOptionDto } from "@/lib/api/contracts/shipping"
import { formatDay, formatRange } from "@/lib/shipping/format"

/**
 * The multi-brand delivery helpers on checkout's Shipping step (docs/SHIPPING.md › What shoppers,
 * brands and Admin see): the "Your parcels" summary and the one-tap "Set all: Cheapest / Fastest".
 * Pure: it reads the options the quote already returned and only ever proposes option keys the
 * shopper could pick by hand. Prices and keys are never changed here.
 */

export type PlanOption = Pick<QuoteOptionDto, "service" | "available" | "price" | "free" | "transit" | "key"> & {
  estimate?: { arrivalFrom?: string; arrivalTo?: string }
}

export type PlanBrand = {
  id: string
  name: string
  /** Where it ships from ("Lagos"), when known. */
  from?: string | null
  /** The brand's options from the quote (null while unpriced). */
  options: PlanOption[] | null
  /** The option the checkout currently charges for this brand (null when none is priced). */
  chosen: PlanOption | null
}

export type SetAllMode = "cheapest" | "fastest"

/** Same rule as `optionKey` in `@/lib/cart` (kept here so this module stays data-free). */
export const planKey = (o: Pick<PlanOption, "key" | "service">) => o.key ?? o.service

const cost = (o: PlanOption) => (o.free ? 0 : o.price.amount)

/** The options set-all may choose from: available parcel delivery, never store pickup. */
export function deliveryOptions(options: PlanOption[] | null | undefined): PlanOption[] {
  return (options ?? []).filter((o) => o.available && o.service !== "pickup")
}

/**
 * Speed order within one brand: by the estimate's arrival (latest day, then earliest) when every
 * option has one, else by business days in transit (the brand's handling is the same for all).
 */
function speedCompare(all: PlanOption[]) {
  const dated = all.every((o) => o.estimate?.arrivalFrom && o.estimate.arrivalTo)
  return (a: PlanOption, b: PlanOption) => {
    if (dated) {
      const to = a.estimate!.arrivalTo!.localeCompare(b.estimate!.arrivalTo!)
      return to !== 0 ? to : a.estimate!.arrivalFrom!.localeCompare(b.estimate!.arrivalFrom!)
    }
    return a.transit[1] - b.transit[1] || a.transit[0] - b.transit[0]
  }
}

/** One brand's pick: cheapest (tie → faster) or fastest (tie → cheaper). Null when it has no parcel option. */
export function pickFor(options: PlanOption[] | null | undefined, mode: SetAllMode): PlanOption | null {
  const all = deliveryOptions(options)
  if (all.length === 0) return null
  const speed = speedCompare(all)
  const order = mode === "cheapest" ? (a: PlanOption, b: PlanOption) => cost(a) - cost(b) || speed(a, b) : (a: PlanOption, b: PlanOption) => speed(a, b) || cost(a) - cost(b)
  return [...all].sort(order)[0]
}

/** Set-all appears only when two or more brands each have two or more parcel options. */
export function setAllOffered(brands: PlanBrand[]) {
  return brands.filter((b) => deliveryOptions(b.options).length >= 2).length >= 2
}

/** The keys set-all would choose, per brand id (brands with no parcel option are left out). */
export function setAllPicks(brands: PlanBrand[], mode: SetAllMode): Record<string, string> {
  const out: Record<string, string> = {}
  for (const b of brands) {
    const p = pickFor(b.options, mode)
    if (p) out[b.id] = planKey(p)
  }
  return out
}

/** Whether the current choices are exactly what `mode` would set (so the control shows it selected). */
export function matchesMode(brands: PlanBrand[], mode: SetAllMode) {
  const picks = setAllPicks(brands, mode)
  return Object.keys(picks).length > 0 && brands.every((b) => !(b.id in picks) || (b.chosen ? planKey(b.chosen) === picks[b.id] : false))
}

/** Total delivery after set-all minus the current total (shopper currency, minor units). */
export function setAllDelta(brands: PlanBrand[], mode: SetAllMode) {
  let delta = 0
  for (const b of brands) {
    const p = pickFor(b.options, mode)
    if (!p) continue
    delta += cost(p) - (b.chosen ? cost(b.chosen) : 0)
  }
  return delta
}

/* ---------- The "Your parcels" summary ---------- */

export type ParcelRow = {
  id: string
  name: string
  from: string | null
  kind: "delivery" | "pickup" | "unpriced"
  /** "arrives Tue 9 – Thu 11 Dec", "ready for pickup Tue 9 Dec", "arrival shown once priced". */
  words: string
  mark: "first" | "last" | null
}

export type ParcelSummary = {
  /** "Everything arrives between Tue 9 and Fri 12 Dec", or null when no arrival is known. */
  headline: string | null
  rows: ParcelRow[]
}

/** "Tue 9 and Fri 12 Dec", "Tue 30 Dec 2026 and Mon 5 Jan 2027"; the same split as formatRange. */
export function betweenWords(from: string, to: string) {
  return formatRange(from, to).replace(" – ", " and ")
}

const datedOf = (o: PlanOption | null) => (o && o.service !== "pickup" && o.estimate?.arrivalFrom && o.estimate.arrivalTo ? { from: o.estimate.arrivalFrom, to: o.estimate.arrivalTo } : null)

/**
 * The summary under the per-brand choices: brands by expected arrival (latest day, then earliest),
 * then store pickups, then brands not priced yet. The first and last deliveries are marked when
 * they differ. Store pickup is never part of the arrival range.
 */
export function parcelSummary(brands: PlanBrand[]): ParcelSummary {
  const deliveries: { row: ParcelRow; from: string; to: string }[] = []
  const pickups: ParcelRow[] = []
  const unpriced: ParcelRow[] = []
  for (const b of brands) {
    const base = { id: b.id, name: b.name, from: b.from?.trim() || null, mark: null as ParcelRow["mark"] }
    const o = b.chosen
    const d = datedOf(o)
    if (o?.service === "pickup") {
      pickups.push({ ...base, kind: "pickup", words: o.estimate?.arrivalFrom ? `ready for pickup ${formatDay(o.estimate.arrivalFrom)}` : "ready for pickup once packed" })
    } else if (d) {
      deliveries.push({ row: { ...base, kind: "delivery", words: `arrives ${formatRange(d.from, d.to)}` }, from: d.from, to: d.to })
    } else {
      unpriced.push({ ...base, kind: "unpriced", words: "arrival shown once priced" })
    }
  }
  deliveries.sort((a, b) => a.to.localeCompare(b.to) || a.from.localeCompare(b.from) || a.row.name.localeCompare(b.row.name))
  if (deliveries.length >= 2) {
    const first = deliveries[0]
    const last = deliveries[deliveries.length - 1]
    if (first.to !== last.to || first.from !== last.from) {
      first.row.mark = "first"
      last.row.mark = "last"
    }
  }
  let headline: string | null = null
  if (deliveries.length > 0) {
    const start = deliveries.reduce((m, d) => (d.from < m ? d.from : m), deliveries[0].from)
    const end = deliveries[deliveries.length - 1].to
    const who = pickups.length > 0 ? "Deliveries arrive" : "Everything arrives"
    if (unpriced.length > 0) headline = `Everything else arrives by ${formatDay(end)}`
    else headline = start === end ? `${who} on ${formatDay(end)}` : `${who} between ${betweenWords(start, end)}`
  }
  const rows = [...deliveries.map((d) => d.row), ...pickups, ...unpriced]
  return { headline, rows }
}
