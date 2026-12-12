import "server-only"
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm"
import type { CourierSettingsBody, CourierSettingsDto } from "@/lib/api/contracts/shipping"
import { courierReadiness, shipsFromCourierArea, shopperPricing } from "@/lib/courier-readiness"
import type { BrandActor } from "../auth/dal"
import { writeAudit } from "../audit"
import { db } from "../db"
import { courierCityPoints, courierSettings } from "../db/schema/courier"
import { brandInvites, brandMembers, brands } from "../db/schema"
import { users } from "../db/schema/people"
import { forwardGeocode } from "../geo/forward"
import { courierAddressLine } from "./address-line"
import { BRAND_LEAD_ROLES } from "../orders/brand-email"
import { badRequest } from "../http/errors"
import { log } from "../log"
import { applicationPickup } from "./application-pickup"
import { courierBlocker, invalidateCourierSettings, noteCourierFailure } from "./courier-quote"
import { loadBrandShipping } from "./profile"
import { courierConfig, getCourier } from "./providers"
import { CourierError, type CourierProvider } from "./providers/courier-types"
import type { PickupSource } from "@/lib/city-points"

/**
 * Studio › Shipping › Courier pickup (docs/SHIPPING.md): where couriers collect from, checked with
 * the provider's address validation when one is connected, and the default parcel.
 */

type Row = typeof courierSettings.$inferSelect
type CityPointRef = { id: string; city: string; address: string } | null

function toDto(row: Row | null, blocker: string | null, cityPoint: CityPointRef = null): CourierSettingsDto {
  const p = getCourier()
  const cfg = courierConfig()
  return {
    available: !!p,
    provider: p ? { id: p.id, label: p.label, sandbox: p.sandbox } : null,
    currency: cfg.currency,
    originCountries: cfg.originCountries,
    settings: row
      ? {
          contactName: row.contactName,
          phone: row.phone,
          email: row.email,
          address: row.address,
          city: row.city,
          state: row.state,
          country: row.country,
          lat: row.pickupLat,
          lng: row.pickupLng,
          parcelWeightGrams: row.parcelWeightGrams,
          parcelLengthCm: row.parcelLengthCm,
          parcelWidthCm: row.parcelWidthCm,
          parcelHeightCm: row.parcelHeightCm,
          verified: !!(p && row.verifiedAt && row.provider === p.id && row.providerAddressCode),
          formattedAddress: row.formattedAddress,
          verifiedAt: row.verifiedAt?.toISOString() ?? null,
          updatedAt: row.updatedAt.toISOString(),
          source: row.source as PickupSource,
          cityPoint: row.source === "city_default" ? cityPoint : null,
        }
      : null,
    blocker,
  }
}

async function read(brandId: string) {
  const d = await db()
  const [row] = await d.select().from(courierSettings).where(eq(courierSettings.brandId, brandId)).limit(1)
  return row ?? null
}

/** The city point a brand ships from, as Studio names it ("Lagos", and the address the courier collects at). */
async function cityPointOf(row: Row | null): Promise<CityPointRef> {
  if (!row?.cityPointId || row.source !== "city_default") return null
  const d = await db()
  const [p] = await d.select({ id: courierCityPoints.id, city: courierCityPoints.city }).from(courierCityPoints).where(eq(courierCityPoints.id, row.cityPointId)).limit(1)
  return p ? { id: p.id, city: p.city, address: row.formattedAddress ?? [row.address, row.city].filter(Boolean).join(", ") } : null
}

export async function studioCourierSettings(actor: BrandActor): Promise<CourierSettingsDto> {
  return courierSettingsDtoFor(actor.brandId)
}

/**
 * Who saved a pickup address, for courier_settings.updated_by and the audit row. Studio saves as the
 * brand, Admin as Yard, the link as the link; "signup" is the business address the brand typed in its
 * application, saved when Yard approves it (catalog/onboarding.ts), so it counts as the brand's own.
 */
