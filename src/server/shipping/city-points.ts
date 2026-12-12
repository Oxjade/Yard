import "server-only"
import { and, eq, inArray, sql } from "drizzle-orm"
import type { AdminCityPointsDto, CityPointAppliedDto, CityPointBody, CityPointDto, CityPointSavedDto, CityPointsAppliedDto } from "@/lib/api/contracts/shipping"
import { COURIER_PICKUP_PATH } from "@/lib/brand-emails"
import { cityDefaultDecision, cityKey, cityDefaultSkipLabels, type CityDefaultCandidate, type CityDefaultSkip, type CityPointLite, type PickupSource } from "@/lib/city-points"
import { PICKUP_LINK_DAYS, yardRunsBrand } from "@/lib/courier-readiness"
import { writeAudit } from "../audit"
import type { AdminActor } from "../auth/dal"
import { issueBrandToken } from "../auth/tokens"
import { isSampleBrand } from "@/lib/data/sample-ids"
import { brandListedSql } from "../catalog/sellable"
import { afterCommit, db, withTx, type Executor } from "../db"
import { brands } from "../db/schema"
import { courierCityPoints, courierSettings } from "../db/schema/courier"
import { shippingProfiles } from "../db/schema/shipping"
import { enqueueEmail } from "../email"
import { badRequest, forbidden, HttpError, notFound } from "../http/errors"
import { newId } from "../ids"
import { log } from "../log"
import { notify } from "../notify"
import { invalidateCourierSettings, invalidateStandInPoints } from "./courier-quote"
import { validatePickupAddress, YARD_CONTACT_EMAIL } from "./courier-settings"
import { PICKUP_CITY_DEFAULT_ACTION, pickupLinkContacts, pickupLinkUrl } from "./pickup-link"
import { courierConfig, getCourier } from "./providers"
import type { CourierProvider } from "./providers/courier-types"

/**
 * City pickup points (docs/SHIPPING.md › City pickup points). Yard keeps one pickup address per
 * city (Admin › Delivery › City pickup points: a postal or courier office an admin types in, checked
 * with the courier service like any pickup address). A brand with NO pickup address whose city has
 * a verified point gets a copy of it as its courier pickup address (courier_settings.source
 * `city_default`, `city_point_id`), so its shoppers get live courier prices at once, and an email
 * with a fresh one-time location link to share its exact spot instead.
 *
 *  - Never written over a brand-set, Yard-set or link-set address: the copy is an insert that does
 *    nothing when the brand already has a row (and the rule skips them first).
 *  - Applied by an admin (bulk, or one brand from the readiness tray; brands.founding) and by
 *    itself when a brand is approved, a founding brand is created, or a founding brand is claimed.
 *  - The brand's own save (Studio, the link, or Yard for an unclaimed founding brand) replaces it
 *    for good (courier-settings.ts savePickupFor sets source brand / link / yard).
 *  - Editing a point moves the brands on it with it, once the new address is verified.
 *  - Booking a pickup from a city point needs the brand to confirm the point's address first
 *    (courier-book.ts, lib/city-points.ts cityPickupConfirmed).
 *
 * The email (brand_pickup_city_default) goes to the location link's recipients: a brand's active
 * owners and admins, or for a founding brand nobody has claimed, its claim-link address. It is sent
 * even inside the one-email-a-day window shared with Remind owner and Send location link (it tells
 * the brand where riders now collect, which can't wait a day), and counts toward that window.
 */

export const CITY_POINT_SAVED_ACTION = "shipping.city_point_saved"
export const CITY_POINT_DELETED_ACTION = "shipping.city_point_deleted"

/** Studio's parcel defaults (a brand on a city point has no parcel of its own yet). */
const DEFAULT_PARCEL = { parcelWeightGrams: 500, parcelLengthCm: 30, parcelWidthCm: 25, parcelHeightCm: 10 }

