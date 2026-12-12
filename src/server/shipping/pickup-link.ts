import "server-only"
import { and, desc, eq, gt, inArray, isNotNull, ne, sql } from "drizzle-orm"
import type { PickupLinkViewDto, PickupLinkSavedDto, PickupLinkSaveBody, PickupLinkSentDto, PickupLinksBulkDto, PickupLinkStateDto } from "@/lib/api/contracts/shipping"
import type { ReverseDto } from "@/lib/api/contracts/geo"
import { COURIER_PICKUP_PATH } from "@/lib/brand-emails"
import { canAdmin } from "@/lib/permissions"
import { PICKUP_LINK_DAYS, PICKUP_LINK_STATUSES, PICKUP_REMIND_COOLDOWN_MS, pickupLinkPermission, yardRunsBrand, type CourierReadiness } from "@/lib/courier-readiness"
import { writeAudit } from "../audit"
import { refuseSampleBrand } from "../catalog/sample-guard"
import type { AdminActor } from "../auth/dal"
import { consumeToken, findToken, issueBrandToken, peekToken } from "../auth/tokens"
import { db, withTx, type Executor } from "../db"
import { auditLog, brandMembers, brands, users } from "../db/schema"
import { courierSettings } from "../db/schema/courier"
import { authTokens, brandInvites } from "../db/schema/identity"
import { enqueueEmail } from "../email"
import { getEnv } from "../env"
import { reverseGeocode } from "../geo/reverse"
import { forbidden, HttpError, notFound, rateLimited } from "../http/errors"
import { log } from "../log"
import { notify, notifyAdmins } from "../notify"
import { BRAND_LEAD_ROLES } from "../orders/brand-email"
import { dailyHit, hit } from "../security/rate-limit"
import { sha256hex } from "../security/crypto"
import { courierSettingsDtoFor, savePickupFor } from "./courier-settings"
import { loadBrandShipping } from "./profile"
import { getCourier } from "./providers"

/**
 * Location links (docs/SHIPPING.md › Courier readiness › Location link). From Admin › Delivery ›
 * Courier readiness Yard emails a brand (or copies, to send on WhatsApp) a one-time link to
 * /pickup/{token}. The brand opens it at the shop, taps "Use my current location", checks the
 * address and saves: Studio's own save (provider validation, coordinates, unverified fallback), no
 * sign-in. The link is the only credential, so:
 *
 *  - It is an auth_tokens row of purpose pickup_location: 32 random bytes in the URL, only sha256
 *    stored, bound to one brand (brand_id), created by an admin (user_id), 7 days, single use. A new
 *    link (sent or copied) expires the brand's earlier one.
 *  - It is used up only by a save the courier service verified (or any save while no courier
 *    service is connected). An address the service refused or couldn't check is saved unverified
 *    (or, over an already verified address, the verified one is kept) with a notice, and the link
 *    keeps working.
 *  - The page and its two POSTs (reverse geocode, save) are rate limited per link and per IP, and
 *    answer for the link's own brand only: nothing else is read or shown.
 *
 * Who may send: brands.email, or brands.founding for a founding brand nobody has claimed (the link
 * sets its address, which is Yard's to set). Emailing shares the one-a-day-per-brand window with
 * "Remind owner" (audit rows of either action).
 */

export const PICKUP_LINK_SENT_ACTION = "shipping.courier_pickup_link_sent"
export const PICKUP_LINK_COPIED_ACTION = "shipping.courier_pickup_link_copied"
export const PICKUP_SET_BY_LINK_ACTION = "shipping.courier_pickup_set_by_link"
/** Admin › Delivery's "Remind owner" (shipping/courier-readiness.ts). Emailing a link counts against the same daily window. */
export const PICKUP_REMIND_ACTION = "shipping.courier_pickup_reminded"
/**
 * Yard put the brand on its city's pickup point and emailed it a location link (city-points.ts).
 * That first notice is sent whatever the daily window says (it tells the brand where riders now
 * collect), but it counts toward the window: no reminder or link email follows within 24 hours.
 */
