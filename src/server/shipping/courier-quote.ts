import "server-only"
import { forwardGeocode } from "../geo/forward"
import { courierAddressLine } from "./address-line"
import { and, desc, eq, gt, inArray, lt } from "drizzle-orm"
import type { CurrencyCode } from "@/config/markets"
import { courierReadiness, shipsFromCourierArea, shopperPricing, STAND_IN_STATES, type CourierReadiness } from "@/lib/courier-readiness"
import { convert } from "@/lib/money"
import { memo, invalidateMemo } from "../cache"
import { db } from "../db"
import { catalogProducts } from "../db/schema/catalog"
import { courierCityPoints, courierEvents, courierQuotes, courierSettings } from "../db/schema/courier"
import { newId } from "../ids"
import { log } from "../log"
import { COURIER_PROVIDER_PREFIX, COURIER_TIER_LABEL, courierOptionKey, pickCourierTiers, pickupDateFor, quoteCacheKey } from "./courier-core"
import { COURIER_FALLBACK_COURIER_ID, COURIER_FALLBACK_KEY, COURIER_FALLBACK_NAME, COURIER_FALLBACK_QUOTE_ID, COURIER_FALLBACK_SERVICE_CODE, fallbackAmounts, fallbackCourierQuote } from "./courier-fallback"
import { brandCity, brandState, standInPointFor, type CourierStandIn, type StandInPoint } from "./courier-stand-in"
import type { BrandShipping } from "./profile"
import { courierConfig, getCourier } from "./providers"
import type { CourierConfig } from "./providers/courier-config"
import { CourierError, type CourierAddress, type CourierProvider, type CourierRate, type Parcel } from "./providers/courier-types"
import type { QuoteOption } from "./providers/types"

/**
 * Live courier rates for one brand group (docs/SHIPPING.md). Every brand shipping from a country the
 * provider serves (Nigeria) ships by courier once a courier aggregator is connected: from its own
 * verified pickup address or Yard's city point when it has one, else from a stand-in sender
 * (courier-stand-in.ts: Yard's verified point in its state, else Yard's own courier price by state),
 * with nothing for the brand to do first. Live rates need the checkout to charge in the provider's
 * currency (NGN) and the shopper's full address. Anything going wrong (the provider down or slow,
 * the address refused, no door-to-door courier, past the request's time budget) leaves no live
 * options, and Yard's own courier price for the address is offered instead (`fallback`,
 * courier-fallback.ts); the brand's fixed parcel rates never are. Before the address, a courier
 * brand ships by courier whatever the shopper's currency, with a "from" price for product pages
 * (`from`, YARD_COURIER_FROM). Prices are held for YARD_COURIER_QUOTE_MINUTES (courier_quotes), so
 * the price shown is the price charged.
 */

/** `lat`/`lng`: the shopper's device location, when they filled the address from it ("Use my current location"). */
export type ShopperAddress = { name: string; email: string; phone: string; line1: string; city: string; region?: string; postcode?: string; country: string; lat?: number; lng?: number }

type SettingsRow = typeof courierSettings.$inferSelect

export function invalidateCourierSettings(brandId: string) {
  invalidateMemo(`courier:settings:${brandId}`)
}

export function courierSettingsFor(brandId: string): Promise<SettingsRow | null> {
  return memo(`courier:settings:${brandId}`, 30_000, async () => {
    const d = await db()
    const [row] = await d.select().from(courierSettings).where(eq(courierSettings.brandId, brandId)).limit(1)
    return row ?? null
  })
}

/**
 * What stands between this brand and a rider collecting from its own spot (null when nothing does).
 * One rule: src/lib/courier-readiness.ts. A brand shipping from outside the courier area reads as
 * outside the area even before it has an address (no address fixes that).
 */
