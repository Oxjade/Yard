import "server-only"
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm"
import type { AdminCourierReadinessDto, CourierPickupRemindDto, CourierReadinessRowDto, CourierSettingsBody, CourierSettingsDto } from "@/lib/api/contracts/shipping"
import { COURIER_PICKUP_PATH } from "@/lib/brand-emails"
import { courierReadiness, PICKUP_REMIND_COOLDOWN_MS, yardRunsBrand } from "@/lib/courier-readiness"
import { writeAudit } from "../audit"
import type { AdminActor } from "../auth/dal"
import { brandListedSql } from "../catalog/sellable"
import { refuseSampleBrand } from "../catalog/sample-guard"
import { db, withTx } from "../db"
import { auditLog, brands } from "../db/schema"
import { courierCityPoints, courierSettings } from "../db/schema/courier"
import type { PickupSource } from "@/lib/city-points"
import { cityMatches } from "./city-points"
import { shippingProfiles } from "../db/schema/shipping"
import { forbidden, notFound, rateLimited } from "../http/errors"
import { log } from "../log"
import { notify } from "../notify"
import { emailBrandLeads } from "../orders/brand-email"
import { courierSettingsDtoFor, savePickupFor } from "./courier-settings"
import { createStarterShipping } from "./profile"
import { latestPickupLinks, PICKUP_EMAIL_ACTIONS, PICKUP_REMIND_ACTION, pickupLinkContacts } from "./pickup-link"
import { courierConfig, getCourier } from "./providers"

/**
 * Admin › Delivery › Courier readiness (docs/SHIPPING.md › Courier readiness). Which public brands'
 * shoppers get live courier prices, and why not for the rest (lib/courier-readiness.ts, the rule
 * checkout uses). Yard can set any brand's pickup address (brands.founding),
 * through the same save as Studio (an owned brand is told in Studio); a brand with an owner can also get a reminder (brands.email, one a
 * day per brand: an in-app notification and an email to its owners and admins). Either kind can be
 * sent a one-time location link to set it from a phone (shipping/pickup-link.ts), which shares the
 * one-email-a-day window.
 *
 * The list is one query over listed brands (no provider calls), read only when an admin opens the page.
 */

export const PICKUP_SET_ACTION = "shipping.courier_pickup_set_by_yard"
export { PICKUP_REMIND_ACTION }

export async function adminCourierReadiness(): Promise<AdminCourierReadinessDto> {
  const p = getCourier()
  const cfg = courierConfig()
  const d = await db()
  const rows = await d
    .select({
      id: brands.id,
      name: brands.name,
      handle: brands.handle,
      city: brands.city,
      founding: brands.founding,
      claimStatus: brands.claimStatus,
      originCountry: shippingProfiles.originCountry,
      sProvider: courierSettings.provider,
      sCode: courierSettings.providerAddressCode,
      sVerifiedAt: courierSettings.verifiedAt,
      sCountry: courierSettings.country,
      sCity: courierSettings.city,
      sBrand: courierSettings.brandId,
      sSource: courierSettings.source,
      sPoint: courierSettings.cityPointId,
      sAddress: courierSettings.address,
      sFormatted: courierSettings.formattedAddress,
      pointCity: courierCityPoints.city,
    })
    .from(brands)
    .leftJoin(shippingProfiles, eq(shippingProfiles.brandId, brands.id))
    .leftJoin(courierSettings, eq(courierSettings.brandId, brands.id))
    .leftJoin(courierCityPoints, eq(courierCityPoints.id, courierSettings.cityPointId))
    .where(brandListedSql())
    .orderBy(brands.name)
  // The last email about it per brand within 30 days, a reminder or a location link (audit_log_at_ix bounds the scan).
  const ids = rows.map((r) => r.id)
  const [reminders, contacts, links, matches] = await Promise.all([
    d
      .select({ brandId: auditLog.subjectId, at: sql<Date>`max(${auditLog.at})`.mapWith((v) => new Date(v as string)) })
      .from(auditLog)
      .where(and(inArray(auditLog.action, [...PICKUP_EMAIL_ACTIONS]), gt(auditLog.at, new Date(Date.now() - 30 * 24 * 3600_000))))
      .groupBy(auditLog.subjectId),
    pickupLinkContacts(d, rows),
    latestPickupLinks(d, ids),
    // Brands with no pickup address: the verified city point "Use … pickup point" would apply.
    cityMatches(d, rows.filter((r) => !r.sBrand)),
  ])
  const remindedAt = new Map(reminders.map((r) => [r.brandId, r.at.toISOString()]))
  const out: CourierReadinessRowDto[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    handle: r.handle,
    city: r.city,
    pickupCity: r.sCity ?? null,
    founding: r.founding,
    claimStatus: (r.claimStatus as CourierReadinessRowDto["claimStatus"]) ?? "none",
    status: courierReadiness({
      provider: p?.id ?? null,
      originCountries: cfg.originCountries,
      originCountry: r.originCountry ?? null,
      settings: r.sBrand ? { provider: r.sProvider, providerAddressCode: r.sCode, verifiedAt: r.sVerifiedAt, country: r.sCountry ?? "", source: r.sSource } : null,
    }),
    verifiedAt: r.sVerifiedAt?.toISOString() ?? null,
    remindedAt: remindedAt.get(r.id) ?? null,
    contacts: contacts.get(r.id)?.length ?? 0,
    shipsFromArea: !r.originCountry || cfg.originCountries.includes(r.originCountry),
    link: links.get(r.id) ?? null,
    pickupSource: (r.sBrand ? r.sSource : null) as PickupSource | null,
    cityPoint: r.sSource === "city_default" && r.sPoint ? { id: r.sPoint, city: r.pointCity ?? r.sCity ?? "", address: r.sFormatted ?? [r.sAddress, r.sCity].filter(Boolean).join(", ") } : null,
    cityMatch: matches.get(r.id) ?? null,
  }))
  return { provider: p ? { id: p.id, label: p.label, sandbox: p.sandbox } : null, originCountries: cfg.originCountries, brands: out }
}