export const PICKUP_CITY_DEFAULT_ACTION = "shipping.courier_pickup_city_default"
/** The audit actions that email a brand about its pickup address: one a day per brand between them. */
export const PICKUP_EMAIL_ACTIONS = [PICKUP_REMIND_ACTION, PICKUP_LINK_SENT_ACTION, PICKUP_CITY_DEFAULT_ACTION] as const

/** The parcel a link save keeps when the brand has none saved yet (Studio's own defaults). */
const DEFAULT_PARCEL = { parcelWeightGrams: 500, parcelLengthCm: 30, parcelWidthCm: 25, parcelHeightCm: 10 }

export const pickupLinkUrl = (token: string) => `${getEnv().publicOrigin}/pickup/${token}`

type BrandRow = { id: string; name: string; founding: boolean; claimStatus: string; closedAt: Date | null; reviewStatus: string }

async function loadBrand(ex: Executor, brandId: string): Promise<BrandRow | null> {
  const [b] = await ex
    .select({ id: brands.id, name: brands.name, founding: brands.founding, claimStatus: brands.claimStatus, closedAt: brands.closedAt, reviewStatus: brands.reviewStatus })
    .from(brands)
    .where(eq(brands.id, brandId))
    .limit(1)
  return b ?? null
}

/* ---------- Who gets the email ---------- */

/**
 * The addresses a location link is emailed to, per brand. A brand with an owner: its active owners
 * and admins (never Yard setup). A founding brand nobody has claimed: the address its pending claim
 * link went to, and the pickup contact email if one was saved. One list per brand, deduplicated
 * (lower-cased); the readiness list counts these, the send emails them.
 */
export async function pickupLinkContacts(ex: Executor, list: { id: string; founding: boolean; claimStatus: string }[]): Promise<Map<string, { email: string; name: string | null }[]>> {
  const out = new Map<string, { email: string; name: string | null }[]>(list.map((b) => [b.id, []]))
  const owned = list.filter((b) => !yardRunsBrand(b)).map((b) => b.id)
  const yard = list.filter((b) => yardRunsBrand(b)).map((b) => b.id)
  const add = (brandId: string, email: string | null, name: string | null) => {
    if (!email) return
    const to = out.get(brandId)
    if (to && !to.some((x) => x.email.toLowerCase() === email.toLowerCase())) to.push({ email, name })
  }
  if (owned.length) {
    const leads = await ex
      .select({ brandId: brandMembers.brandId, email: users.email, name: users.name })
      .from(brandMembers)
      .innerJoin(users, eq(users.id, brandMembers.userId))
      .where(and(inArray(brandMembers.brandId, owned), eq(brandMembers.status, "active"), inArray(brandMembers.role, [...BRAND_LEAD_ROLES]), isNotNull(users.email)))
      .orderBy(brandMembers.brandId, desc(sql`${brandMembers.role} = 'owner'`))
    for (const r of leads) add(r.brandId, r.email, r.name)
  }
  if (yard.length) {
    const [claims, settings] = await Promise.all([
      ex
        .select({ brandId: brandInvites.brandId, email: brandInvites.email })
        .from(brandInvites)
        .where(and(inArray(brandInvites.brandId, yard), eq(brandInvites.kind, "founding_claim"), eq(brandInvites.status, "pending"))),
      // Not a city point's contact: that's Yard's own office, not the brand.
      ex
        .select({ brandId: courierSettings.brandId, email: courierSettings.email, name: courierSettings.contactName })
        .from(courierSettings)
        .where(and(inArray(courierSettings.brandId, yard), ne(courierSettings.source, "city_default"))),
    ])
    for (const r of claims) add(r.brandId, r.email, null)
    for (const r of settings) add(r.brandId, r.email, r.name)
  }
  return out
}