type PointRow = typeof courierCityPoints.$inferSelect
type Via = "admin" | "bulk" | "approved" | "founding" | "claim"
/** Who applies a point: the admin, or for the automatic paths the person whose action triggered it (they issue the link). */
type ApplyBy = { userId: string; audit: Parameters<typeof writeAudit>[0]["actor"]; via: Via }

const pointVerified = (p: PointRow, provider: CourierProvider | null) => !!(provider && p.provider === provider.id && p.providerAddressCode && p.verifiedAt)
const lite = (p: PointRow, provider: CourierProvider | null): CityPointLite & { row: PointRow } => ({ id: p.id, citySlug: p.citySlug, city: p.city, country: p.country, verified: pointVerified(p, provider), row: p })
const pointAddress = (p: Pick<PointRow, "formattedAddress" | "address" | "city">) => p.formattedAddress ?? [p.address, p.city].filter(Boolean).join(", ")

function toPointDto(p: PointRow, brandsOn: number, provider: CourierProvider | null): CityPointDto {
  return {
    id: p.id,
    city: p.city,
    citySlug: p.citySlug,
    country: p.country,
    contactName: p.contactName,
    phone: p.phone,
    email: p.email,
    address: p.address,
    state: p.state,
    lat: p.pickupLat,
    lng: p.pickupLng,
    verified: pointVerified(p, provider),
    formattedAddress: p.formattedAddress,
    verifiedAt: p.verifiedAt?.toISOString() ?? null,
    updatedAt: p.updatedAt.toISOString(),
    brands: brandsOn,
  }
}

/* ---------- Which brands a point would set up ---------- */

type Candidate = CityDefaultCandidate & { id: string; name: string; founding: boolean; claimStatus: string }

/** Brands as the rule needs them: every listed brand (Admin's bulk action), or the given ones (the automatic paths). */
async function candidates(ex: Executor, ids?: string[]): Promise<Candidate[]> {
  const rows = await ex
    .select({
      id: brands.id,
      name: brands.name,
      city: brands.city,
      citySlug: brands.citySlug,
      founding: brands.founding,
      claimStatus: brands.claimStatus,
      reviewStatus: brands.reviewStatus,
      closedAt: brands.closedAt,
      originCity: shippingProfiles.originCity,
      originCountry: shippingProfiles.originCountry,
      source: courierSettings.source,
    })
    .from(brands)
    .leftJoin(shippingProfiles, eq(shippingProfiles.brandId, brands.id))
    .leftJoin(courierSettings, eq(courierSettings.brandId, brands.id))
    .where(ids ? inArray(brands.id, ids) : brandListedSql())
  const originCountries = courierConfig().originCountries
  // The bundled sample brands are fixtures, never set up with Yard's real pickup points.
  return rows
    .filter((r) => !isSampleBrand(r.id))
    .map((r) => ({
      id: r.id,
      name: r.name,
      founding: r.founding,
      claimStatus: r.claimStatus ?? "none",
      city: r.city,
      citySlug: r.citySlug,
      originCity: r.originCity ?? null,
      originCountry: r.originCountry ?? null,
      pickupSource: (r.source as PickupSource | null) ?? null,
      originCountries,
      active: !r.closedAt && r.reviewStatus !== "suspended",
    }))
}

async function loadPoints(ex: Executor) {
  return ex.select().from(courierCityPoints).orderBy(courierCityPoints.city)
}

/** The point a brand with no pickup address would be put on now, for the readiness list (brand id → point). */
export async function cityMatches(ex: Executor, list: { id: string }[]): Promise<Map<string, { id: string; city: string }>> {
  const provider = getCourier()
  const points = (await loadPoints(ex)).map((p) => lite(p, provider))
  if (!points.length || !list.length) return new Map()
  const out = new Map<string, { id: string; city: string }>()
  for (const c of await candidates(ex, list.map((b) => b.id))) {
    const d = cityDefaultDecision(c, points)
    if ("apply" in d) out.set(c.id, { id: d.apply.id, city: d.apply.city })
  }
  return out
}

/* ---------- Admin: the points ---------- */