export function courierBlocker(s: { profile: { originCountry: string | null } }, settings: SettingsRow | null, provider: CourierProvider | null): string | null {
  const cfg = courierConfig()
  const state = courierReadiness({ provider: provider?.id ?? null, originCountries: cfg.originCountries, originCountry: s.profile.originCountry, settings })
  const area = shipsFromCourierArea({ originCountries: cfg.originCountries, originCountry: s.profile.originCountry, settingsCountry: settings?.country })
  return courierBlockerText(STAND_IN_STATES.includes(state) && !area ? "outside_area" : state, provider?.label ?? "", cfg.originCountries)
}

/**
 * The sentence Studio shows for a readiness state (null when ready). Without a verified address of
 * its own a brand's shoppers already get courier prices (courier-stand-in.ts); the address is for
 * the rider.
 */
export function courierBlockerText(state: CourierReadiness, providerLabel: string, originCountries: readonly string[]): string | null {
  switch (state) {
    case "ready":
    case "city_default":
      // Yard's city pickup point is a verified pickup address: checkout quotes it like the brand's own.
      return null
    case "couriers_off":
      return "No courier service is connected on Yard yet."
    case "no_profile":
    case "no_pickup":
      return "Shoppers already get courier prices. Add your pickup address so a rider knows where to collect."
    case "unverified":
      return `Shoppers already get courier prices. Your pickup address isn't verified with ${providerLabel} yet: save it again so a rider knows where to collect.`
    case "outside_area":
      return `${providerLabel} collects in ${originCountries.join(", ")} only.`
  }
}

/* ---------- Receiver address codes (cached a day per address) ---------- */

type ReceiverHit = { code: string; lat: number | null; lng: number | null }
const receiverCodes = new Map<string, ReceiverHit & { at: number }>()
/** Validations in flight: a bag of several brands quoted at once validates the shopper's address once. */
const receiverPending = new Map<string, Promise<ReceiverHit>>()
const RECEIVER_TTL = 24 * 3600_000

export const oneLineAddress = (a: { line1: string; city: string; region?: string | null; postcode?: string | null }) => [a.line1, a.city, a.region, a.postcode].map((x) => x?.trim()).filter(Boolean).join(", ")

/** The provider's code for the shopper's address, and where it geocoded it (when it said). */
async function receiverCode(p: CourierProvider, a: CourierAddress, fresh = false): Promise<ReceiverHit> {
  // Coordinates are part of the address: the same words at another spot validate (and price) again.
  const at = a.lat != null && a.lng != null ? `${a.lat.toFixed(5)},${a.lng.toFixed(5)}` : ""
  const key = quoteCacheKey([p.id, a.name.toLowerCase(), a.email.toLowerCase(), a.phone.replace(/\D/g, ""), a.address.toLowerCase().replace(/\s+/g, " "), at])
  const hit = receiverCodes.get(key)
  if (hit && !fresh && Date.now() - hit.at < RECEIVER_TTL) return hit
  const pending = fresh ? undefined : receiverPending.get(key)
  if (pending) return pending
  const run = (async () => {
    const v = await p.validateAddress(a)
    if (receiverCodes.size > 5000) receiverCodes.clear()
    // Where the provider geocoded it, else where the shopper's device said they are.
    const geo = v.lat != null && v.lng != null ? { lat: v.lat, lng: v.lng } : a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : { lat: null, lng: null }
    const next = { code: v.code, ...geo, at: Date.now() }
    receiverCodes.set(key, next)
    return next
  })()
  receiverPending.set(key, run)
  // A refused or failed validation isn't remembered: the next price check asks again.
  return run.finally(() => {
    if (receiverPending.get(key) === run) receiverPending.delete(key)
  })
}

/* ---------- Parcels ---------- */

export type ParcelLine = { productId: string; qty: number; unitMinor: number; currency: string }