/** `onlyVerified`: save the address only when the courier service verifies it (nothing is written otherwise; `saved` says which). */
export type PickupSaver = { userId: string | null; audit: Parameters<typeof writeAudit>[0]["actor"]; action: string; via: "studio" | "admin" | "link" | "signup"; meta?: Record<string, unknown>; onlyVerified?: boolean }

const SOURCE_OF: Record<PickupSaver["via"], PickupSource> = { studio: "brand", signup: "brand", admin: "yard", link: "link" }

/**
 * Saves the pickup address and parcel (savePickupFor). With a provider connected the address is
 * validated there first. A refusal or the provider being down saves it unverified with a notice
 * (shoppers keep getting courier prices from a stand-in sender until it's verified,
 * courier-stand-in.ts); over an address that's already verified, that one is kept and the notice
 * says so.
 */
export async function saveCourierSettings(actor: BrandActor, body: CourierSettingsBody, ipHash: string | null): Promise<CourierSettingsDto> {
  const { notice } = await savePickupFor({ id: actor.brandId, name: actor.brand.name }, body, ipHash, {
    userId: actor.userId,
    audit: { kind: "brand", id: actor.userId, name: actor.name, role: actor.role },
    action: "shipping.courier_pickup_saved",
    via: "studio",
  })
  const dto = await studioCourierSettings(actor)
  return { ...dto, notice }
}

/** The courier settings of any brand, as Studio shows them (Admin › Delivery › Courier readiness reads this too). */
export async function courierSettingsDtoFor(brandId: string): Promise<CourierSettingsDto> {
  const row = await read(brandId)
  const s = await loadBrandShipping(brandId)
  const p = getCourier()
  const cfg = courierConfig()
  const readiness = courierReadiness({ provider: p?.id ?? null, originCountries: cfg.originCountries, originCountry: s?.profile.originCountry ?? null, settings: row })
  // No shipping settings yet: checkout gives a listed brand the starter ones (from its own country,
  // shipping/quote.ts) on its first price check, so it's read as shipping from there.
  const origin = s?.profile.originCountry ?? (await brandCountry(brandId))
  const pricing = shopperPricing(readiness, shipsFromCourierArea({ originCountries: cfg.originCountries, originCountry: origin, settingsCountry: row?.country }))
  return { ...toDto(row, courierBlocker({ profile: { originCountry: origin } }, row, p), await cityPointOf(row)), readiness, pricing }
}

async function brandCountry(brandId: string): Promise<string | null> {
  const d = await db()
  const [b] = await d.select({ country: brands.country }).from(brands).where(eq(brands.id, brandId)).limit(1)
  return b?.country ?? null
}

/**
 * Which field a courier's refusal is about. Shipbubble refuses the whole request with one sentence
 * ("Please provide a full name (e.g John Doe)…", "invalid phone", "invalid email", or the address),
 * so the message is matched to the field it names; anything else stays on `address`.
 */
export function refusalFields(label: string, message: string): Record<string, string> {
  const m = message.replace(/\.$/, "").slice(0, 160)
  const low = m.toLowerCase()
  if (/full name|\bname\b/.test(low)) return { contactName: `${label} couldn't use this contact name (${m}). Try the name of the person the rider should ask for.` }
  if (/phone/.test(low)) return { phone: `${label} couldn't use this phone number (${m}). Use a Nigerian mobile number, e.g. 0803 123 4567.` }
  if (/e-?mail/.test(low)) return { email: `${label} couldn't use this email (${m}).` }
  return { address: `${label} couldn't confirm this address yet (${m}). Adding the area or a landmark usually fixes it.` }
}

/** Last resort for the courier's required email: Yard's own support address. */
export const YARD_CONTACT_EMAIL = "support@yardstore.space"

/**
 * The email couriers get when the pickup form's email is left empty: the brand's owner (then its
 * admins), else the founding claim-link address, else the email already on its pickup settings,
 * else Yard's support address.
 */
export async function brandContactEmail(brandId: string): Promise<string> {
  return (await brandContact(brandId)).email
}