export async function adminCityPoints(): Promise<AdminCityPointsDto> {
  const provider = getCourier()
  const cfg = courierConfig()
  const d = await db()
  const rows = await loadPoints(d)
  const using = await d
    .select({ id: courierSettings.cityPointId, n: sql<number>`count(*)::int` })
    .from(courierSettings)
    .where(eq(courierSettings.source, "city_default"))
    .groupBy(courierSettings.cityPointId)
  const usingBy = new Map(using.map((u) => [u.id, Number(u.n)]))
  const points = rows.map((p) => lite(p, provider))
  const pending = new Map<string, number>()
  let unmatched = 0
  for (const c of await candidates(d)) {
    const dec = cityDefaultDecision(c, points)
    if ("apply" in dec) pending.set(dec.apply.id, (pending.get(dec.apply.id) ?? 0) + 1)
    else if (dec.skip === "no_point" || dec.skip === "point_unverified") unmatched++
  }
  return {
    provider: provider ? { id: provider.id, label: provider.label, sandbox: provider.sandbox } : null,
    originCountries: cfg.originCountries,
    points: rows.map((p) => toPointDto(p, usingBy.get(p.id) ?? 0, provider)),
    pending: rows.filter((p) => pending.get(p.id)).map((p) => ({ pointId: p.id, city: p.city, brands: pending.get(p.id)! })),
    unmatched,
  }
}

const adminAudit = (a: AdminActor) => ({ kind: "admin" as const, id: a.userId, name: a.name, role: a.role })

/**
 * Adds (id null) or changes a city's pickup point. The address goes through the courier service's
 * address validation (a refusal is a 400 on `address`; the service down saves it unverified, and
 * nothing is applied from it until it's verified). One point per city: a second one for the same
 * city (by its matching key) is a 400 on `city`. A verified change moves every brand on the point.
 */