/** The parcel: each product's own packed weight when it has one, else the brand's default weight per piece; the brand's box size. */
export async function parcelFor(settings: ParcelSettings, lines: ParcelLine[], providerCurrency: CurrencyCode): Promise<Parcel> {
  const ids = [...new Set(lines.map((l) => l.productId))]
  const d = await db()
  const rows = ids.length ? await d.select({ id: catalogProducts.id, title: catalogProducts.title, weight: catalogProducts.weightGrams }).from(catalogProducts).where(inArray(catalogProducts.id, ids)) : []
  const byId = new Map(rows.map((r) => [r.id, r]))
  return {
    items: lines.map((l) => {
      const p = byId.get(l.productId)
      const title = (p?.title ?? "Fashion item").slice(0, 100)
      return {
        name: title,
        description: title,
        unitWeightGrams: p?.weight ?? settings.parcelWeightGrams,
        unitAmountMinor: convert(l.unitMinor, l.currency as CurrencyCode, providerCurrency),
        quantity: l.qty,
      }
    }),
    lengthCm: settings.parcelLengthCm,
    widthCm: settings.parcelWidthCm,
    heightCm: settings.parcelHeightCm,
  }
}

/* ---------- Failures (Admin › Delivery) ---------- */

/** One row per kind, brand and 10 minutes at most, so a provider outage doesn't flood the log. */
export async function noteCourierFailure(provider: string, kind: "quote_failed" | "book_failed" | "track_failed" | "wallet_failed", e: unknown, ref: { brandId?: string; orderRefId?: string; shipmentId?: string } = {}) {
  const detail = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300)
  const bucket = Math.floor(Date.now() / 600_000)
  try {
    const d = await db()
    await d
      .insert(courierEvents)
      .values({ id: newId("cev"), provider, kind, eventKey: `${kind}:${ref.orderRefId ?? ref.brandId ?? "-"}:${bucket}`, orderRefId: ref.orderRefId ?? null, shipmentId: ref.shipmentId ?? null, status: e instanceof CourierError ? e.kind : null, detail })
      .onConflictDoNothing()
  } catch (err) {
    log.warn(`[yard] couriers: couldn't record a ${kind}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/* ---------- Quotes ---------- */

export type CourierQuoteResult = {
  options: QuoteOption[]
  atCheckout: boolean
  /**
   * With an address: Yard's own courier price for it (courier-fallback.ts), offered when there's no
   * live rate (courierDelivery) and honoured at Place order for a shopper who chose it.
   */
  fallback?: QuoteOption
  /** Before the address: the "from" price (YARD_COURIER_FROM) a product page shows for a courier brand. */
  from?: QuoteOption
}

type StoredQuote = typeof courierQuotes.$inferSelect
type PickupPlace = Pick<SettingsRow, "state" | "city">
/** What a quote reads from the brand's courier settings besides the sender: the parcel used when a product has no weight, and the box. */
export type ParcelSettings = Pick<SettingsRow, "parcelWeightGrams" | "parcelLengthCm" | "parcelWidthCm" | "parcelHeightCm">

/**
 * Yard's own courier price for an address (YARD_COURIER_FALLBACK_SAME_STATE / _OTHER_STATE by the
 * pickup's and the shopper's states), as one Standard courier option. Its courier choice is marked
 * as the fallback (quote "fallback", courier "auto"), so booking re-quotes and books a courier then;
 * for a brand priced from a stand-in sender, also with `standIn`.
 */
export function fallbackCourierOption(providerId: string, cfg: Pick<CourierConfig, "currency" | "handlingMinor" | "fallbackSameStateMinor" | "fallbackOtherStateMinor" | "quoteTtlMs">, pickup: PickupPlace, a: Pick<ShopperAddress, "city" | "region" | "lat" | "lng">, now: number, standIn: CourierStandIn | null = null): QuoteOption {
  const fb = fallbackCourierQuote({ state: pickup.state, city: pickup.city }, { state: a.region, city: a.city }, cfg)
  const split = fallbackAmounts(fb.priceMinor, cfg.handlingMinor)
  return {
    methodId: `courier:${COURIER_FALLBACK_QUOTE_ID}:${COURIER_FALLBACK_KEY}`,
    key: COURIER_FALLBACK_KEY,
    service: "standard",
    label: COURIER_TIER_LABEL.standard,
    available: true,
    price: { amount: fb.priceMinor, currency: cfg.currency },
    free: false,
    transit: fb.transit,
    providerId: `${COURIER_PROVIDER_PREFIX}${providerId}`,
    guaranteed: false as const,
    courier: {
      provider: providerId,
      quoteId: COURIER_FALLBACK_QUOTE_ID,
      courierId: COURIER_FALLBACK_COURIER_ID,
      serviceCode: COURIER_FALLBACK_SERVICE_CODE,
      name: COURIER_FALLBACK_NAME,
      image: null,
      eta: null,
      expiresAt: new Date(now + cfg.quoteTtlMs).toISOString(),
      amountMinor: split.amountMinor,
      handlingMinor: split.handlingMinor,
      currency: cfg.currency,
      tier: "standard",
      receiver: a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : null,
      ...(standIn ? { standIn } : {}),
    },
  }
}

/** A courier brand before the address: "Courier delivery from ₦2,600" (YARD_COURIER_FROM), with Yard's transit days for the shopper's city when it's known. */
export function fromCourierOption(providerId: string, cfg: Pick<CourierConfig, "currency" | "fromMinor" | "fallbackSameStateMinor" | "fallbackOtherStateMinor">, pickup: PickupPlace, city: string | null | undefined): QuoteOption {
  const transit = fallbackCourierQuote({ state: pickup.state, city: pickup.city }, city ? { city } : null, cfg).transit
  return { methodId: "courier:from", key: "standard", service: "standard", label: "Courier delivery", available: true, price: { amount: cfg.fromMinor, currency: cfg.currency }, free: false, transit, providerId: `${COURIER_PROVIDER_PREFIX}${providerId}`, guaranteed: false as const, priceFrom: true }
}

/* ---------- Who the courier is quoted from ---------- */

/** Studio's parcel defaults (city-points.ts uses the same): for a brand with no courier settings yet. */
const DEFAULT_PARCEL: ParcelSettings = { parcelWeightGrams: 500, parcelLengthCm: 30, parcelWidthCm: 25, parcelHeightCm: 10 }

const STAND_IN_POINTS_TTL = 60_000

/** Drops the verified-points memo (a city point was saved or removed). Other server instances catch up within a minute. */
export function invalidateStandInPoints() {
  invalidateMemo("courier:stand-in-points:")
}

/** Yard's city pickup points the connected provider has verified (memoised a minute: a hot read, rarely changed). */
function verifiedCityPoints(providerId: string): Promise<StandInPoint[]> {
  return memo(`courier:stand-in-points:${providerId}`, STAND_IN_POINTS_TTL, async () => {
    const d = await db()
    const rows = await d.select().from(courierCityPoints).orderBy(courierCityPoints.city)
    return rows
      .filter((p) => p.provider === providerId && !!p.providerAddressCode && !!p.verifiedAt)
      .map((p) => ({ id: p.id, city: p.city, citySlug: p.citySlug, state: p.state, country: p.country, providerAddressCode: p.providerAddressCode! }))
  })
}

/**
 * Where a brand's courier prices are quoted from:
 *  - its own verified pickup address, or Yard's city point it was put on (readiness ready /
 *    city_default): `code` is that address code, no `standIn`;
 *  - a brand shipping from Nigeria with no verified address of its own (no_profile, no_pickup,
 *    unverified): a STAND-IN (courier-stand-in.ts), Yard's verified point in the brand's state, else
 *    no code at all (Yard's own courier price by the brand's state). Never written to the brand's
 *    courier settings;
 *  - null: the brand doesn't ship by courier (couriers off, or it ships from outside the area).
 * `place` is the state and city Yard's own price and the product page's days are read from.
 */
export type QuoteSender = { code: string | null; place: PickupPlace; parcel: ParcelSettings; standIn: CourierStandIn | null }

export async function quoteSenderFor(s: Pick<BrandShipping, "brand" | "profile">, settings: SettingsRow | null, provider: CourierProvider, cfg: Pick<CourierConfig, "originCountries">): Promise<QuoteSender | null> {
  const readiness = courierReadiness({ provider: provider.id, originCountries: cfg.originCountries, originCountry: s.profile.originCountry, settings })
  const pricing = shopperPricing(readiness, shipsFromCourierArea({ originCountries: cfg.originCountries, originCountry: s.profile.originCountry, settingsCountry: settings?.country }))
  if (pricing === "own_rates") return null
  if (pricing === "live" && settings?.providerAddressCode) return { code: settings.providerAddressCode, place: { state: settings.state, city: settings.city }, parcel: settings, standIn: null }
  const places = { settings: settings ? { state: settings.state, city: settings.city } : null, originCity: s.profile.originCity, city: s.brand.city, citySlug: s.brand.citySlug }
  const city = brandCity(places)
  const parcel = settings ?? DEFAULT_PARCEL
  let match: ReturnType<typeof standInPointFor<StandInPoint>> = null
  try {
    match = standInPointFor(places, await verifiedCityPoints(provider.id))
  } catch (e) {
    // The points couldn't be read: Yard's own price by state, never an error for the shopper.
    log.warn(`[yard] couriers: couldn't read the city pickup points for ${s.brand.id}, pricing by state: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (match) return { code: match.point.providerAddressCode, place: { state: match.state, city }, parcel, standIn: { kind: "city_point", cityPointId: match.point.id, state: match.state } }
  const state = brandState(places)
  return { code: null, place: { state: state ?? "", city }, parcel, standIn: { kind: "state", state } }
}

/** A provider call that has used up the request's time budget: Yard's own price instead (the call carries on, and stores its quote for the next check). */
async function beforeDeadline<T>(work: Promise<T>, deadline: number | undefined): Promise<T> {
  if (deadline === undefined) return work
  const left = deadline - Date.now()
  work.catch(() => undefined)
  if (left <= 0) throw new CourierError("No time left in this request's courier budget", "unavailable")
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CourierError(`The courier didn't answer within ${Math.round(left)} ms`, "unavailable")), left)
    timer.unref?.()
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The courier options for a brand group: [] when couriers don't apply; `atCheckout` says the brand
 * ships with a courier. Without an address (the cart, a product page) there are no options yet and
 * `from` carries the "from" price; with one, the live Standard/Express picks, and `fallback`.
 * `deadline` (epoch ms): past it, the provider isn't waited for and Yard's own price is offered.
 */
