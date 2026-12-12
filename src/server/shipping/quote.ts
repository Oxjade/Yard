import "server-only"
import { countries, countryCodes, currencies, type CountryCode, type CurrencyCode } from "@/config/markets"
import type { EstimateResponse, QuoteGroupDto, QuoteOptionDto } from "@/lib/api/contracts/shipping"
import { cities, fold } from "@/lib/around/gazetteer"
import { productById } from "@/lib/data/products"
import { refuseSampleProduct, sampleOff } from "../catalog/sample-guard"
import type { Product } from "@/lib/data/types"
import { countryTimeZone, zonedTimeToUtc } from "@/lib/data/zones"
import { eq } from "drizzle-orm"
import { convert } from "@/lib/money"
import { dateIn, isBusinessDay, localHHMM, makeCalendar, WEEKDAYS } from "@/lib/shipping/calendar"
import { estimateDelivery, groupHandling } from "@/lib/shipping/estimate"
import type { Calendar } from "@/lib/shipping/types"
import { brandListed } from "../auth/dal"
import { publicProduct } from "../catalog/public"
import { db, withTx } from "../db"
import { brands } from "../db/schema/brands"
import { badRequest, HttpError, notConfigured, notFound } from "../http/errors"
import { log } from "../log"
import { hmacB64url, safeEqual } from "../security/crypto"
import { keys } from "../security/keys"
import { createStarterShipping, holidaysFor, invalidateShippingCache, loadBrandShipping, toRef, type BrandShipping } from "./profile"
import { courierDelivery } from "./courier-core"
import { isCourierFallback } from "./courier-fallback"
import { courierOptionsFor, type CourierQuoteResult, type ShopperAddress } from "./courier-quote"
import { deliveryCountries, outsideDeliveryReason } from "./delivery-area"
import { courierConfig, getCourier, getProvider, zoneFor, type QuoteOption } from "./providers"

export const QUOTE_TTL_MS = 30 * 60_000

/**
 * How long a bag's delivery prices wait for the courier (POST /api/shipping/quote): every brand is
 * quoted at once, and a brand whose live rates haven't come back by then gets Yard's own courier
 * price (courier-fallback.ts). The courier's answer still lands and is held for the next check.
 */
export const COURIER_QUOTE_BUDGET_MS = 8_000

export const isCountry = (c: string): c is CountryCode => (countryCodes as string[]).includes(c)
export const isCurrency = (c: string): c is CurrencyCode => c in currencies
export const destTimeZone = (c: string) => (isCountry(c) ? countryTimeZone[c] : "UTC")

/**
 * The gazetteer slug of a typed city ("Lagos", "lagos", "Yaba" → "lagos"), else a plain slug of
 * the text. Used only to match a pickup point's city; it never leaves the server.
 */
export function citySlugFor(city: string | null | undefined, country: string): string | null {
  const q = city ? fold(city) : ""
  if (!q) return null
  for (const c of cities) {
    if (c.country !== country) continue
    if ([c.name, ...c.aliases].some((n) => fold(n) === q)) return c.slug
    if (c.neighbourhoods.some((h) => [h.name, ...h.aliases].some((n) => fold(n) === q))) return c.slug
  }
  return q.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || null
}

/** The handling calendar (origin workdays, holidays and brand closures) and the transit calendar (Mon–Fri, destination holidays). */
export async function calendarsFor(s: BrandShipping, dest: string): Promise<{ H: Calendar; T: Calendar }> {
  const [origin, destination] = await Promise.all([holidaysFor(s.profile.originCountry), holidaysFor(dest)])
  return {
    H: makeCalendar(s.profile.workdays, origin.map(toRef), s.closures.map((c) => ({ from: c.dateFrom, to: c.dateTo }))),
    T: makeCalendar(WEEKDAYS, destination.map(toRef)),
  }
}

export type PricedLine = { product: Product; variantId: string; qty: number }

/** A sample product, read from the bundled data only in demo and development; production never prices one. */
export const staticProduct = (id: string) => (sampleOff() ? undefined : productById.get(id))