export async function saveCityPoint(actor: AdminActor, id: string | null, body: CityPointBody, ipHash: string | null): Promise<CityPointSavedDto> {
  const cfg = courierConfig()
  if (!cfg.originCountries.includes(body.country)) throw badRequest({ country: `Couriers collect in ${cfg.originCountries.join(", ")} only for now.` })
  const citySlug = cityKey(body.city, body.country)
  if (!citySlug) throw badRequest({ city: "Add the city." })
  const d = await db()
  const [existing] = id ? await d.select().from(courierCityPoints).where(eq(courierCityPoints.id, id)).limit(1) : [null]
  if (id && !existing) throw notFound("That pickup point doesn't exist.")
  const [clash] = await d
    .select({ id: courierCityPoints.id, city: courierCityPoints.city })
    .from(courierCityPoints)
    .where(and(eq(courierCityPoints.country, body.country), eq(courierCityPoints.citySlug, citySlug)))
    .limit(1)
  if (clash && clash.id !== id) throw badRequest({ city: `${clash.city} already has a pickup point. Edit that one instead.` })

  const provider = getCourier()
  const contactName = body.contactName?.trim() || `Yard ${body.city.trim()} desk`
  const { verified, unverifiedReason } = await validatePickupAddress(provider, { ...body, contactName }, { cityPoint: citySlug })
  const now = new Date()
  const point = verified && verified.lat !== null && verified.lng !== null ? { lat: verified.lat, lng: verified.lng } : body.lat !== undefined && body.lng !== undefined ? { lat: body.lat, lng: body.lng } : null
  const values = {
    citySlug,
    city: body.city.trim(),
    contactName,
    phone: body.phone,
    email: body.email?.trim() || YARD_CONTACT_EMAIL,
    address: body.address,
    state: body.state ?? "",
    country: body.country,
    provider: verified ? provider!.id : null,
    providerAddressCode: verified?.code ?? null,
    formattedAddress: verified?.formatted ?? null,
    verifiedAt: verified ? now : null,
    pickupLat: point?.lat ?? null,
    pickupLng: point?.lng ?? null,
    updatedBy: actor.userId,
    updatedAt: now,
  }
  const out = await withTx(async (tx) => {
    const pointId = id ?? newId("ccp")
    let row: PointRow
    if (id) [row] = await tx.update(courierCityPoints).set(values).where(eq(courierCityPoints.id, id)).returning()
    else [row] = await tx.insert(courierCityPoints).values({ id: pointId, ...values, createdBy: actor.userId, createdAt: now }).returning()
    // The brands on this point follow a verified change; an unverified one leaves them on the last verified address.
    const moved = verified
      ? await tx
          .update(courierSettings)
          .set({
            contactName: row.contactName,
            phone: row.phone,
            email: row.email,
            address: row.address,
            city: row.city,
            state: row.state,
            country: row.country,
            provider: row.provider,
            providerAddressCode: row.providerAddressCode,
            formattedAddress: row.formattedAddress,
            verifiedAt: row.verifiedAt,
            pickupLat: row.pickupLat,
            pickupLng: row.pickupLng,
            updatedBy: actor.userId,
            updatedAt: now,
          })
          .where(and(eq(courierSettings.cityPointId, row.id), eq(courierSettings.source, "city_default")))
          .returning({ brandId: courierSettings.brandId })
      : []
    await writeAudit({
      actor: adminAudit(actor),
      action: CITY_POINT_SAVED_ACTION,
      target: `${row.city} pickup point`,
      subjectType: "courier_city_point",
      subjectId: row.id,
      ipHash,
      meta: { created: !id, city: row.city, citySlug, verified: !!verified, provider: verified ? provider!.id : null, moved: moved.length },
    })
    return { row, moved: moved.map((m) => m.brandId) }
  })
  for (const b of out.moved) invalidateCourierSettings(b)
  // Brands without a verified address of their own are priced from the verified point in their state.
  invalidateStandInPoints()
  const [n] = await d.select({ n: sql<number>`count(*)::int` }).from(courierSettings).where(and(eq(courierSettings.cityPointId, out.row.id), eq(courierSettings.source, "city_default")))
  log.info(`[yard] couriers: ${actor.name} saved the ${out.row.city} pickup point (${verified ? "verified" : "not verified"}, ${out.moved.length} brands moved)`)
  const notice = unverifiedReason ? (Number(n?.n) ? `${unverifiedReason} Brands on this point keep its last verified address until then.` : unverifiedReason) : null
  return { point: toPointDto(out.row, Number(n?.n) || 0, provider), notice, moved: out.moved.length }
}

/** Removes a city's pickup point. Refused (409) while any brand ships from it: they'd lose their pickup address. */
export async function deleteCityPoint(actor: AdminActor, id: string, ipHash: string | null): Promise<{ deleted: true }> {
  return withTx(async (tx) => {
    const [p] = await tx.select().from(courierCityPoints).where(eq(courierCityPoints.id, id)).for("update").limit(1)
    if (!p) throw notFound("That pickup point doesn't exist.")
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(courierSettings).where(eq(courierSettings.cityPointId, id))
    if (Number(n?.n)) throw new HttpError(409, "conflict", `${Number(n.n) === 1 ? "1 brand ships" : `${n.n} brands ship`} from the ${p.city} pickup point. Edit its address instead, or wait until they've shared their own spot.`)
    await tx.delete(courierCityPoints).where(eq(courierCityPoints.id, id))
    await writeAudit({ actor: adminAudit(actor), action: CITY_POINT_DELETED_ACTION, target: `${p.city} pickup point`, subjectType: "courier_city_point", subjectId: id, ipHash, meta: { city: p.city } })
    afterCommit(invalidateStandInPoints)
    return { deleted: true as const }
  })
}

/* ---------- Putting brands on a point ---------- */

/**
 * The email and Studio notice for a brand Yard put on a city point: a fresh location link (the
 * brand's earlier one stops working), emailed to the link's recipients, audited as
 * shipping.courier_pickup_city_default. Runs in the caller's transaction. Nobody to email: the
 * audit row says so and nothing else is sent (the brand still sees it in Studio).
 */
