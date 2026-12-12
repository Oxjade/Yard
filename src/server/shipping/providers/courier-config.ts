import { parseCourierExclude } from "../courier-core"
import { shipbubbleKeyKind, SHIPBUBBLE_BASE } from "./shipbubble-core"

/**
 * Courier aggregator configuration (docs/SHIPPING.md), from the environment only. No server-only
 * and no import-time parsing: env.ts runs `courierConfigProblems` at boot (every problem listed at
 * once, fatal in production like the payment keys), and the shipping code reads `courierConfig()`
 * at request time. Keys never leave the server and are never logged.
 *
 *   YARD_SHIPPING_PROVIDER      off (default) | shipbubble | topship
 *   SHIPBUBBLE_API_KEY          sb_prod_… (live) or sb_sandbox_… (test)
 *   SHIPBUBBLE_WEBHOOK_SECRET   optional: an extra key x-ship-signature is checked with (the API key, which Shipbubble signs with, always counts)
 *   SHIPBUBBLE_API_BASE         optional: default https://api.shipbubble.com/v1 (a local mock in tests)
 *   TOPSHIP_API_KEY             reserved: the Topship adapter isn't available (its API docs aren't public)
 *   YARD_COURIER_ABSORB_CAP     optional: minor units Yard absorbs silently when a re-quote costs more (default 100000 = ₦1,000)
 *   YARD_COURIER_WALLET_LOW     optional: alert Admin under this wallet balance, minor units (default 2000000 = ₦20,000)
 *   YARD_COURIER_QUOTE_MINUTES  optional: how long a shopper's courier price is held (default 30, 5–120)
 *   YARD_COURIER_HANDLING_MINOR optional: Yard's courier handling charge added to every live courier price the
 *                               shopper sees, minor units (default 10000 = ₦100; 0 turns it off). It pays the
 *                               Bachs payout fee of a per-order courier wallet top-up (courier-topup.ts).
 *   YARD_COURIER_EXCLUDE        optional: couriers Yard never offers, comma-separated courier ids or names,
 *                               case-insensitive ("gigl, DHL Express"). Dropped before Yard picks Standard
 *                               (cheapest) and Express (fastest) from the provider's rates.
 *   YARD_COURIER_TOPUP_DAILY_MAX_MINOR  optional: the most the automatic courier wallet top-ups may send from
 *                               Yard's Bachs balance in one Lagos day, minor units (default 10000000 = ₦100,000)
 *   YARD_COURIER_FALLBACK_SAME_STATE   optional: Yard's own courier price when the courier service can't be asked
 *                               for a live rate (down, slow, past the request's time budget) or the brand has no
 *                               verified point to quote from, sender and shopper in the same state, for a parcel up
 *                               to YARD_COURIER_FALLBACK_INCLUDED_GRAMS: the TOTAL the shopper pays, handling
 *                               included, minor units (default 350000 = ₦3,500; 1 to 3 days in transit)
 *   YARD_COURIER_FALLBACK_OTHER_STATE  optional: the same, other states or a state Yard can't tell (default
 *                               900000 = ₦9,000; 2 to 5 days in transit). Never free, never the brand's own flat rates.
 *                               Booking re-quotes such an order and books the cheapest courier (courier-book.ts).
 *   YARD_COURIER_FALLBACK_INCLUDED_GRAMS  optional: the parcel weight the two prices above cover (default 2000 = 2 kg)
 *   YARD_COURIER_FALLBACK_PER_KG_SAME_STATE   optional: added to the same-state price per started kilogram above
 *                               that, minor units (default 50000 = ₦500)
 *   YARD_COURIER_FALLBACK_PER_KG_OTHER_STATE  optional: the same for the other-state price (default 150000 = ₦1,500)
 *   YARD_COURIER_FROM           optional: the "from" price a courier brand shows before the shopper's address is
 *                               known (product pages) when the shopper is in the brand's state or Yard can't tell,
 *                               minor units (default 270000 = ₦2,700; the cheapest measured Lagos → Lagos price was
 *                               ₦2,615 with handling)
 *   YARD_COURIER_FROM_OTHER_STATE  optional: the same for a shopper in another state (default 400000 = ₦4,000)
 */