/** The lines' static products (one brand), checked: field paths match the request body. */
export function resolveLines(lines: { productId: string; variantId?: string; qty: number }[], field: string, live?: Map<string, Product>): { brandId: string; lines: PricedLine[] } {
  const fields: Record<string, string> = {}
  const out: PricedLine[] = []
  const brandIds = new Set<string>()
  lines.forEach((l, j) => {
    const p = staticProduct(l.productId) ?? live?.get(l.productId)
    if (!p || p.status === "draft" || p.status === "archived") {
      fields[`${field}.${j}.productId`] = "That piece isn't on Yard."
      return
    }
    const variantId = l.variantId ?? p.variants[0]?.id
    if (!variantId || !p.variants.some((v) => v.id === variantId)) {
      fields[`${field}.${j}.variantId`] = "That size or colour isn't available."
      return
    }
    brandIds.add(p.brandId)
    out.push({ product: p, variantId, qty: l.qty })
  })
  if (brandIds.size > 1) fields[field] = "Each group holds one brand's pieces."
  if (Object.keys(fields).length) throw badRequest(fields)
  return { brandId: [...brandIds][0], lines: out }
}

/** Static prices: the subtotal in a currency, line by line as the cart computes it. */
export function subtotalIn(lines: PricedLine[], cur: CurrencyCode) {
  return lines.reduce((s, l) => s + convert(l.product.price, l.product.currency, cur) * l.qty, 0)
}

export type BrandQuote = {
  s: BrandShipping
  handling: [number, number]
  options: QuoteOptionDto[]
  unavailable: boolean
  reason?: string
  subtotal: { amount: number; currency: CurrencyCode }
  calendars: { H: Calendar; T: Calendar }
  cutoffAt: string | null
  /** The brand ships with a live courier, priced once the full address is known. */
  courierAtCheckout: boolean
  /** Its parcel delivery waits for the courier's price at checkout (no address yet): not a number, and not unavailable. */
  courierPending: boolean
  /** Server-side details of each courier option, by option key (the quote id never reaches the browser). */
  courier: Map<string, NonNullable<QuoteOption["courier"]>>
  /**
   * With an address, for a courier brand: Yard's own courier price for it (courier-fallback.ts),
   * whether or not it's offered now. Place order honours it for a shopper who chose it, or offers it
   * when the live rate they chose is gone with no live rate left (payments/checkout.ts).
   */
  courierFallback?: { option: QuoteOptionDto; courier: NonNullable<QuoteOption["courier"]> }
  /** Information for the shopper about the courier price ("Yard's courier price for this address. …"), never an error. */
  courierNote?: string
  /**
   * Yard doesn't deliver to this destination at all (YARD_DELIVERY_COUNTRIES, delivery-area.ts):
   * the countries it does deliver to. `reason` then reads "Yard delivers within Nigeria only for now."
   */
  outsideDelivery?: { countries: CountryCode[] }
}

/**
 * A brand's shipping setup. A listed brand from the courier area (Nigeria) with no shipping
 * settings yet gets Yard's starter setup here, the one an approved application gets (profile.ts
 * createStarterShipping: origin from its brand profile's country and city), so its shoppers get
 * courier prices with nothing for the brand to do first (docs/SHIPPING.md › Brands without a
 * verified pickup address). Null (503) for any other brand without one, and with couriers off.
 */
