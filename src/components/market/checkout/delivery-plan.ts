import type { QuoteOptionDto } from "@/lib/api/contracts/shipping"
import { formatDay, formatRange } from "@/lib/shipping/format"

/**
 * Checkout's Shipping step for 2+ brands (docs/SHIPPING.md › What shoppers, brands and Admin see):
 * one order-level choice (Standard / Express, or Custom once the shopper mixes per brand) and the
 * read-only "Your parcels" list. Pure: it reads the options the quote already returned and only
 * ever proposes option keys the shopper could pick by hand per brand. Prices and keys are never
 * changed here.
 */

export type PlanOption = Pick<QuoteOptionDto, "service" | "available" | "price" | "free" | "transit" | "key"> & {
  estimate?: { arrivalFrom?: string; arrivalTo?: string }
  courier?: { name: string } | null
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

export type SpeedMode = "cheapest" | "fastest"
export type OrderChoice = "standard" | "express" | "custom"

/** Same rule as `optionKey` in `@/lib/cart` (kept here so this module stays data-free). */
export const planKey = (o: Pick<PlanOption, "key" | "service">) => o.key ?? o.service

export const optionCost = (o: PlanOption) => (o.free ? 0 : o.price.amount)

/** The options an order-level choice may set: available parcel delivery, never store pickup. */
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
export function pickFor(options: PlanOption[] | null | undefined, mode: SpeedMode): PlanOption | null {
  const all = deliveryOptions(options)
  if (all.length === 0) return null
  const speed = speedCompare(all)
  const order = mode === "cheapest" ? (a: PlanOption, b: PlanOption) => optionCost(a) - optionCost(b) || speed(a, b) : (a: PlanOption, b: PlanOption) => speed(a, b) || optionCost(a) - optionCost(b)
  return [...all].sort(order)[0]
}

/** The keys a mode sets, per brand id (brands with no parcel option are left out and keep their choice). */
export function picksFor(brands: PlanBrand[], mode: SpeedMode): Record<string, string> {
  const out: Record<string, string> = {}
  for (const b of brands) {
    const p = pickFor(b.options, mode)
    if (p) out[b.id] = planKey(p)
  }
  return out
}

type Range = { from: string; to: string }
const datedOf = (o: PlanOption | null): Range | null => (o && o.service !== "pickup" && o.estimate?.arrivalFrom && o.estimate.arrivalTo ? { from: o.estimate.arrivalFrom, to: o.estimate.arrivalTo } : null)

/** What a set of per-brand options adds up to: the delivery total and when the parcels arrive. */
export type OrderTotals = {
  /** Shopper currency, minor units, over the brands that are priced. */
  total: number
  /** Some brand isn't priced yet: the total is a floor ("from ₦X"). */
  partial: boolean
  /** Earliest start → latest end over the dated parcels (store pickup left out); null when none. */
  arrival: Range | null
  /** A parcel option with no arrival estimate, or an unpriced brand: the range covers only the rest. */
  undated: boolean
  /** Some brand is on store pickup (left out of the range: "Deliveries arrive by …"). */
  pickup: boolean
}

function totalsOf(entries: { option: PlanOption | null }[]): OrderTotals {
  let total = 0
  let partial = false
  let undated = false
  let pickup = false
  let arrival = null as Range | null
  for (const { option } of entries) {
    if (!option) {
      partial = true
      undated = true
      continue
    }
    total += optionCost(option)
    const d = datedOf(option)
    if (d) arrival = arrival ? { from: d.from < arrival.from ? d.from : arrival.from, to: d.to > arrival.to ? d.to : arrival.to } : d
    else if (option.service !== "pickup") undated = true
    else pickup = true
  }
  return { total, partial, arrival, undated, pickup }
}

export type OrderOption = OrderTotals & {
  /** The key each brand gets (brands with no parcel option keep their current choice). */
  picks: Record<string, string>
}

/** An order-level option: every brand on its cheapest (Standard) or fastest (Express) parcel option. */
export function orderOption(brands: PlanBrand[], mode: SpeedMode): OrderOption {
  const picks: Record<string, string> = {}
  const entries = brands.map((b) => {
    const p = pickFor(b.options, mode)
    if (p) picks[b.id] = planKey(p)
    return { option: p ?? b.chosen }
  })
  return { ...totalsOf(entries), picks }
}

/** The current per-brand choices, added up (the Custom option). */
export function currentTotals(brands: PlanBrand[]): OrderTotals {
  return totalsOf(brands.map((b) => ({ option: b.chosen })))
}

/** Express is offered only when some brand really has a faster parcel option than its cheapest. */
export function expressDiffers(brands: PlanBrand[]) {
  return brands.some((b) => {
    const c = pickFor(b.options, "cheapest")
    const f = pickFor(b.options, "fastest")
    return !!c && !!f && planKey(c) !== planKey(f)
  })
}

/** Brands whose fastest parcel option is their cheapest one: "Kente House ships Standard only". */
export function standardOnly(brands: PlanBrand[]): string[] {
  return brands
    .filter((b) => {
      const c = pickFor(b.options, "cheapest")
      const f = pickFor(b.options, "fastest")
      return !!c && !!f && planKey(c) === planKey(f)
    })
    .map((b) => b.name)
}

/** "Kente House ships Standard only", "2 brands ship Standard only"; null when none. */
export function standardOnlyLine(names: string[]) {
  if (names.length === 0) return null
  return names.length === 1 ? `${names[0]} ships Standard only` : `${names.length} brands ship Standard only`
}

/** Whether every brand with a parcel option is on what `mode` sets. */
export function matchesMode(brands: PlanBrand[], mode: SpeedMode) {
  const picks = picksFor(brands, mode)
  return Object.keys(picks).length > 0 && brands.every((b) => !(b.id in picks) || (b.chosen ? planKey(b.chosen) === picks[b.id] : false))
}

/** Which order-level option the current choices are: Standard, Express (when offered), else Custom. */
export function orderChoice(brands: PlanBrand[]): OrderChoice {
  if (matchesMode(brands, "cheapest")) return "standard"
  if (expressDiffers(brands) && matchesMode(brands, "fastest")) return "express"
  return "custom"
}

/**
 * The keys to set so the order starts on Standard: brands with no explicit choice (or one the quote
 * no longer offers) whose current option isn't their cheapest parcel option. An explicit choice is
 * never overwritten.
 */
export function standardDefaults(brands: PlanBrand[], explicit: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const b of brands) {
    const p = pickFor(b.options, "cheapest")
    if (!p) continue
    const mine = explicit[b.id]
    const offered = !!mine && (b.options ?? []).some((o) => o.available && (planKey(o) === mine || (o.service === mine && !o.courier)))
    if (offered) continue
    if (!b.chosen || planKey(b.chosen) !== planKey(p)) out[b.id] = planKey(p)
  }
  return out
}