export async function courierOptionsFor(input: { s: BrandShipping; lines: ParcelLine[]; address: ShopperAddress | null | undefined; city?: string | null; currency: CurrencyCode; now: number; fallbackTransit: [number, number]; deadline?: number }): Promise<CourierQuoteResult> {
  const provider = getCourier()
  if (!provider) return { options: [], atCheckout: false }
  const cfg = courierConfig()
  const settings = await courierSettingsFor(input.s.brand.id)
  const sender = await quoteSenderFor(input.s, settings, provider, cfg)
  if (!sender) return { options: [], atCheckout: false }
  const a = input.address
  // Before the address a courier brand is a courier brand in every currency: the bag says "at
  // checkout" and a product page shows the "from" price, converted. Never the brand's own rates.
  if (!a) return { options: [], atCheckout: true, from: fromCourierOption(provider.id, cfg, sender.place, input.city) }
  // A courier price is charged only in the provider's currency: the order's courier money must be
  // NGN for the ledger and the courier wallet (orders/checkout.ts getOrderForMoney). A checkout
  // charging another currency keeps the brand's own rates, as before.
  if (input.currency !== cfg.currency) return { options: [], atCheckout: false }
  const fallback = fallbackCourierOption(provider.id, cfg, sender.place, a, input.now, sender.standIn)
  // No verified point in the brand's state: Yard's own price by state, and no provider call.
  if (!sender.code) return { options: [], atCheckout: true, fallback }
  try {
    const q = await beforeDeadline(quoteFor(provider, sender.parcel, input.s, input.lines, a, input.now, { senderCode: sender.code }), input.deadline)
    const rates = (q.options as CourierRate[]).filter((r) => r.currency === cfg.currency)
    const expiresAt = q.expiresAt.toISOString()
    // Yard picks the courier (docs/SHIPPING.md): at most Standard (the cheapest rate) and Express
    // (the fastest, when it's really faster), from every rate the provider gave minus the admin's
    // exclude list. The option key stays the rate's own courier and service, so a held quote shows
    // the same two options and booking books exactly the rate the shopper paid for.
    const picks = pickCourierTiers(rates, cfg.exclude)
    const tiers = (["standard", "express"] as const).flatMap((tier) => (picks[tier] ? [{ tier, r: picks[tier] }] : []))
    // Rates, but no door-to-door courier Yard offers: Yard's own price (courierDelivery).
    if (!tiers.length) log.warn(`[yard] couriers: no door-to-door rate for ${input.s.brand.id} (${rates.length} rates), offering Yard's own courier price`)
    const receiver = q.receiverLat !== null && q.receiverLng !== null ? { lat: q.receiverLat, lng: q.receiverLng } : null
    // The shopper sees one delivery price: the courier's price plus Yard's handling charge
    // (YARD_COURIER_HANDLING_MINOR). The courier's own price stays apart (courier.amountMinor), so
    // booking and the ledger know the courier money from Yard's charge.
    const handling = cfg.handlingMinor
    return {
      atCheckout: true,
      fallback,
      options: tiers.map(({ tier, r }) => ({
        methodId: `courier:${q.id}:${courierOptionKey(r.courierId, r.serviceCode)}`,
        key: courierOptionKey(r.courierId, r.serviceCode),
        service: tier,
        label: COURIER_TIER_LABEL[tier],
        available: true,
        price: { amount: r.amountMinor + handling, currency: cfg.currency },
        free: false,
        transit: r.transitDays ?? input.fallbackTransit,
        providerId: `${COURIER_PROVIDER_PREFIX}${provider.id}`,
        guaranteed: false as const,
        courier: { provider: provider.id, quoteId: q.id, courierId: r.courierId, serviceCode: r.serviceCode, name: r.courierName, image: r.courierImage, eta: r.deliveryEta, expiresAt, amountMinor: r.amountMinor, handlingMinor: handling, currency: cfg.currency, tier, receiver, ...(sender.standIn ? { standIn: sender.standIn } : {}) },
      })),
    }
  } catch (e) {
    log.warn(`[yard] couriers: no live rates for ${input.s.brand.id}, offering Yard's own courier price: ${e instanceof Error ? e.message : String(e)}`)
    await noteCourierFailure(provider.id, "quote_failed", e, { brandId: input.s.brand.id })
    return { options: [], atCheckout: true, fallback }
  }
}