/** Each brand's latest location link, while Yard keeps the row (a day past use or expiry, tokens.ts purgeTokens). */
export async function latestPickupLinks(ex: Executor, brandIds: string[], now = new Date()): Promise<Map<string, PickupLinkStateDto>> {
  if (!brandIds.length) return new Map()
  const rows = await ex
    .selectDistinctOn([authTokens.brandId], { brandId: authTokens.brandId, createdAt: authTokens.createdAt, expiresAt: authTokens.expiresAt, usedAt: authTokens.usedAt, meta: authTokens.meta })
    .from(authTokens)
    .where(and(eq(authTokens.purpose, "pickup_location"), inArray(authTokens.brandId, brandIds)))
    .orderBy(authTokens.brandId, desc(authTokens.createdAt))
  return new Map(
    rows.map((r) => {
      const meta = (r.meta ?? {}) as { via?: string; emailed?: number }
      const state: PickupLinkStateDto["state"] = r.usedAt ? "used" : r.expiresAt.getTime() <= now.getTime() ? "expired" : "active"
      return [
        r.brandId!,
        { via: meta.via === "copy" ? "copy" : "email", at: r.createdAt.toISOString(), emailed: Number(meta.emailed) || 0, expiresAt: r.expiresAt.toISOString(), state, usedAt: r.usedAt?.toISOString() ?? null },
      ] as const
    }),
  )
}

/* ---------- Admin: send, copy, bulk ---------- */

/** Where the brand stands for a link: its readiness (by the checkout rule) and its contacts. */
async function linkTarget(ex: Executor, actor: AdminActor, brandId: string) {
  refuseSampleBrand(brandId)
  const b = await loadBrand(ex, brandId)
  if (!b || b.closedAt) throw notFound("That brand doesn't exist.")
  const permission = pickupLinkPermission(b)
  if (!canAdmin(actor.role, permission)) throw forbidden(yardRunsBrand(b) ? "Only the Owner role sets up founding brands, so only an Owner can send this brand a location link." : "Your role can't email brands.")
  if (b.reviewStatus === "suspended") throw forbidden(`Yard has suspended ${b.name}. Reinstate it before asking for its pickup address.`)
  if (!getCourier()) throw forbidden("No courier service is connected, so there's nothing to set up yet.")
  const s = await courierSettingsDtoFor(b.id)
  const status = s.readiness as CourierReadiness
  const profile = await loadBrandShipping(b.id)
  if (profile && !s.originCountries.includes(profile.profile.originCountry)) throw forbidden(`${b.name} ships from outside the area the courier service collects in, so a pickup address won't turn on live courier prices.`)
  if (!PICKUP_LINK_STATUSES.includes(status)) {
    throw forbidden(status === "ready" ? `${b.name} is ready for live courier prices already.` : status === "no_profile" ? `${b.name} has no shipping settings yet, so a pickup address alone won't turn on live courier prices. Remind the owner instead.` : `A pickup address won't change ${b.name}'s courier prices (${s.blocker ?? "outside the courier area"}).`)
  }
  return { b, status }
}

/** The last email about the pickup address within the daily window, or null. */
async function lastPickupEmail(ex: Executor, brandId: string, now: Date) {
  const [last] = await ex
    .select({ at: auditLog.at })
    .from(auditLog)
    .where(and(inArray(auditLog.action, [...PICKUP_EMAIL_ACTIONS]), eq(auditLog.subjectType, "brand"), eq(auditLog.subjectId, brandId), gt(auditLog.at, new Date(now.getTime() - PICKUP_REMIND_COOLDOWN_MS))))
    .orderBy(desc(auditLog.at))
    .limit(1)
  return last?.at ?? null
}

const adminAudit = (a: AdminActor) => ({ kind: "admin" as const, id: a.userId, name: a.name, role: a.role })

/**
 * "Send location link": a new link (the brand's earlier one stops working), emailed to the brand's
 * contacts, with a Studio notification for a brand with an owner. One email a day per brand (shared
 * with "Remind owner"); the brand row is locked while that's checked, so two admins clicking at once
 * send one. 409 when there's no address on file (copy the link instead).
 */
