import { canAdmin, needsRole, type AdminPermission, type AdminRole } from "./permissions"

/**
 * Courier readiness (docs/SHIPPING.md › Courier readiness): whether a brand's courier pickup address
 * is ready (its own verified address, or Yard's city point), and so how checkout prices its
 * shoppers (`shopperPricing`). One rule, used by checkout (server/shipping/courier-quote.ts),
 * Studio's banner and Admin › Delivery › Courier readiness, so the three can't disagree. No I/O and
 * no server-only: the UI and the tests import it.
 */

/**
 * `city_default`: ready for live courier prices from Yard's pickup point for the brand's city
 * (lib/city-points.ts), not the brand's own spot. Checkout quotes it exactly like `ready`; Admin and
 * Studio show it apart, so the brand is still asked for its exact spot.
 */
export const COURIER_READINESS = ["ready", "city_default", "no_profile", "no_pickup", "unverified", "outside_area", "couriers_off"] as const
export type CourierReadiness = (typeof COURIER_READINESS)[number]

export type ReadinessInput = {
  /** The connected courier service's id, or null when couriers are off on this deployment. */
  provider: string | null
  /** Countries the courier service collects in (courierConfig().originCountries). */
  originCountries: readonly string[]
  /** The brand's shipping profile origin country, or null when it has no shipping profile. */
  originCountry: string | null
  /** The brand's saved pickup address (courier_settings), or null. */
  settings: { provider: string | null; providerAddressCode: string | null; verifiedAt: Date | string | null; country: string; source?: string | null } | null
}

/** The one classification. Order matters: it is the order courierBlocker has always checked in. */
export function courierReadiness(x: ReadinessInput): CourierReadiness {
  if (!x.provider) return "couriers_off"
  if (!x.originCountry) return "no_profile"
  if (!x.settings) return "no_pickup"
  if (!x.settings.providerAddressCode || x.settings.provider !== x.provider || !x.settings.verifiedAt) return "unverified"
  if (!x.originCountries.includes(x.originCountry) || !x.originCountries.includes(x.settings.country)) return "outside_area"
  if (x.settings.source === "city_default") return "city_default"
  return "ready"
}

/** Shoppers get live courier prices at checkout: the brand's own verified address, or Yard's city point. */
export const quotesLive = (s: CourierReadiness) => s === "ready" || s === "city_default"

/** The states a pickup address fixes: no shipping settings yet, no pickup address, or one not verified. */
export const STAND_IN_STATES: readonly CourierReadiness[] = ["no_profile", "no_pickup", "unverified"]

/** How checkout prices a brand's shoppers (shopperPricing). */
export type ShopperPricing = "live" | "stand_in" | "own_rates"

/**
 * How checkout prices a brand's shoppers (docs/SHIPPING.md › Courier readiness):
 *  - "live": courier prices from the brand's verified pickup address, or Yard's city point (ready, city_default);
 *  - "stand_in": a brand shipping from the courier area with no verified address of its own
 *    (no_profile, no_pickup, unverified) still gets courier prices, from Yard's verified city point
 *    in its state, else Yard's own courier price by state; nothing for the brand to do first;
 *  - "own_rates": the brand's own Standard/Express rates (couriers off, or it ships from outside the
 *    courier area, which no address fixes).
 * `shipsFromArea`: the brand's shipping origin (and its saved pickup country, if any) is a country
 * the courier collects in. Readiness checks the address before the area, so an outside-area brand
 * with no address reads `no_pickup`; this keeps it on its own rates.
 */
export function shopperPricing(s: CourierReadiness, shipsFromArea: boolean): ShopperPricing {
  if (quotesLive(s)) return "live"
  if (STAND_IN_STATES.includes(s) && shipsFromArea) return "stand_in"
  return "own_rates"
}

/** Whether a brand ships from the courier area: its shipping origin (no profile yet: its own country) and any saved pickup country. */
export const shipsFromCourierArea = (x: { originCountries: readonly string[]; originCountry: string | null; settingsCountry?: string | null }) =>
  !!x.originCountry && x.originCountries.includes(x.originCountry) && (!x.settingsCountry || x.originCountries.includes(x.settingsCountry))

/** How Admin lists each state. */
export const courierReadinessLabels: Record<CourierReadiness, string> = {
  ready: "Ready",
  city_default: "Using city pickup point",
  no_profile: "No shipping settings",
  no_pickup: "No pickup address",
  unverified: "Address not verified",
  outside_area: "Ships from outside provider area",
  couriers_off: "Couriers off",
}

/** The list's words for a row: "Using Lagos pickup point" names the city. */
export const readinessLabel = (r: { status: CourierReadiness; cityPoint?: { city: string } | null }) => (r.status === "city_default" && r.cityPoint ? `Using ${r.cityPoint.city} pickup point` : courierReadinessLabels[r.status])