/** The receiver as the provider takes it. */
export const receiverOf = (a: ShopperAddress): CourierAddress => ({ name: a.name, email: a.email, phone: a.phone, address: courierAddressLine({ address: a.line1, city: a.city, state: a.region, postcode: a.postcode, country: a.country }), city: a.city, state: a.region, country: a.country, ...(a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : {}) })

/**
 * The receiver with a point: the shopper's device location when they used it, else their address
 * looked up on the map (OpenStreetMap, or Google with GOOGLE_MAPS_API_KEY), waiting 2.5 s at most,
 * when it found the place itself. No point: the words alone, as before.
 */
export async function mappedReceiver(a: ShopperAddress): Promise<CourierAddress> {
  if (a.lat != null && a.lng != null) return receiverOf(a)
  const found = await forwardGeocode(courierAddressLine({ address: a.line1, city: a.city, state: a.region, postcode: a.postcode, country: a.country }), a.country, { maxWaitMs: 2_500 })
  return found?.precise ? receiverOf({ ...a, lat: found.lat, lng: found.lng }) : receiverOf(a)
}

/**
 * A fresh stored quote for the same request, else a new one from the provider (stored). The sender
 * is the brand's saved pickup address code, or `opts.senderCode` (a stand-in sender, courier-stand-in.ts:
 * Yard's verified point in the brand's state; it only prices, and is part of the stored quote's key).
 */