async function sendCityDefaultNotice(ex: Executor, b: { id: string; name: string; founding: boolean; claimStatus: string }, p: PointRow, by: ApplyBy, ipHash: string | null, now: Date) {
  const to = (await pickupLinkContacts(ex, [b])).get(b.id) ?? []
  let linkId: string | null = null
  if (to.length) {
    const link = await issueBrandToken(b.id, by.userId, "pickup_location", { via: "email", emailed: to.length, kind: "city_default" }, now)
    linkId = link.id
    const url = pickupLinkUrl(link.token)
    for (const r of to) {
      await enqueueEmail(ex, {
        template: "brand_pickup_city_default",
        to: r.email,
        vars: { brand: b.name, city: p.city, address: pointAddress(p), url, days: PICKUP_LINK_DAYS },
        dedupeKey: `brand_pickup_city_default:${link.id}:${r.email.toLowerCase()}`.slice(0, 200),
      })
    }
  }
  if (!yardRunsBrand(b)) await notify({ kind: "brand", id: b.id }, { key: `courier-city-default:${b.id}`, template: "delivery.courier_city_default", vars: { city: p.city }, href: COURIER_PICKUP_PATH })
  await writeAudit({
    actor: by.audit,
    action: PICKUP_CITY_DEFAULT_ACTION,
    target: b.name,
    subjectType: "brand",
    subjectId: b.id,
    brandId: b.id,
    ipHash,
    meta: { template: "brand_pickup_city_default", cityPointId: p.id, city: p.city, emailed: to.length, linkId, via: by.via },
  })
  return to.length
}

/**
 * Puts one brand on a city point: its courier pickup address becomes a copy of the point (parcel
 * defaults, source city_default), then the notice. The copy is an insert that does nothing when the
 * brand has any pickup address by then, so a brand's own address is never replaced, even by a race.
 */
async function applyTo(b: Candidate, p: PointRow, by: ApplyBy, ipHash: string | null, now = new Date()): Promise<{ applied: boolean; emailed: number }> {
  const out = await withTx(async (tx) => {
    await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, b.id)).for("update").limit(1)
    const [row] = await tx
      .insert(courierSettings)
      .values({
        brandId: b.id,
        contactName: p.contactName,
        phone: p.phone,
        email: p.email,
        address: p.address,
        city: p.city,
        state: p.state,
        country: p.country,
        provider: p.provider,
        providerAddressCode: p.providerAddressCode,
        formattedAddress: p.formattedAddress,
        verifiedAt: p.verifiedAt,
        pickupLat: p.pickupLat,
        pickupLng: p.pickupLng,
        ...DEFAULT_PARCEL,
        source: "city_default",
        cityPointId: p.id,
        updatedBy: by.userId,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ brandId: courierSettings.brandId })
    if (!row) return { applied: false, emailed: 0 }
    return { applied: true, emailed: await sendCityDefaultNotice(tx, b, p, by, ipHash, now) }
  })
  if (out.applied) {
    invalidateCourierSettings(b.id)
    log.info(`[yard] couriers: ${b.name} now ships from the ${p.city} pickup point (${by.via}, ${out.emailed} emailed)`)
  }
  return out
}

function needCourier() {
  const p = getCourier()
  if (!p) throw forbidden("No courier service is connected, so there's nothing to set up yet.")
  return p
}

/**
 * "Use city pickup points for brands without an address": every listed brand the rule applies to,
 * each in its own transaction (one failure doesn't undo the rest). Answers per city and why the
 * others were left as they were.
 */