async function shippingFor(brandId: string): Promise<BrandShipping | null> {
  const s = await loadBrandShipping(brandId)
  if (s || !getCourier()) return s
  const d = await db()
  const [b] = await d
    .select({ id: brands.id, country: brands.country, city: brands.city, currency: brands.currency, reviewStatus: brands.reviewStatus, founding: brands.founding, launchedAt: brands.launchedAt, unpublishedAt: brands.unpublishedAt, closedAt: brands.closedAt })
    .from(brands)
    .where(eq(brands.id, brandId))
    .limit(1)
  if (!b || b.closedAt || !brandListed(b) || !courierConfig().originCountries.includes(b.country)) return null
  try {
    await withTx(() => createStarterShipping(b, { handling: [1, 3] }))
  } catch (e) {
    // Not set up, as before (503), rather than an error for the shopper; the next price check tries again.
    log.warn(`[yard] shipping: couldn't give ${brandId} the starter setup: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
  log.info(`[yard] shipping: ${brandId} had no shipping settings, gave it the starter setup so its shoppers get courier prices`)
  invalidateShippingCache(brandId)
  return loadBrandShipping(brandId, { fresh: true })
}

/**
 * Prices and estimates one brand's lines to a destination: the provider's options (brand
 * currency), converted to the shopper's currency, each with an estimate from the engine.
 * `courierDeadline` (epoch ms): past it, the courier isn't waited for (COURIER_QUOTE_BUDGET_MS).
 * `legacyApp`: the request comes from a shipped app (X-Yard-Client: 1, client-protocol.ts), which
 * can't buy a courier price: a brand only priced from a stand-in keeps its own rates for it.
 */
export async function quoteBrand(input: { brandId: string; lines: PricedLine[]; to: CountryCode; city?: string | null; currency: CurrencyCode; now: number; releaseAtMs?: number; address?: ShopperAddress | null; estimateOnly?: boolean; courierDeadline?: number; legacyApp?: boolean }): Promise<BrandQuote> {
  const s = await shippingFor(input.brandId)
  if (!s) throw notConfigured("Delivery estimates aren't set up for this brand yet.")
  if (!brandListed(s.brand)) throw notFound()
  const handling = groupHandling([s.profile.handlingMin, s.profile.handlingMax], input.lines.map((l) => ({ processingDays: l.product.processingDays })))
  // Outside Yard's delivery area: one reason for every brand, and no provider or courier is asked.
  const outside = outsideDeliveryReason(input.to)
  if (outside) {
    return {
      s,
      handling,
      options: [noOption(outside, input.currency)],
      unavailable: true,
      reason: outside,
      subtotal: { amount: subtotalIn(input.lines, input.currency), currency: input.currency },
      calendars: await calendarsFor(s, input.to),
      cutoffAt: null,
      courierAtCheckout: false,
      courierPending: false,
      courier: new Map(),
      outsideDelivery: { countries: deliveryCountries() },
    }
  }
  const brandCur = s.profile.currency as CurrencyCode
  const subtotalBrand = subtotalIn(input.lines, brandCur)
  const provider = getProvider(s.profile.providerId)
  const manual: QuoteOption[] = await provider.quote({
    brandId: s.brand.id,
    profile: s.profile,
    zones: s.zones,
    pickup: s.pickup,
    destination: { country: input.to, citySlug: citySlugFor(input.city, input.to) },
    subtotal: { amount: subtotalBrand, currency: brandCur },
    lines: input.lines.map((l) => ({ productId: l.product.id, qty: l.qty })),
  })
  // A brand that ships by courier (docs/SHIPPING.md) is priced by the courier, never by its own
  // parcel rates: live rates replace them and its store pickup stays; before the address is known
  // the parcel is priced at checkout; no live rate for an address gets Yard's own courier price
  // (courier-fallback.ts) and its store pickup. A Nigerian brand without a verified pickup address
  // of its own is still a courier brand, priced from a stand-in sender (courier-stand-in.ts).
  // Couriers off, or a brand shipping from outside the courier area: its own rates. A product
  // page's estimate (`estimateOnly`, nothing is charged from it) shows a courier
  // brand's "from" price (YARD_COURIER_FROM) until there's an address, never its own rates.
  const zone = zoneFor(s.zones, input.to)
  const std = zone?.methods.find((m) => m.service === "standard")
  const live: CourierQuoteResult = input.lines.length
    ? await courierOptionsFor({
        s,
        lines: input.lines.map((l) => ({ productId: l.product.id, qty: l.qty, unitMinor: l.product.price, currency: l.product.currency })),
        address: input.address ? { ...input.address, country: input.to } : null,
        city: input.city,
        currency: input.currency,
        now: input.now,
        fallbackTransit: std ? [std.transitMin, Math.max(std.transitMin, std.transitMax)] : [1, 3],
        deadline: input.courierDeadline,
        estimateOnly: input.estimateOnly,
        legacyApp: input.legacyApp,
      })
    : { options: [], atCheckout: false }
  const pickup = manual.filter((o) => o.service === "pickup" && o.available)
  const delivery: ReturnType<typeof courierDelivery<QuoteOption>> =
    input.estimateOnly && !input.address ? { options: live.atCheckout && live.from ? [live.from, ...pickup] : manual, pending: false } : courierDelivery(manual, live, !!input.address)
  const raw: QuoteOption[] = delivery.options
  const courier = new Map(raw.filter((o) => o.courier && o.key).map((o) => [o.key!, o.courier!]))
  const calendars = await calendarsFor(s, input.to)
  const toDto = (o: QuoteOption): QuoteOptionDto => {
    const price = { amount: o.free ? 0 : convert(o.price.amount, o.price.currency, input.currency), currency: input.currency }
    const estimate = o.available
      ? estimateDelivery({
          handlingCal: calendars.H,
          transitCal: calendars.T,
          timeZone: s.profile.timeZone,
          destTimeZone: destTimeZone(input.to),
          cutoffLocal: s.profile.cutoffLocal,
          handling,
          transit: o.transit,
          anchor: { kind: "quote", at: input.now },
          now: input.now,
          releaseAtMs: input.releaseAtMs,
        })
      : undefined
    return {
      methodId: o.methodId,
      service: o.service,
      label: o.label,
      available: o.available,
      reason: o.reason,
      price,
      priceBrand: o.price,
      free: o.free,
      freeOver: o.freeOver ? { amount: convert(o.freeOver.amount, o.freeOver.currency, input.currency), currency: input.currency } : undefined,
      transit: o.transit,
      providerId: o.providerId,
      guaranteed: false,
      estimate,
      pickup: o.pickup,
      key: o.key ?? o.service,
      // Yard's own courier price names no courier (one is booked at dispatch): flagged, not "via …".
      ...(o.courier && !isCourierFallback(o.courier) ? { courier: { name: o.courier.name, image: o.courier.image, eta: o.courier.eta, expiresAt: o.courier.expiresAt } } : {}),
      ...(o.courier && isCourierFallback(o.courier) ? { courierFallback: true } : {}),
      ...(o.priceFrom ? { priceFrom: true } : {}),
    }
  }
  const options: QuoteOptionDto[] = raw.map(toDto)
  const available = options.filter((o) => o.available)
  const today = dateIn(s.profile.timeZone, input.now)
  const beforeCutoff = isBusinessDay(today, calendars.H) && localHHMM(input.now, s.profile.timeZone) < s.profile.cutoffLocal
  const unavailable = available.length === 0 && !delivery.pending
  return {
    s,
    handling,
    options,
    unavailable,
    reason: delivery.reason ?? (unavailable ? (options[0]?.reason ?? `Doesn't ship to ${countries[input.to].name}`) : undefined),
    subtotal: { amount: subtotalIn(input.lines, input.currency), currency: input.currency },
    calendars,
    cutoffAt: beforeCutoff ? new Date(zonedTimeToUtc(today, s.profile.cutoffLocal, s.profile.timeZone)).toISOString() : null,
    courierAtCheckout: live.atCheckout,
    courierPending: delivery.pending,
    courier,
    ...(live.fallback?.courier ? { courierFallback: { option: toDto(live.fallback), courier: live.fallback.courier } } : {}),
    ...(delivery.note ? { courierNote: delivery.note } : {}),
  }
}

/** The one option of a group nothing can be bought from: unavailable, with the reason. */
const noOption = (reason: string, currency: CurrencyCode): QuoteOptionDto => ({ methodId: "none", service: "standard", label: "Standard", available: false, reason, price: { amount: 0, currency }, free: false, transit: [0, 0], providerId: "manual", guaranteed: false, key: "standard" })

const brandDto = (s: BrandShipping) => ({
  id: s.brand.id,
  name: s.brand.name,
  originCity: s.profile.originCity,
  originCountry: s.profile.originCountry,
  timeZone: s.profile.timeZone,
  cutoffLocal: s.profile.cutoffLocal,
  workdays: s.profile.workdays,
})

/* ---------- GET /api/shipping/estimate ---------- */

/**
 * A product only the live catalogue knows (made in Studio): the fields the estimate reads, from
 * the public read, so its page gets the same delivery estimate as a sample piece. Null when it
 * isn't public.
 */
async function liveProduct(slugOrId: string): Promise<Product | null> {
  const live = await publicProduct(slugOrId).catch(() => null)
  if (!live) return null
  const l = live.product
  return { id: l.id, brandId: l.brandId, price: l.priceMinor, currency: l.currency, processingDays: l.processingDays ?? undefined, dropId: l.dropId ?? undefined, status: "published", variants: l.variants.map((v) => ({ id: v.id })) } as unknown as Product
}

export async function productEstimate(q: { product: string; to: string; city?: string; qty?: number; cur?: string; release?: string }, opts: { legacyApp?: boolean } = {}): Promise<EstimateResponse> {
  // Production: a sample piece has no delivery estimate (404, never the 503 "not set up").
  refuseSampleProduct(q.product)
  const p = staticProduct(q.product) ?? (await liveProduct(q.product))
  if (!p || p.status === "draft" || p.status === "archived") throw notFound()
  if (!isCountry(q.to)) throw badRequest({ to: "Choose one of Yard's markets." })
  const currency: CurrencyCode = q.cur && isCurrency(q.cur) ? q.cur : (countries[q.to].currency as CurrencyCode)
  const now = Date.now()
  // An unreleased drop counts from its release, as this browser's drop clock reads it, within reason.
  let releaseAtMs: number | undefined
  if (q.release && p.dropId) {
    const r = Date.parse(q.release)
    if (Number.isFinite(r) && r > now && r < now + 90 * 86_400_000) releaseAtMs = r
  }
  const quote = await quoteBrand({ brandId: p.brandId, lines: [{ product: p, variantId: p.variants[0]?.id ?? "", qty: q.qty ?? 1 }], to: q.to, city: q.city, currency, now, releaseAtMs, estimateOnly: true, legacyApp: opts.legacyApp })
  return {
    brand: brandDto(quote.s),
    handling: quote.handling,
    destination: { country: q.to, city: q.city?.trim() || null },
    options: quote.options,
    unavailable: quote.unavailable,
    reason: quote.reason,
    ...(quote.outsideDelivery ? { outsideDelivery: quote.outsideDelivery } : {}),
    cutoffAt: releaseAtMs ? null : quote.cutoffAt,
    calendarCountries: [...new Set([quote.s.profile.originCountry, q.to])],
    providerKind: getProvider(quote.s.profile.providerId).kind,
    computedAt: new Date(now).toISOString(),
  }
}

/* ---------- Quote tokens (keys.quote, §5.5) ---------- */

type TokenPayload = {
  v: 1
  b: string
  to: string
  c: string | null
  cur: string
  sub: number
  /** "productId:variantId:qty", sorted. */
  l: string[]
  /** The available options' prices (shopper currency), by service (and courier option key). */
  o: Partial<Record<string, number>>
  exp: number
}

export const lineKey = (lines: { productId: string; variantId: string; qty: number }[]) => lines.map((l) => `${l.productId}:${l.variantId}:${l.qty}`).sort()

export function signQuote(p: Omit<TokenPayload, "v">) {
  const body = Buffer.from(JSON.stringify({ v: 1, ...p })).toString("base64url")
  return `q1.${body}.${hmacB64url(keys().quote, `q1.${body}`)}`
}

/** The token's payload when its signature checks out, else null. Expiry is the caller's check. */
export function verifyQuote(token: string): TokenPayload | null {
  const parts = token.split(".")
  if (parts.length !== 3 || parts[0] !== "q1") return null
  const expected = hmacB64url(keys().quote, `q1.${parts[1]}`)
  if (!safeEqual(expected, parts[2])) return null
  try {
    const p = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as TokenPayload
    return p && p.v === 1 && typeof p.b === "string" && Array.isArray(p.l) && typeof p.exp === "number" ? p : null
  } catch {
    return null
  }
}

/* ---------- POST /api/shipping/quote ---------- */

/** What a shopper reads for a brand whose delivery couldn't be priced (the rest of the bag still is). */
export function groupFailureReason(e: unknown): string {
  if (e instanceof HttpError && e.status === 404) return "This brand isn't selling right now."
  if (e instanceof HttpError && e.status === 503) return "This brand hasn't set up delivery yet."
  return "We couldn't work out delivery for this brand right now. Try again in a moment."
}

/** Who ships a group that couldn't be priced, from the brand row alone (no shipping settings needed). */
async function plainBrandDto(brandId: string) {
  const d = await db()
  const [b] = await d.select({ name: brands.name, city: brands.city, country: brands.country }).from(brands).where(eq(brands.id, brandId)).limit(1)
  const country = b?.country ?? ""
  return { id: brandId, name: b?.name ?? "", originCity: b?.city ?? "", originCountry: country, timeZone: isCountry(country) ? countryTimeZone[country] : "UTC", cutoffLocal: "14:00", workdays: 31 }
}

/**
 * Every group of a bag priced at once: one brand's courier taking its time costs the bag at most
 * COURIER_QUOTE_BUDGET_MS (that brand gets Yard's own courier price), and one brand that can't be
 * priced at all (not selling, no delivery set up, an error) comes back unavailable with a reason
 * while the rest of the bag is priced. Only a request where every group failed unexpectedly fails.
 * A group that failed unexpectedly from a brand that ships by courier says so (`courierAtCheckout`),
 * so the shopper is offered Retry rather than told the brand doesn't deliver. `legacyApp`: see
 * quoteBrand. `courierBudgetMs`: tests only.
 */
export async function quoteGroups(body: { to: string; city?: string; currency: string; groups: { brandId: string; lines: { productId: string; variantId: string; qty: number }[] }[]; address?: Omit<ShopperAddress, "country"> | null }, opts: { courierBudgetMs?: number; legacyApp?: boolean } = {}) {
  if (!isCountry(body.to)) throw badRequest({ to: "Choose one of Yard's markets." })
  if (!isCurrency(body.currency)) throw badRequest({ currency: "Choose one of Yard's currencies." })
  const to = body.to
  const currency = body.currency
  const now = Date.now()
  const exp = now + QUOTE_TTL_MS
  const seen = new Set<string>()
  // Pieces only the live catalogue knows (made in Studio) are read from it, so their bag and checkout get quotes too.
  const live = new Map<string, Product>()
  const liveIds = [...new Set(body.groups.flatMap((g) => g.lines.map((l) => l.productId)).filter((id) => !staticProduct(id)))].slice(0, 100)
  const found = await Promise.all(liveIds.map((id) => liveProduct(id)))
  liveIds.forEach((id, i) => {
    const p = found[i]
    if (p) live.set(id, p)
  })
  const resolved = body.groups.map((g, i) => {
    const r = resolveLines(g.lines, `groups.${i}.lines`, live)
    // The brand comes from the lines; a brandId that disagrees is refused, not trusted.
    if (r.brandId !== g.brandId) throw badRequest({ [`groups.${i}.brandId`]: "These pieces belong to another brand." })
    if (seen.has(r.brandId)) throw badRequest({ [`groups.${i}.brandId`]: "This brand is already in another group." })
    seen.add(r.brandId)
    return r
  })
  const courierDeadline = now + (opts.courierBudgetMs ?? COURIER_QUOTE_BUDGET_MS)
  const address = body.address ? { ...body.address, country: to } : null
  const tokenFor = (r: (typeof resolved)[number], sub: number, o: TokenPayload["o"]) =>
    signQuote({ b: r.brandId, to, c: citySlugFor(body.city, to), cur: currency, sub, l: lineKey(r.lines.map((l) => ({ productId: l.product.id, variantId: l.variantId, qty: l.qty }))), o, exp })
  const settled = await Promise.allSettled(resolved.map((r) => quoteBrand({ brandId: r.brandId, lines: r.lines, to, city: body.city, currency, now, address, courierDeadline, legacyApp: opts.legacyApp })))
  const unexpected = settled.filter((x) => x.status === "rejected" && !(x.reason instanceof HttpError && (x.reason.status === 404 || x.reason.status === 503)))
  if (unexpected.length && unexpected.length === settled.length) throw (unexpected[0] as PromiseRejectedResult).reason
  const groups: QuoteGroupDto[] = await Promise.all(
    resolved.map(async (r, i): Promise<QuoteGroupDto> => {
      const res = settled[i]
      if (res.status === "rejected") {
        const reason = groupFailureReason(res.reason)
        if (!(res.reason instanceof HttpError)) log.warn(`[yard] shipping: couldn't price ${r.brandId}, the rest of the bag is priced: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`)
        const subtotal = { amount: subtotalIn(r.lines, currency), currency }
        const brand = await plainBrandDto(r.brandId)
        // Not "doesn't ship to Nigeria": a courier brand whose price failed is one Retry away.
        const courierBrand = !(res.reason instanceof HttpError) && !!getCourier() && courierConfig().originCountries.includes(brand.originCountry)
        return { brandId: r.brandId, brand, handling: [0, 0], subtotal, options: [noOption(reason, currency)], unavailable: true, reason, ...(courierBrand ? { courierAtCheckout: true } : {}), quoteToken: tokenFor(r, subtotal.amount, {}) }
      }
      const q = res.value
      const prices: TokenPayload["o"] = {}
      // The first available option per service is what a service-only choice gets.
      for (const o of q.options) if (o.available) {
        prices[o.service] ??= o.price.amount
        if (o.key && o.key !== o.service) prices[o.key] = o.price.amount
      }
      return {
        brandId: r.brandId,
        brand: brandDto(q.s),
        handling: q.handling,
        subtotal: q.subtotal,
        options: q.options,
        unavailable: q.unavailable,
        reason: q.reason,
        ...(q.outsideDelivery ? { outsideDelivery: q.outsideDelivery } : {}),
        ...(q.courierAtCheckout ? { courierAtCheckout: true } : {}),
        ...(q.courierPending ? { courierPending: true } : {}),
        ...(q.courierNote ? { courierNote: q.courierNote } : {}),
        quoteToken: tokenFor(r, q.subtotal.amount, prices),
      }
    }),
  )
  return { groups, computedAt: new Date(now).toISOString(), expiresAt: new Date(exp).toISOString() }
}