export async function quoteFor(provider: CourierProvider, settings: ParcelSettings & { providerAddressCode?: string | null }, s: Pick<BrandShipping, "brand" | "profile">, lines: ParcelLine[], a: ShopperAddress, now: number, opts: { reuse?: boolean; senderCode?: string } = {}): Promise<StoredQuote> {
  const cfg = courierConfig()
  const senderCode = opts.senderCode ?? settings.providerAddressCode
  if (!senderCode) throw new CourierError("No pickup address code to quote from", "not_configured")
  const to = await mappedReceiver(a)
  let hit = await receiverCode(provider, to)
  let receiver = hit.code
  const parcel = await parcelFor(settings, lines, cfg.currency)
  const pickupDate = pickupDateFor(now, s.profile.timeZone, s.profile.handlingMin)
  const keyFor = (r: string) => quoteCacheKey([provider.id, s.brand.id, senderCode, r, pickupDate, parcel])
  const cacheKey = keyFor(receiver)
  const d = await db()
  if (opts.reuse !== false) {
    const [fresh] = await d
      .select()
      .from(courierQuotes)
      .where(and(eq(courierQuotes.cacheKey, cacheKey), gt(courierQuotes.expiresAt, new Date(now + 60_000))))
      .orderBy(desc(courierQuotes.createdAt))
      .limit(1)
    if (fresh) return fresh
  }
  let q: Awaited<ReturnType<CourierProvider["quote"]>>
  try {
    q = await provider.quote({ senderCode, receiverCode: receiver, pickupDate, parcel })
  } catch (e) {
    // A refused rates call with a cached receiver code: validate the address again once (the code
    // may no longer be on the account) before giving up.
    if (!(e instanceof CourierError && e.kind === "refused")) throw e
    const again = await receiverCode(provider, to, true)
    if (again.code === receiver) throw e
    hit = again
    receiver = again.code
    q = await provider.quote({ senderCode, receiverCode: receiver, pickupDate, parcel })
  }
  const [row] = await d
    .insert(courierQuotes)
    .values({
      id: newId("cq"),
      brandId: s.brand.id,
      provider: provider.id,
      cacheKey: keyFor(receiver),
      requestToken: q.requestToken,
      currency: q.currency,
      options: q.rates,
      receiverLat: hit.lat !== null && hit.lng !== null ? hit.lat : null,
      receiverLng: hit.lat !== null && hit.lng !== null ? hit.lng : null,
      pickupDate,
      expiresAt: new Date(now + cfg.quoteTtlMs),
      tokenExpiresAt: new Date(now + provider.tokenTtlMs),
    })
    .returning()
  return row
}

/** A stored quote by id (booking reads the request token from it). */
export async function storedQuote(id: string): Promise<StoredQuote | null> {
  const d = await db()
  const [row] = await d.select().from(courierQuotes).where(eq(courierQuotes.id, id)).limit(1)
  return row ?? null
}

/** Hourly: drops quotes past the provider's token life (an order's choice keeps its own copy). */
export async function purgeOldCourierQuotes(now = Date.now()) {
  const d = await db()
  await d.delete(courierQuotes).where(lt(courierQuotes.tokenExpiresAt, new Date(now - 86_400_000)))
}