export type CourierConfig = {
  provider: "off" | "shipbubble"
  shipbubble: { apiKey: string; webhookSecrets: string[]; apiBase: string; sandbox: boolean } | null
  absorbCapMinor: number
  walletLowMinor: number
  quoteTtlMs: number
  /** Yard's handling charge on each live courier price (minor units, provider currency): Yard revenue, not courier money. */
  handlingMinor: number
  /** YARD_COURIER_EXCLUDE, lower-cased: couriers never offered (matched against a rate's courier id and name). */
  exclude: string[]
  /** Daily ceiling for automatic courier wallet top-ups from Yard's Bachs balance (minor units). */
  topupDailyMaxMinor: number
  /** The currency the provider prices and charges in (Shipbubble: NGN). Courier rates are offered only in it. */
  currency: "NGN"
  /** Countries a brand can ship from with this provider (Shipbubble serves the account's country of origin only). */
  originCountries: string[]
  /** Yard's own courier price (shopper total, handling included, provider currency) when no live rate is available: same state. */
  fallbackSameStateMinor: number
  /** The same, for other states (or a state Yard can't tell). */
  fallbackOtherStateMinor: number
  /** The parcel weight (grams) the two fallback prices cover; each started kilogram above it adds the per-kg price. */
  fallbackIncludedGrams: number
  /** Added to the same-state fallback price per started kilogram above fallbackIncludedGrams. */
  fallbackPerKgSameStateMinor: number
  /** The same for the other-state fallback price. */
  fallbackPerKgOtherStateMinor: number
  /** The "from" price (provider currency) a courier brand shows before the address is known: shopper in the brand's state, or unknown. */
  fromMinor: number
  /** The same, for a shopper in another state. */
  fromOtherStateMinor: number
}

type Env = Record<string, string | undefined>
const blank = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined)

function intIn(env: Env, name: string, def: number, min: number, max: number, problems: string[]) {
  const v = blank(env[name])
  if (v === undefined) return def
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) {
    problems.push(`${name} must be a whole number from ${min} to ${max}`)
    return def
  }
  return n
}

/** Every problem with the courier settings, for the boot check. `ctx.dev` relaxes https for a local mock. */
export function courierConfigProblems(env: Env, ctx: { dev: boolean; allowHttp?: boolean }): string[] {
  return readCourierConfig(env, ctx).problems
}