export async function sendPickupLink(actor: AdminActor, brandId: string, ipHash: string | null, now = new Date()): Promise<PickupLinkSentDto> {
  return withTx(async (tx) => {
    await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, brandId)).for("update").limit(1)
    const { b, status } = await linkTarget(tx, actor, brandId)
    const last = await lastPickupEmail(tx, b.id, now)
    if (last) {
      const retry = Math.max(60, Math.ceil((last.getTime() + PICKUP_REMIND_COOLDOWN_MS - now.getTime()) / 1000))
      throw rateLimited(retry, `${b.name} was emailed about its pickup address in the last 24 hours. One email a day per brand.`)
    }
    const to = (await pickupLinkContacts(tx, [b])).get(b.id) ?? []
    if (!to.length) throw new HttpError(409, "conflict", `There's no email address on file for ${b.name}. Copy the link and send it another way.`)
    const link = await issueBrandToken(b.id, actor.userId, "pickup_location", { via: "email", emailed: to.length }, now)
    const url = pickupLinkUrl(link.token)
    for (const r of to) {
      await enqueueEmail(tx, { template: "brand_pickup_link", to: r.email, vars: { brand: b.name, url, days: PICKUP_LINK_DAYS }, dedupeKey: `brand_pickup_link:${link.id}:${r.email.toLowerCase()}`.slice(0, 200) })
    }
    // A brand with an owner also sees it in Studio, where it can set the address itself.
    if (!yardRunsBrand(b)) await notify({ kind: "brand", id: b.id }, { key: `courier-pickup-needed:${b.id}`, template: "delivery.courier_pickup_needed", href: COURIER_PICKUP_PATH })
    await writeAudit({
      actor: adminAudit(actor),
      action: PICKUP_LINK_SENT_ACTION,
      target: b.name,
      subjectType: "brand",
      subjectId: b.id,
      brandId: b.id,
      ipHash,
      meta: { template: "brand_pickup_link", emailed: to.length, linkId: link.id, replaced: link.replaced, expiresAt: link.expiresAt.toISOString(), status },
    })
    log.info(`[yard] couriers: ${actor.name} sent ${b.name} a location link (${to.length} emailed)`)
    return { via: "email", at: now.toISOString(), emailed: to.length, expiresAt: link.expiresAt.toISOString() }
  })
}

/**
 * "Copy link": a new link to send another way (WhatsApp), returned once. The brand's earlier link,
 * emailed or copied, stops working. No email, so no daily window; the route limits how often.
 */
export async function copyPickupLink(actor: AdminActor, brandId: string, ipHash: string | null, now = new Date()): Promise<PickupLinkSentDto> {
  return withTx(async (tx) => {
    await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, brandId)).for("update").limit(1)
    const { b, status } = await linkTarget(tx, actor, brandId)
    const link = await issueBrandToken(b.id, actor.userId, "pickup_location", { via: "copy", emailed: 0 }, now)
    await writeAudit({ actor: adminAudit(actor), action: PICKUP_LINK_COPIED_ACTION, target: b.name, subjectType: "brand", subjectId: b.id, brandId: b.id, ipHash, meta: { linkId: link.id, replaced: link.replaced, expiresAt: link.expiresAt.toISOString(), status } })
    return { via: "copy", at: now.toISOString(), emailed: 0, expiresAt: link.expiresAt.toISOString(), url: pickupLinkUrl(link.token) }
  })
}

/**
 * "Send to all not-ready brands with an email": one sendPickupLink per eligible brand (each its own
 * transaction, so one failure doesn't undo the rest). Left out and counted: brands emailed in the
 * last 24 hours, with no address on file, or that this admin's role can't send to.
 */
