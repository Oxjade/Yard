import { canAdmin, needsRole, type AdminPermission, type AdminRole } from "./permissions"

/**
 * Courier readiness (docs/SHIPPING.md › Courier readiness): whether a brand's shoppers get live
 * courier prices at checkout, or the brand's own fixed Standard/Express rates. One rule, used by
 * checkout (server/shipping/courier-quote.ts courierBlocker), Studio's banner and Admin › Delivery ›
 * Courier readiness, so the three can't disagree. No I/O and no server-only: the UI and the tests
 * import it.
 */

export const COURIER_READINESS = ["ready", "no_profile", "no_pickup", "unverified", "outside_area", "couriers_off"] as const
export type CourierReadiness = (typeof COURIER_READINESS)[number]

export type ReadinessInput = {
  /** The connected courier service's id, or null when couriers are off on this deployment. */
  provider: string | null
  /** Countries the courier service collects in (courierConfig().originCountries). */
  originCountries: readonly string[]
  /** The brand's shipping profile origin country, or null when it has no shipping profile. */
  originCountry: string | null
  /** The brand's saved pickup address (courier_settings), or null. */
  settings: { provider: string | null; providerAddressCode: string | null; verifiedAt: Date | string | null; country: string } | null
}

/** The one classification. Order matters: it is the order courierBlocker has always checked in. */
export function courierReadiness(x: ReadinessInput): CourierReadiness {
  if (!x.provider) return "couriers_off"
  if (!x.originCountry) return "no_profile"
  if (!x.settings) return "no_pickup"
  if (!x.settings.providerAddressCode || x.settings.provider !== x.provider || !x.settings.verifiedAt) return "unverified"
  if (!x.originCountries.includes(x.originCountry) || !x.originCountries.includes(x.settings.country)) return "outside_area"
  return "ready"
}

/** How Admin lists each state. */
export const courierReadinessLabels: Record<CourierReadiness, string> = {
  ready: "Ready",
  no_profile: "No shipping settings",
  no_pickup: "No pickup address",
  unverified: "Address not verified",
  outside_area: "Ships from outside provider area",
  couriers_off: "Couriers off",
}

export const courierReadinessTone: Record<CourierReadiness, "success" | "attention" | "danger" | "muted"> = {
  ready: "success",
  no_profile: "attention",
  no_pickup: "attention",
  unverified: "attention",
  outside_area: "muted",
  couriers_off: "muted",
}

/* ---------- Who may act on a brand from Admin ---------- */

/**
 * A founding brand nobody has claimed: Yard staff run it, so Yard sets its pickup address. Every
 * other brand (claimed, or an ordinary brand) has an owner, who sets it in Studio.
 */
export const yardRunsBrand = (b: { founding: boolean; claimStatus: string }) => b.founding && b.claimStatus === "unclaimed"

/** Setting a Yard-run brand's pickup address: the founding-brand setup permission (Owner role). */
export const PICKUP_SET_PERMISSION: AdminPermission = "brands.founding"
/** Reminding a brand's owners to add it: emailing brands from Yard (Owner, Trust & safety, Support). */
export const PICKUP_REMIND_PERMISSION: AdminPermission = "brands.email"
/** One reminder per brand per 24 hours. */
export const PICKUP_REMIND_COOLDOWN_MS = 24 * 3600_000

export type PickupAction =
  | { kind: "none"; disabledReason?: undefined }
  | { kind: "set"; disabledReason?: string }
  | { kind: "remind"; disabledReason?: string; nextAt?: string }

/**
 * What Admin offers on a brand's row: nothing when it's ready (or couriers are off, or it ships
 * from outside the provider's area, which no address fixes); "Set pickup address" for a brand Yard
 * runs; "Remind owner" for a brand with an owner. `disabledReason` says why this admin can't.
 */
export function pickupActionFor(b: { founding: boolean; claimStatus: string; status: CourierReadiness; remindedAt?: string | null }, role: AdminRole | null, now = Date.now()): PickupAction {
  if (b.status === "ready" || b.status === "couriers_off" || b.status === "outside_area") return { kind: "none" }
  if (yardRunsBrand(b)) {
    if (!role) return { kind: "set", disabledReason: "Sign in with an admin account." }
    return canAdmin(role, PICKUP_SET_PERMISSION) ? { kind: "set" } : { kind: "set", disabledReason: needsRole(PICKUP_SET_PERMISSION) }
  }
  if (!role) return { kind: "remind", disabledReason: "Sign in with an admin account." }
  if (!canAdmin(role, PICKUP_REMIND_PERMISSION)) return { kind: "remind", disabledReason: needsRole(PICKUP_REMIND_PERMISSION) }
  const at = b.remindedAt ? Date.parse(b.remindedAt) : NaN
  if (Number.isFinite(at) && now - at < PICKUP_REMIND_COOLDOWN_MS) {
    const nextAt = new Date(at + PICKUP_REMIND_COOLDOWN_MS).toISOString()
    return { kind: "remind", disabledReason: "Reminded in the last 24 hours. One reminder a day per brand.", nextAt }
  }
  return { kind: "remind" }
}

/** "12 of 18 brands use live courier prices". */
export function readinessSummary(rows: { status: CourierReadiness }[]) {
  const ready = rows.filter((r) => r.status === "ready").length
  return { ready, total: rows.length, line: `${ready} of ${rows.length} ${rows.length === 1 ? "brand uses" : "brands use"} live courier prices` }
}