/** "Everything arrives by Sat 12 Dec" / "Arrives by …" wording for an order-level option. */
export function arrivesWords(t: OrderTotals): string | null {
  if (!t.arrival) return null
  if (t.undated) return `Priced parcels arrive by ${formatDay(t.arrival.to)}`
  return `${t.pickup ? "Deliveries arrive" : "Everything arrives"} by ${formatDay(t.arrival.to)}`
}

/**
 * Express's subtitle. When it gets the whole order there sooner than Standard: "Everything arrives
 * by …". Otherwise (a Standard-only brand still arrives last) it names what it does speed up:
 * "2 parcels arrive sooner, by Thu 10 Dec" (the latest end among the brands it makes faster).
 */
export function expressWords(brands: PlanBrand[]): string | null {
  const standard = orderOption(brands, "cheapest")
  const express = orderOption(brands, "fastest")
  if (express.arrival && standard.arrival && express.arrival.to < standard.arrival.to) return arrivesWords(express)
  let n = 0
  let end: string | null = null
  for (const b of brands) {
    const c = pickFor(b.options, "cheapest")
    const f = pickFor(b.options, "fastest")
    if (!c || !f || planKey(c) === planKey(f)) continue
    n++
    const to = datedOf(f)?.to
    if (to && (!end || to > end)) end = to
  }
  if (n === 0) return arrivesWords(express)
  const head = n === 1 ? "1 parcel arrives sooner" : `${n} parcels arrive sooner`
  return end ? `${head}, by ${formatDay(end)}` : head
}

/** "Tue 9 and Fri 12 Dec", "Tue 30 Dec 2026 and Mon 5 Jan 2027"; the same split as formatRange. */
export function betweenWords(from: string, to: string) {
  return formatRange(from, to).replace(" – ", " and ")
}

/* ---------- "Your parcels" ---------- */

export type ParcelRow = {
  id: string
  name: string
  from: string | null
  kind: "delivery" | "pickup" | "unpriced"
  /** "arrives Wed 9 – Thu 11 Dec", "ready for pickup Wed 9 Dec", "arrival shown once priced". */
  words: string
  /** The chosen option's price (minor units) and whether it's free; null when unpriced. */
  price: number | null
  free: boolean
  /** "GIG Logistics" for a live courier rate. */
  via: string | null
  mark: "first" | "last" | null
}

/**
 * The parcels by expected arrival (latest day, then earliest), then store pickups, then brands not
 * priced yet. The first and last deliveries are marked when they differ.
 */
export function parcelRows(brands: PlanBrand[]): ParcelRow[] {
  const deliveries: { row: ParcelRow; from: string; to: string }[] = []
  const pickups: ParcelRow[] = []
  const rest: ParcelRow[] = []
  for (const b of brands) {
    const o = b.chosen
    const base = { id: b.id, name: b.name, from: b.from?.trim() || null, price: o ? optionCost(o) : null, free: !!o?.free, via: o?.courier?.name ?? null, mark: null as ParcelRow["mark"] }
    const d = datedOf(o)
    if (o?.service === "pickup") pickups.push({ ...base, kind: "pickup", words: o.estimate?.arrivalFrom ? `ready for pickup ${formatDay(o.estimate.arrivalFrom)}` : "ready for pickup once packed" })
    else if (d) deliveries.push({ row: { ...base, kind: "delivery", words: `arrives ${formatRange(d.from, d.to)}` }, from: d.from, to: d.to })
    else if (o) rest.push({ ...base, kind: "delivery", words: "arrival estimate unavailable" })
    else rest.push({ ...base, kind: "unpriced", words: "arrival shown once priced" })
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
  return [...deliveries.map((d) => d.row), ...pickups, ...rest]
}