async function brandOf(brandId: string) {
  refuseSampleBrand(brandId)
  const d = await db()
  const [b] = await d.select({ id: brands.id, name: brands.name, founding: brands.founding, claimStatus: brands.claimStatus, closedAt: brands.closedAt, currency: brands.currency }).from(brands).where(eq(brands.id, brandId)).limit(1)
  if (!b || b.closedAt) throw notFound("That brand doesn't exist.")
  return b
}

/** The pickup form's data for any listed brand (Admin › Delivery › Courier readiness). */
export async function adminPickupSettings(brandId: string): Promise<CourierSettingsDto> {
  const b = await brandOf(brandId)
  return courierSettingsDtoFor(b.id)
}

/**
 * Yard saves a brand's pickup address, for any brand: Studio's own save (provider validation,
 * coordinates, unverified fallback), audited as Yard. No brand approval: checkout prices couriers
 * from it at once. A brand with no shipping settings yet gets the starter setup first (origin from
 * this address), so it can be quoted. A brand with an owner gets a Studio notification saying Yard
 * set it, so the owner can check or change it in Studio › Shipping.
 */
export async function adminSavePickup(actor: AdminActor, brandId: string, body: CourierSettingsBody, ipHash: string | null): Promise<CourierSettingsDto> {
  const b = await brandOf(brandId)
  const d = await db()
  const [profile] = await d.select({ brandId: shippingProfiles.brandId }).from(shippingProfiles).where(eq(shippingProfiles.brandId, b.id)).limit(1)
  if (!profile) await createStarterShipping({ id: b.id, country: body.country, city: body.city, currency: b.currency }, { handling: [1, 3] })
  const { notice, verified, kept } = await savePickupFor({ id: b.id, name: b.name }, body, ipHash, {
    userId: actor.userId,
    audit: { kind: "admin", id: actor.userId, name: actor.name, role: actor.role },
    action: PICKUP_SET_ACTION,
    via: "admin",
    ...(profile ? {} : { meta: { createdShipping: true } }),
  })
  // Kept: the new address wasn't confirmed and the brand's verified one still stands, so there's nothing new to tell it.
  if (!yardRunsBrand(b) && !kept) {
    try {
      await notify({ kind: "brand", id: b.id }, { key: `courier-pickup-yard:${b.id}`, template: "delivery.courier_pickup_set_by_yard", vars: { city: body.city, ready: verified ? 1 : 0 }, href: COURIER_PICKUP_PATH })
    } catch (e) {
      log.warn("courier pickup: owner notification failed", { brandId: b.id, err: String(e) })
    }
  }
  return { ...(await courierSettingsDtoFor(b.id)), notice }
}

/**
 * "Remind owner": an in-app notification to the brand and an email to its owners and admins, at
 * most once per brand in any 24 hours (whoever sends it). The brand row is locked while the window
 * is checked, so two admins clicking at once send one.
 */
export async function remindPickup(actor: AdminActor, brandId: string, ipHash: string | null, now = new Date()): Promise<CourierPickupRemindDto> {
  const b = await brandOf(brandId)
  if (yardRunsBrand(b)) throw forbidden("Nobody has claimed this brand yet, so there's no owner to remind. Set the pickup address yourself.")
  const p = getCourier()
  if (!p) throw forbidden("No courier service is connected, so there's nothing to set up yet.")
  const s = await courierSettingsDtoFor(b.id)
  if (!s.blocker) throw forbidden(`${b.name} is ready for live courier prices already.`)
  return withTx(async (tx) => {
    await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, b.id)).for("update").limit(1)
    const [last] = await tx
      .select({ at: auditLog.at })
      .from(auditLog)
      .where(and(inArray(auditLog.action, [...PICKUP_EMAIL_ACTIONS]), eq(auditLog.subjectType, "brand"), eq(auditLog.subjectId, b.id), gt(auditLog.at, new Date(now.getTime() - PICKUP_REMIND_COOLDOWN_MS))))
      .orderBy(desc(auditLog.at))
      .limit(1)
    if (last) {
      const retry = Math.max(60, Math.ceil((last.at.getTime() + PICKUP_REMIND_COOLDOWN_MS - now.getTime()) / 1000))
      throw rateLimited(retry, `${b.name} was emailed about its pickup address in the last 24 hours. One email a day per brand.`)
    }
    const emailed = await emailBrandLeads(tx, b.id, "brand_courier_pickup", { provider: p.label }, `brand_courier_pickup:${b.id}:${now.toISOString().slice(0, 13)}`)
    await notify({ kind: "brand", id: b.id }, { key: `courier-pickup-needed:${b.id}`, template: "delivery.courier_pickup_needed", href: COURIER_PICKUP_PATH })
    await writeAudit({
      actor: { kind: "admin", id: actor.userId, name: actor.name, role: actor.role },
      action: PICKUP_REMIND_ACTION,
      target: b.name,
      subjectType: "brand",
      subjectId: b.id,
      brandId: b.id,
      ipHash,
      meta: { template: "brand_courier_pickup", emailed, notified: true, blocker: s.blocker },
    })
    log.info(`[yard] couriers: ${actor.name} reminded ${b.name} to add a pickup address (${emailed} emailed)`)
    return { remindedAt: now.toISOString(), emailed }
  })
}