/** The same lookup for both: the email above, and the name (the owner's, then the brand's). */
export async function brandContact(brandId: string): Promise<{ email: string; name: string }> {
  const d = await db()
  const [brandRow] = await d.select({ name: brands.name }).from(brands).where(eq(brands.id, brandId)).limit(1)
  const [lead] = await d
    .select({ email: users.email, name: users.name })
    .from(brandMembers)
    .innerJoin(users, eq(users.id, brandMembers.userId))
    .where(and(eq(brandMembers.brandId, brandId), eq(brandMembers.status, "active"), inArray(brandMembers.role, [...BRAND_LEAD_ROLES]), isNotNull(users.email)))
    .orderBy(desc(sql`${brandMembers.role} = 'owner'`))
    .limit(1)
  const name = lead?.name?.trim() || brandRow?.name || "Yard"
  if (lead?.email) return { email: lead.email, name }
  const [claim] = await d.select({ email: brandInvites.email }).from(brandInvites).where(and(eq(brandInvites.brandId, brandId), eq(brandInvites.kind, "founding_claim"))).limit(1)
  if (claim?.email) return { email: claim.email, name }
  const [saved] = await d.select({ email: courierSettings.email }).from(courierSettings).where(eq(courierSettings.brandId, brandId)).limit(1)
  return { email: saved?.email || YARD_CONTACT_EMAIL, name }
}

export type ValidatedPickup = { code: string; formatted: string | null; lat: number | null; lng: number | null }

/**
 * Checks a pickup address with the connected courier service (Shipbubble's address validation,
 * which retries once without coordinates when it refuses them). A definite "no" is a 400 on
 * `address`; the service not answering is `unverifiedReason` (saved, not verified). Shared by the
 * brand save below and Yard's city pickup points (city-points.ts).
 */
export type PickupCheck = { verified: ValidatedPickup | null; unverifiedReason: string | null; refusal: Record<string, string> | null; point: { lat: number; lng: number } | null }

export async function validatePickupAddress(p: CourierProvider | null, body: Pick<CourierSettingsBody, "email" | "phone" | "address" | "city" | "state" | "country" | "lat" | "lng"> & { contactName: string }, failureContext: Record<string, unknown>, opts: { keepRefusal?: boolean } = {}): Promise<PickupCheck> {
  const line = courierAddressLine(body)
  // The device location when the person used it; else the address looked up on the map first
  // (geo/forward.ts), only when it found the place itself and not just the city.
  let point = body.lat != null && body.lng != null ? { lat: body.lat, lng: body.lng } : null
  if (!point && p) {
    const found = await forwardGeocode(line, body.country)
    if (found?.precise) point = { lat: found.lat, lng: found.lng }
  }
  if (!p) return { verified: null, unverifiedReason: null, refusal: null, point }
  try {
    const verified = await p.validateAddress({ name: body.contactName, email: body.email?.trim() || YARD_CONTACT_EMAIL, phone: body.phone, address: line, city: body.city, state: body.state, country: body.country, lat: point?.lat ?? null, lng: point?.lng ?? null })
    return { verified, unverifiedReason: null, refusal: null, point }
  } catch (e) {
    // A definite "no" from the provider: something on the form is wrong. Anything else: it couldn't answer.
    if (e instanceof CourierError && e.kind === "refused") {
      if (!opts.keepRefusal) throw badRequest(refusalFields(p.label, e.message))
      return { verified: null, unverifiedReason: null, refusal: refusalFields(p.label, e.message), point }
    }
    await noteCourierFailure(p.id, "quote_failed", e, failureContext)
    return { verified: null, unverifiedReason: `${p.label} couldn't be reached, so the address is saved but not verified yet. Save again in a few minutes.`, refusal: null, point }
  }
}

/**
 * The one save path, for Studio (the brand), Admin (Yard, for a founding brand nobody has claimed
 * yet), the brand's location link (/pickup/{token}, no sign-in; `userId` null) and the application's
 * business address at approval ("signup"): the same provider validation, coordinates and unverified
 * fallback, one audit row.
 *
 * - The courier service accepts it: saved, verified.
 * - It refuses it, or can't be reached, and the brand has no verified address yet: saved anyway,
 *   unverified, with a notice saying why (nothing blocks the brand).
 * - It refuses it, or can't be reached, and the brand already has a verified address (its own, or
 *   Yard's city point): that verified address and its code are kept, so riders still collect there;
 *   only the parcel defaults are saved, and the notice says the new address isn't confirmed yet and
 *   the old one is still used (`kept`).
 */