export const courierReadinessTone: Record<CourierReadiness, "success" | "info" | "attention" | "danger" | "muted"> = {
  ready: "success",
  city_default: "info",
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

/**
 * Yard setting a brand's pickup address itself (Admin › Delivery › Courier readiness), for any brand:
 * undefined when this admin may, else why not. Not offered where an address can't help (couriers off,
 * ships from outside the area).
 */
export function pickupSetBlock(b: { status: CourierReadiness }, role: AdminRole | null): string | undefined {
  if (b.status === "couriers_off" || b.status === "outside_area") return "An address can't help here."
  if (!role) return "Sign in with an admin account."
  return canAdmin(role, PICKUP_SET_PERMISSION) ? undefined : needsRole(PICKUP_SET_PERMISSION)
}

/** "12 of 18 brands use live courier prices (3 from a city pickup point)". City points count: their shoppers get live prices. */
export function readinessSummary(rows: { status: CourierReadiness }[]) {
  const cityDefault = rows.filter((r) => r.status === "city_default").length
  const ready = rows.filter((r) => quotesLive(r.status)).length
  const tail = cityDefault ? ` (${cityDefault} from a city pickup point)` : ""
  return { ready, cityDefault, total: rows.length, line: `${ready} of ${rows.length} ${rows.length === 1 ? "brand uses" : "brands use"} live courier prices${tail}` }
}

/* ---------- Location link (docs/SHIPPING.md › Courier readiness › Location link) ---------- */

/** What a brand's own pickup address fixes (or, on a city point, makes exact): the location link is offered for these states only. */
export const PICKUP_LINK_STATUSES: readonly CourierReadiness[] = ["no_pickup", "unverified", "city_default"]
/** A location link works once and for this many days. */
export const PICKUP_LINK_DAYS = 7

/**
 * Sending or copying a brand's location link. A founding brand nobody has claimed is Yard's to set
 * up, so the link (which sets its address) needs the founding-brand permission, as setting it
 * yourself does; every other brand needs the permission to email brands.
 */
export const pickupLinkPermission = (b: { founding: boolean; claimStatus: string }): AdminPermission => (yardRunsBrand(b) ? PICKUP_SET_PERMISSION : PICKUP_REMIND_PERMISSION)

export type PickupLinkAction =
  | { offered: false }
  | { offered: true; permission: AdminPermission; send: { disabledReason?: string; nextAt?: string }; copy: { disabledReason?: string } }

/**
 * "Send location link" and "Copy link" on a brand's row. Offered while the brand has no verified
 * pickup address. Sending needs an email on file and shares the one-email-a-day-per-brand window
 * with "Remind owner"; copying makes a new link (it never re-shows an old one, which is stored only
 * as a hash) and has no daily window.
 */
export function pickupLinkFor(b: { founding: boolean; claimStatus: string; status: CourierReadiness; remindedAt?: string | null; contacts: number; shipsFromArea?: boolean }, role: AdminRole | null, now = Date.now()): PickupLinkAction {
  // A brand shipping from outside the courier area reads "no pickup" first (checkout's order), but no address fixes it.
  if (!PICKUP_LINK_STATUSES.includes(b.status) || b.shipsFromArea === false) return { offered: false }
  const permission = pickupLinkPermission(b)
  const blocked = !role ? "Sign in with an admin account." : !canAdmin(role, permission) ? needsRole(permission) : null
  if (blocked) return { offered: true, permission, send: { disabledReason: blocked }, copy: { disabledReason: blocked } }
  const at = b.remindedAt ? Date.parse(b.remindedAt) : NaN
  const send: { disabledReason?: string; nextAt?: string } =
    b.contacts < 1
      ? { disabledReason: "There's no email address on file for this brand. Copy the link and send it another way." }
      : Number.isFinite(at) && now - at < PICKUP_REMIND_COOLDOWN_MS
        ? { disabledReason: "Emailed in the last 24 hours. One email a day per brand.", nextAt: new Date(at + PICKUP_REMIND_COOLDOWN_MS).toISOString() }
        : {}
  return { offered: true, permission, send, copy: {} }
}

/** "Link sent 2 Dec, 14:05 to 2 people · expires 9 Dec" (or copied, used, expired), for the brand's tray. */
export function pickupLinkLine(l: { via: "email" | "copy"; at: string; emailed: number; expiresAt: string; state: "active" | "used" | "expired"; usedAt: string | null }, fmt: (iso: string) => string, fmtDay: (iso: string) => string): string {
  const sent = l.via === "email" ? `Link sent ${fmt(l.at)} to ${l.emailed === 1 ? "1 person" : `${l.emailed} people`}` : `Link copied ${fmt(l.at)}`
  if (l.state === "used") return `${sent} · used ${l.usedAt ? fmt(l.usedAt) : ""}`.trimEnd()
  if (l.state === "expired") return `${sent} · expired or replaced`
  return `${sent} · expires ${fmtDay(l.expiresAt)}`
}

/* ---------- City pickup points (docs/SHIPPING.md › City pickup points) ---------- */

/**
 * Managing Yard's city pickup points and putting brands on them: the founding-brand setup
 * permission (Owner role only). Applying a point writes a brand's courier pickup address and emails
 * its owners a location link, which is Yard setting up a brand's delivery; no narrower existing
 * permission covers writing another brand's address (shipping.resolve is for delivery issues,
 * brands.email only sends mail). Every admin who sees Delivery (shipping.view) can read the points.
 */
export const CITY_POINT_PERMISSION: AdminPermission = "brands.founding"

export type CityPointAction = { offered: false } | { offered: true; city: string; disabledReason?: string }

/**
 * "Use Lagos pickup point" in a brand's readiness tray: offered while the brand has no pickup
 * address at all and a verified point exists for its city (`cityMatch`, from the server's rule).
 */
export function cityPointActionFor(r: { status: CourierReadiness; cityMatch?: { city: string } | null }, role: AdminRole | null): CityPointAction {
  if (r.status !== "no_pickup" || !r.cityMatch) return { offered: false }
  if (!role) return { offered: true, city: r.cityMatch.city, disabledReason: "Sign in with an admin account." }
  return canAdmin(role, CITY_POINT_PERMISSION) ? { offered: true, city: r.cityMatch.city } : { offered: true, city: r.cityMatch.city, disabledReason: needsRole(CITY_POINT_PERMISSION) }
}