export async function sendPickupLinksBulk(actor: AdminActor, ipHash: string | null, list: { id: string; founding: boolean; claimStatus: string; status: CourierReadiness; remindedAt: string | null; contacts: number; shipsFromArea: boolean }[], now = new Date()): Promise<PickupLinksBulkDto> {
  const out: PickupLinksBulkDto = { sent: 0, emailed: 0, skipped: { cooldown: 0, noEmail: 0, notAllowed: 0, failed: 0 } }
  for (const r of list) {
    if (!PICKUP_LINK_STATUSES.includes(r.status) || !r.shipsFromArea) continue
    if (!canAdmin(actor.role, pickupLinkPermission(r))) {
      out.skipped.notAllowed++
      continue
    }
    if (r.contacts < 1) {
      out.skipped.noEmail++
      continue
    }
    if (r.remindedAt && now.getTime() - Date.parse(r.remindedAt) < PICKUP_REMIND_COOLDOWN_MS) {
      out.skipped.cooldown++
      continue
    }
    try {
      const s = await sendPickupLink(actor, r.id, ipHash, now)
      out.sent++
      out.emailed += s.emailed
    } catch (e) {
      if (e instanceof HttpError && e.status === 429) out.skipped.cooldown++
      else if (e instanceof HttpError && e.status === 409) out.skipped.noEmail++
      else {
        out.skipped.failed++
        if (!(e instanceof HttpError)) log.warn(`[yard] couriers: bulk location link to ${r.id} failed`, e)
      }
    }
  }
  if (out.sent) log.info(`[yard] couriers: ${actor.name} sent ${out.sent} location links (${out.emailed} emailed)`)
  return out
}

/* ---------- The brand's page: /pickup/{token} ---------- */

/** The link's state, and when it works, what the page shows: the brand's name and its own saved pickup details. Nothing else is read. */
export async function pickupLinkView(token: string, now = new Date()): Promise<PickupLinkViewDto> {
  const row = await findToken(token, "pickup_location")
  if (!row?.brandId) return { state: "invalid", brand: null }
  const d = await db()
  const b = await loadBrand(d, row.brandId)
  if (!b || b.closedAt || b.reviewStatus === "suspended") return { state: "invalid", brand: null }
  if (row.usedAt) return { state: "used", brand: b.name }
  if (row.expiresAt.getTime() <= now.getTime()) return { state: "expired", brand: b.name }
  const s = await courierSettingsDtoFor(b.id)
  // On Yard's city pickup point the saved details are Yard's office, not the brand's: start empty.
  const saved = s.settings?.source === "city_default" ? null : s.settings
  // Who to put in the contact fields when nothing is saved: the person it was emailed to, as Yard knows them.
  const contact = saved ? null : ((await pickupLinkContacts(d, [b])).get(b.id)?.[0] ?? null)
  return {
    state: "ok",
    brand: b.name,
    expiresAt: row.expiresAt.toISOString(),
    provider: s.provider?.label ?? null,
    country: saved?.country ?? s.originCountries[0] ?? "NG",
    originCountries: s.originCountries,
    cityPoint: s.settings?.cityPoint ? { city: s.settings.cityPoint.city, address: s.settings.cityPoint.address } : null,
    prefill: {
      contactName: saved?.contactName ?? contact?.name ?? "",
      phone: saved?.phone ?? "",
      email: saved?.email ?? contact?.email ?? "",
      address: saved?.address ?? "",
      city: saved?.city ?? "",
      state: saved?.state ?? "",
    },
  }
}