export function readCourierConfig(env: Env, ctx: { dev: boolean; allowHttp?: boolean }): { config: CourierConfig; problems: string[] } {
  const problems: string[] = []
  const raw = (blank(env.YARD_SHIPPING_PROVIDER) ?? "off").toLowerCase()
  const absorbCapMinor = intIn(env, "YARD_COURIER_ABSORB_CAP", 100_000, 0, 100_000_000, problems)
  const walletLowMinor = intIn(env, "YARD_COURIER_WALLET_LOW", 2_000_000, 0, 10_000_000_000, problems)
  const quoteTtlMs = intIn(env, "YARD_COURIER_QUOTE_MINUTES", 30, 5, 120, problems) * 60_000
  const handlingMinor = intIn(env, "YARD_COURIER_HANDLING_MINOR", 10_000, 0, 10_000_000, problems)
  const topupDailyMaxMinor = intIn(env, "YARD_COURIER_TOPUP_DAILY_MAX_MINOR", 10_000_000, 0, 10_000_000_000, problems)
  const exclude = parseCourierExclude(env.YARD_COURIER_EXCLUDE)
  problems.push(...exclude.problems)
  const fallbackSameStateMinor = intIn(env, "YARD_COURIER_FALLBACK_SAME_STATE", 350_000, 1, 100_000_000, problems)
  const fallbackOtherStateMinor = intIn(env, "YARD_COURIER_FALLBACK_OTHER_STATE", 900_000, 1, 100_000_000, problems)
  const fallbackIncludedGrams = intIn(env, "YARD_COURIER_FALLBACK_INCLUDED_GRAMS", 2_000, 0, 1_000_000, problems)
  const fallbackPerKgSameStateMinor = intIn(env, "YARD_COURIER_FALLBACK_PER_KG_SAME_STATE", 50_000, 0, 100_000_000, problems)
  const fallbackPerKgOtherStateMinor = intIn(env, "YARD_COURIER_FALLBACK_PER_KG_OTHER_STATE", 150_000, 0, 100_000_000, problems)
  const fromMinor = intIn(env, "YARD_COURIER_FROM", 270_000, 1, 100_000_000, problems)
  const fromOtherStateMinor = intIn(env, "YARD_COURIER_FROM_OTHER_STATE", 400_000, 1, 100_000_000, problems)
  // The fallback is a delivery price with Yard's handling charge inside it: it can't be less than the charge.
  if (fallbackSameStateMinor < handlingMinor) problems.push("YARD_COURIER_FALLBACK_SAME_STATE must be at least YARD_COURIER_HANDLING_MINOR (the fallback price includes it)")
  if (fallbackOtherStateMinor < fallbackSameStateMinor) problems.push("YARD_COURIER_FALLBACK_OTHER_STATE must be at least YARD_COURIER_FALLBACK_SAME_STATE")
  if (fromOtherStateMinor < fromMinor) problems.push("YARD_COURIER_FROM_OTHER_STATE must be at least YARD_COURIER_FROM")
  const base: CourierConfig = { provider: "off", shipbubble: null, absorbCapMinor, walletLowMinor, quoteTtlMs, handlingMinor, exclude: exclude.list, topupDailyMaxMinor, currency: "NGN", originCountries: ["NG"], fallbackSameStateMinor, fallbackOtherStateMinor, fallbackIncludedGrams, fallbackPerKgSameStateMinor, fallbackPerKgOtherStateMinor, fromMinor, fromOtherStateMinor }

  if (raw !== "off" && raw !== "shipbubble" && raw !== "topship") {
    problems.push("YARD_SHIPPING_PROVIDER must be off, shipbubble or topship")
    return { config: base, problems }
  }
  if (raw === "topship") {
    problems.push("YARD_SHIPPING_PROVIDER=topship isn't available: Topship's API documentation isn't public, so there is no Topship adapter yet (docs/SHIPPING.md). Use shipbubble or off")
    return { config: base, problems }
  }
  if (raw === "off") return { config: base, problems }

  const key = blank(env.SHIPBUBBLE_API_KEY)
  const kind = key ? shipbubbleKeyKind(key) : null
  if (!key) problems.push("YARD_SHIPPING_PROVIDER=shipbubble needs SHIPBUBBLE_API_KEY (sb_prod_… for real bookings, sb_sandbox_… for tests)")
  else if (!kind) problems.push("SHIPBUBBLE_API_KEY must be a Shipbubble API key (sb_prod_… or sb_sandbox_…)")
  let apiBase = SHIPBUBBLE_BASE
  const baseRaw = blank(env.SHIPBUBBLE_API_BASE)
  if (baseRaw) {
    try {
      const u = new URL(baseRaw)
      if (u.protocol !== "https:" && !(u.protocol === "http:" && (ctx.dev || ctx.allowHttp))) problems.push("SHIPBUBBLE_API_BASE must start with https://")
      else apiBase = u.toString().replace(/\/+$/, "")
    } catch {
      problems.push("SHIPBUBBLE_API_BASE must be a URL (default https://api.shipbubble.com/v1)")
    }
  }
  const hook = blank(env.SHIPBUBBLE_WEBHOOK_SECRET)
  if (hook && hook.length < 16) problems.push("SHIPBUBBLE_WEBHOOK_SECRET must be at least 16 characters (or leave it unset: Shipbubble signs webhooks with the API key)")
  if (problems.length || !key || !kind) return { config: base, problems }
  return {
    config: { ...base, provider: "shipbubble", shipbubble: { apiKey: key, webhookSecrets: [...new Set([hook, key].filter((x): x is string => !!x))], apiBase, sandbox: kind === "sandbox" } },
    problems,
  }
}