export async function savePickupFor(brand: { id: string; name: string }, input: CourierSettingsBody, ipHash: string | null, by: PickupSaver): Promise<{ notice: string | null; verified: boolean; kept: boolean; saved?: false }> {
  // Contact name and email are optional on the form: the brand's own (its owner's) fill the gaps.
  const fill = !input.email?.trim() || !input.contactName?.trim() ? await brandContact(brand.id) : null
  const body = { ...input, email: input.email?.trim() || fill!.email, contactName: input.contactName?.trim() || fill!.name }
  const cfg = courierConfig()
  if (!cfg.originCountries.includes(body.country)) throw badRequest({ country: `Couriers collect in ${cfg.originCountries.join(", ")} only for now.` })
  const p = getCourier()
  const before = await read(brand.id)
  // A refusal, or the provider not answering, still stores the address (not verified) and the form
  // says why. Except over an address verified with this provider: that one keeps couriers working.
  const keep = !!(p && before?.verifiedAt && before.providerAddressCode && before.provider === p.id)
  const { verified, unverifiedReason, refusal, point: found } = await validatePickupAddress(p, body, { brandId: brand.id }, { keepRefusal: true })
  if (by.onlyVerified && !verified) return { notice: refusal ? Object.values(refusal)[0] : unverifiedReason, verified: false, kept: false, saved: false }
  const now = new Date()
  const d = await db()
  const parcel = { parcelWeightGrams: body.parcelWeightGrams, parcelLengthCm: body.parcelLengthCm, parcelWidthCm: body.parcelWidthCm, parcelHeightCm: body.parcelHeightCm }
  const auditBase = { actor: by.audit, action: by.action, target: brand.name, subjectType: "brand", subjectId: brand.id, brandId: brand.id, ipHash }
  const via = by.via !== "studio" ? { via: by.via } : {}

  if (keep && before && !verified) {
    // The new address isn't confirmed: the verified one (and its code) stays, the parcel is saved.
    const parcelChanged = (Object.keys(parcel) as (keyof typeof parcel)[]).some((k) => before[k] !== parcel[k])
    if (parcelChanged) {
      await d
        .update(courierSettings)
        .set({ ...parcel, updatedBy: by.userId, updatedAt: now })
        .where(eq(courierSettings.brandId, brand.id))
      invalidateCourierSettings(brand.id)
    }
    await writeAudit({
      ...auditBase,
      meta: { provider: p!.id, verified: false, kept: true, ...(refusal ? { refused: Object.keys(refusal) } : { unreachable: true }), parcelSaved: parcelChanged, city: body.city, country: body.country, ...via, ...by.meta },
    })
    const cityPoint = await cityPointOf(before)
    const where = cityPoint ? `Yard's ${cityPoint.city} pickup point` : `${by.via === "admin" ? "the brand's" : "your"} verified address${before.formattedAddress ? ` (${before.formattedAddress})` : ""}`
    const why = refusal ? Object.values(refusal)[0] : `${p!.label} couldn't be reached to confirm it. Save again in a few minutes.`
    return { notice: `The new address isn't confirmed yet, so couriers still collect from ${where}. ${why}`, verified: false, kept: true }
  }

  // The pickup point: where the provider geocoded it, else the device location it was filled from.
  const point = verified && verified.lat !== null && verified.lng !== null ? { lat: verified.lat, lng: verified.lng } : found
  const values = {
    contactName: body.contactName,
    phone: body.phone,
    email: body.email,
    address: body.address,
    city: body.city,
    state: body.state ?? "",
    country: body.country,
    provider: verified ? p!.id : null,
    providerAddressCode: verified?.code ?? null,
    formattedAddress: verified?.formatted ?? null,
    verifiedAt: verified ? now : null,
    // The order page's "about 12 km away" measures from here.
    pickupLat: point?.lat ?? null,
    pickupLng: point?.lng ?? null,
    ...parcel,
    updatedBy: by.userId,
    updatedAt: now,
    // The brand's (or Yard's) own address replaces a city point for good.
    source: SOURCE_OF[by.via],
    cityPointId: null,
  }
  await d
    .insert(courierSettings)
    .values({ brandId: brand.id, ...values })
    .onConflictDoUpdate({ target: courierSettings.brandId, set: values })
  invalidateCourierSettings(brand.id)
  await writeAudit({
    ...auditBase,
    meta: { provider: verified ? p!.id : null, verified: !!verified, ...(refusal ? { refused: Object.keys(refusal) } : {}), mapped: !!found && body.lat === undefined, city: body.city, country: body.country, fromDeviceLocation: body.lat !== undefined, ...via, ...(before?.source === "city_default" ? { replacedCityPoint: before.cityPointId } : {}), ...by.meta },
  })
  // A refusal isn't an error for the person saving: the address is saved, and a note says what the
  // courier service wanted. Couriers start once it verifies (a later save, or Yard from Admin).
  if (refusal) return { notice: `Saved. ${Object.values(refusal)[0]} Couriers start once it's confirmed.`, verified: false, kept: false }
  return { notice: unverifiedReason, verified: !!verified, kept: false }
}