const linkRefusal = (state: "invalid" | "expired" | "used", brand: string | null) =>
  state === "used"
    ? new HttpError(410, "gone", `This link was already used${brand ? `: ${brand}'s pickup address is saved` : ""}. Ask Yard for a new link to change it.`, { link: "used" })
    : state === "expired"
      ? new HttpError(410, "gone", "This link has expired or Yard sent a newer one. Ask Yard for a new link.", { link: "expired" })
      : new HttpError(404, "not_found", "This link isn't valid. Open the whole link from Yard's email, or ask Yard for a new one.", { link: "invalid" })

/** Per-link limits on top of the route's per-IP ones: a minute's burst and a day's total. */
async function limitLink(action: string, token: string, perMinute: number, perDay: number) {
  const key = `${action}:link:${sha256hex(token).slice(0, 24)}`
  const r = hit(key, perMinute, 60)
  if (!r.ok) throw rateLimited(r.retryAfter)
  const day = await dailyHit(`${key}:day`, perDay)
  if (!day.ok) throw rateLimited(day.retryAfter, "This link has been used a lot today. Try again tomorrow, or type the address.")
}

/** The live link's row and brand, or the page's refusal (410 used or expired, 404 unknown). */
async function liveLink(token: string) {
  const row = await peekToken(token, "pickup_location")
  if (!row?.brandId) {
    const v = await pickupLinkView(token)
    throw linkRefusal(v.state === "ok" ? "invalid" : v.state, v.state === "ok" ? null : v.brand)
  }
  const b = await loadBrand(await db(), row.brandId)
  if (!b || b.closedAt || b.reviewStatus === "suspended") throw linkRefusal("invalid", null)
  return { row, b }
}

/** "Use my current location" on the link page: the link authorises the lookup (same geocoder and cache as /api/geo/reverse). */
export async function pickupLinkReverse(token: string, lat: number, lng: number): Promise<ReverseDto> {
  await limitLink("pickup.reverse", token, 10, 100)
  await liveLink(token)
  const r = await reverseGeocode(lat, lng)
  if (!r) throw new HttpError(404, "not_found", "We couldn't find an address at your location. Type your address instead.")
  return { line1: r.line1, city: r.city, region: r.region, postcode: r.postcode, country: r.country, approximate: r.approximate }
}

/**
 * The brand saves its pickup address from the link: Studio's save, audited as
 * shipping.courier_pickup_set_by_link. The link is used up once the courier service verified the
 * address (or no service is connected); then the brand's members are told in Studio and the admins
 * who see Delivery are told too. An address the service refused or couldn't check is saved
 * unverified (or, over an already verified address, the verified one is kept) with a notice, and the
 * link keeps working so they can try again.
 */
export async function savePickupByLink(body: PickupLinkSaveBody, ipHash: string | null): Promise<PickupLinkSavedDto> {
  const { token, ...address } = body
  await limitLink("pickup.save", token, 5, 30)
  const { row, b } = await liveLink(token)
  const current = await courierSettingsDtoFor(b.id)
  const parcel = current.settings
    ? { parcelWeightGrams: current.settings.parcelWeightGrams, parcelLengthCm: current.settings.parcelLengthCm, parcelWidthCm: current.settings.parcelWidthCm, parcelHeightCm: current.settings.parcelHeightCm }
    : DEFAULT_PARCEL
  const { notice, verified } = await savePickupFor({ id: b.id, name: b.name }, { ...address, ...parcel }, ipHash, {
    userId: null,
    audit: { kind: "system", id: null, name: `${b.name} (location link)` },
    action: PICKUP_SET_BY_LINK_ACTION,
    via: "link",
    meta: { linkId: row.id, linkBy: row.userId },
  })
  const provider = getCourier()
  if (provider && !verified) {
    // Not verified (refused, or the service didn't answer): the link keeps working so they can try again.
    return { brand: b.name, done: false, verified: false, ready: false, notice: notice ?? `${provider.label} couldn't check the address just now. Try again in a few minutes with this same link.` }
  }
  // Compare-and-set: a second tab saving at the same moment saved the same brand; only one uses the link up.
  const used = await consumeToken(token, "pickup_location")
  const after = await courierSettingsDtoFor(b.id)
  const ready = after.readiness === "ready"
  if (used) {
    const vars = { brand: b.name, city: address.city, ready: ready ? 1 : 0 }
    await notify({ kind: "brand", id: b.id }, { key: `courier-pickup-set-by-link:${b.id}`, template: "delivery.courier_pickup_set_by_link", vars, href: COURIER_PICKUP_PATH }).catch((e) => log.warn(`[yard] couriers: couldn't notify ${b.id} of its link save`, e))
    await notifyAdmins("shipping.view", { key: `courier-pickup-link-used:${b.id}`, template: "delivery.courier_pickup_link_used", vars, href: `/admin/delivery?pickup=${encodeURIComponent(b.id)}#courier-readiness` }).catch((e) => log.warn(`[yard] couriers: couldn't notify admins of ${b.id}'s link save`, e))
    log.info(`[yard] couriers: ${b.name} set its pickup address from a location link (${ready ? "ready" : (after.readiness ?? "saved")})`)
  }
  return { brand: b.name, done: true, verified, ready, notice: null }
}