export async function applyCityPoints(actor: AdminActor, ipHash: string | null): Promise<CityPointsAppliedDto> {
  const provider = needCourier()
  const d = await db()
  const rows = await loadPoints(d)
  const points = rows.map((p) => lite(p, provider))
  const out: CityPointsAppliedDto = { applied: 0, emailed: 0, perCity: [], skipped: {}, noEmail: 0 }
  const perCity = new Map<string, number>()
  const skip = (k: CityDefaultSkip | "failed") => (out.skipped[k] = (out.skipped[k] ?? 0) + 1)
  const by: ApplyBy = { userId: actor.userId, audit: adminAudit(actor), via: "bulk" }
  for (const c of await candidates(d)) {
    const dec = cityDefaultDecision(c, points)
    if ("skip" in dec) {
      // Brands with an address or no shipping settings aren't what the action is about: only the rest are counted.
      if (dec.skip !== "has_address" && dec.skip !== "inactive") skip(dec.skip)
      continue
    }
    try {
      const r = await applyTo(c, dec.apply.row, by, ipHash)
      if (!r.applied) continue
      out.applied++
      out.emailed += r.emailed
      if (!r.emailed) out.noEmail++
      perCity.set(dec.apply.city, (perCity.get(dec.apply.city) ?? 0) + 1)
    } catch (e) {
      skip("failed")
      log.warn(`[yard] couriers: putting ${c.id} on the ${dec.apply.city} pickup point failed`, e)
    }
  }
  out.perCity = [...perCity].map(([city, brands]) => ({ city, brands }))
  if (out.applied) log.info(`[yard] couriers: ${actor.name} put ${out.applied} brands on city pickup points (${out.emailed} emailed)`)
  return out
}

/** "Use Lagos pickup point" on one brand (Admin › Delivery › Courier readiness tray). */
export async function applyCityPointToBrand(actor: AdminActor, brandId: string, ipHash: string | null): Promise<CityPointAppliedDto> {
  const provider = needCourier()
  const d = await db()
  const [c] = await candidates(d, [brandId])
  if (!c) throw notFound("That brand doesn't exist.")
  const dec = cityDefaultDecision(c, (await loadPoints(d)).map((p) => lite(p, provider)))
  if ("skip" in dec) {
    if (dec.skip === "has_address") throw new HttpError(409, "conflict", `${c.name} has its own pickup address already. Yard's city point never replaces it.`)
    throw forbidden(`${c.name} can't use a city pickup point: ${cityDefaultSkipLabels[dec.skip]}.`)
  }
  const r = await applyTo(c, dec.apply.row, { userId: actor.userId, audit: adminAudit(actor), via: "admin" }, ipHash)
  if (!r.applied) throw new HttpError(409, "conflict", `${c.name} has its own pickup address already. Yard's city point never replaces it.`)
  return { city: dec.apply.city, address: pointAddress(dec.apply.row), emailed: r.emailed }
}

/**
 * The automatic path: a brand was approved, a founding brand was created, or a founding brand was
 * claimed. Applies the brand's city point if the rule says so. On a claim of a brand already on a
 * city point (put there while nobody owned it), the new owner gets the notice and link. Never
 * throws: the action that called it has already happened.
 */
export async function autoApplyCityPoint(brandId: string, by: ApplyBy): Promise<boolean> {
  try {
    const provider = getCourier()
    if (!provider) return false
    const d = await db()
    const rows = await loadPoints(d)
    if (!rows.length) return false
    const [c] = await candidates(d, [brandId])
    if (!c) return false
    const dec = cityDefaultDecision(c, rows.map((p) => lite(p, provider)))
    if ("apply" in dec) {
      await applyTo(c, dec.apply.row, by, null)
      return true
    }
    if (by.via === "claim" && c.pickupSource === "city_default") {
      const [s] = await d.select({ pointId: courierSettings.cityPointId }).from(courierSettings).where(eq(courierSettings.brandId, brandId)).limit(1)
      const p = rows.find((x) => x.id === s?.pointId)
      if (p) await withTx((tx) => sendCityDefaultNotice(tx, { ...c, claimStatus: "claimed" }, p, by, null, new Date()))
    }
  } catch (e) {
    log.warn(`[yard] couriers: couldn't put ${brandId} on its city pickup point (${by.via})`, e)
  }
  return false
}