/** Audit action of the application's business address saved as the pickup address at approval. */
export const PICKUP_FROM_APPLICATION_ACTION = "shipping.courier_pickup_from_application"

/**
 * At approval (catalog/onboarding.ts, after commit, in the background): the business address the
 * brand typed in its application becomes its courier pickup address, as the brand's own (source
 * "brand"), so it has no delivery setup to do. Through savePickupFor: Shipbubble verifies it, or a
 * refusal (or Shipbubble not answering) leaves it saved unverified with nothing blocked (shoppers
 * are priced from a stand-in sender meanwhile, courier-stand-in.ts). With `onlyVerified` an address
 * Shipbubble doesn't verify isn't saved ("not_verified"), so Yard's verified city point can be put
 * on the brand instead (it can book riders from that; an unverified address of its own would block
 * the point and every booking). Only when the brand has no pickup address yet, ships from the
 * courier area and typed a street line (application-pickup.ts). Never throws: the approval has
 * already happened. Answers what it did, for the log and tests.
 */
export async function savePickupFromApplication(brandId: string, data: unknown, by: { applicantId: string | null; onboardingId: string; approvedBy: string }, opts: { onlyVerified?: boolean } = {}): Promise<"verified" | "unverified" | "not_verified" | "has_address" | "no_address" | "outside_area" | "invalid" | "failed"> {
  try {
    const d = await db()
    const [b] = await d.select({ id: brands.id, name: brands.name }).from(brands).where(eq(brands.id, brandId)).limit(1)
    if (!b) return "failed"
    // Never over an address the brand (or Yard) already has.
    if (await read(b.id)) return "has_address"
    const plan = applicationPickup(data, courierConfig().originCountries)
    if ("skip" in plan) {
      if (plan.skip === "invalid") log.warn(`[yard] couriers: ${b.name}'s application address can't be a pickup address (${plan.issues?.join(", ") ?? "invalid"})`)
      return plan.skip
    }
    const r = await savePickupFor(b, plan.body, null, {
      userId: by.applicantId,
      audit: { kind: "system", id: null, name: `${b.name} (application)` },
      action: PICKUP_FROM_APPLICATION_ACTION,
      via: "signup",
      meta: { onboardingId: by.onboardingId, approvedBy: by.approvedBy },
      onlyVerified: opts.onlyVerified,
    })
    if (r.saved === false) {
      log.info(`[yard] couriers: ${b.name}'s application address isn't verified, not saved yet (Yard's city point first)`)
      return "not_verified"
    }
    log.info(`[yard] couriers: ${b.name}'s application address saved as its pickup address (${r.verified ? "verified" : "not verified yet"})`)
    return r.verified ? "verified" : "unverified"
  } catch (e) {
    log.warn(`[yard] couriers: couldn't save ${brandId}'s application address as its pickup address`, e)
    return "failed"
  }
}
