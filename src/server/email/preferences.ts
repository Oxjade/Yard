import "server-only"
import { hkdfSync } from "node:crypto"
import { and, eq, inArray, sql } from "drizzle-orm"
import type { OFFERS_CONSENT_SOURCES } from "@/lib/api/contracts/enums"
import { db, type Executor } from "../db"
import { users } from "../db/schema"
import { emailSuppressions, notificationPreferences } from "../db/schema/engagement"
import { newsletterRecipients } from "../db/schema/newsletter"
import { getEnv } from "../env"
import { newId } from "../ids"
import { yard } from "../state"
import { decodeUnsubscribeToken, encodeUnsubscribeToken } from "./unsubscribe-token"
import { TRANSACTIONAL, type EmailCategory } from "./templates"

/**
 * Notification preferences, suppressions and unsubscribe tokens. Optional categories follow the
 * user's preferences and any suppression on the address; transactional mail (account, orders,
 * payouts) is stopped only by a bounce or complaint.
 */
export type OptionalCategory = "drops" | "price_drops" | "back_in_stock" | "brand_news" | "marketing"
export const OPTIONAL_CATEGORIES: readonly OptionalCategory[] = ["drops", "price_drops", "back_in_stock", "brand_news", "marketing"]
/**
 * Topics that notify in the app and by push. Marketing (news and offers from Yard, the Newsletter)
 * is email only; `offers` (Offers & picks: promotional pushes, src/server/promos) is in-app and push
 * only, and opt-in.
 */
export type InAppCategory = Exclude<OptionalCategory, "marketing"> | "offers"
export type OffersConsentSource = (typeof OFFERS_CONSENT_SOURCES)[number]

export type Preferences = {
  email: Record<OptionalCategory, boolean>
  inApp: Record<InAppCategory, boolean>
}

type PrefRow = typeof notificationPreferences.$inferSelect

/**
 * No row = these. Marketing starts OFF for everyone, existing accounts included: the privacy policy
 * sends marketing emails "with your consent", so only someone who switched it on gets them. Offers
 * (promotional pushes) start OFF for the same reason, and for Apple's rule 4.5.4 (explicit opt-in).
 */
const DEFAULTS: Preferences = {
  email: { drops: true, price_drops: true, back_in_stock: true, brand_news: true, marketing: false },
  inApp: { drops: true, price_drops: true, back_in_stock: true, brand_news: true, offers: false },
}

function toPrefs(row: PrefRow | undefined): Preferences {
  if (!row) return structuredClone(DEFAULTS)
  return {
    email: { drops: row.emailDrops, price_drops: row.emailPriceDrops, back_in_stock: row.emailBackInStock, brand_news: row.emailBrandNews, marketing: row.emailMarketing },
    inApp: { drops: row.inappDrops, price_drops: row.inappPriceDrops, back_in_stock: row.inappBackInStock, brand_news: row.inappBrandNews, offers: row.inappOffers },
  }
}

export async function getPreferences(userId: string, ex?: Executor): Promise<Preferences> {
  const d = ex ?? (await db())
  const [row] = await d.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId)).limit(1)
  return toPrefs(row)
}

/** Preferences for many users at once (jobs). */
export async function getPreferencesMany(userIds: string[]): Promise<Map<string, Preferences>> {
  const out = new Map<string, Preferences>()
  if (!userIds.length) return out
  const d = await db()
  const rows = await d.select().from(notificationPreferences).where(inArray(notificationPreferences.userId, userIds))
  for (const id of userIds) out.set(id, toPrefs(undefined))
  for (const r of rows) out.set(r.userId, toPrefs(r))
  return out
}

export type PreferencesPatch = { email?: Partial<Record<OptionalCategory, boolean>>; inApp?: Partial<Record<InAppCategory, boolean>> }

/** Drops keys sent as undefined, so a patch only ever changes the flags it names. */
const given = <T extends object>(o: T | undefined): Partial<T> => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => typeof v === "boolean")) as Partial<T>

/**
 * Merges a patch into the user's preferences (call inside withTx). A flag the patch doesn't name
 * keeps its stored value: the shipped apps send only the switch that changed and know nothing of
 * `offers`, so their saves never touch it. Turning a category back on lifts an unsubscribe
 * suppression for it. Switching offers on records when and from where (`offersSource`, default
 * "settings"); switching it off clears both; a save that leaves it on keeps the first record.
 */
export async function updatePreferences(userId: string, patch: PreferencesPatch, opts: { offersSource?: OffersConsentSource; now?: Date } = {}): Promise<Preferences> {
  const d = await db()
  const [row] = await d.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId)).limit(1)
  const cur = toPrefs(row)
  const next: Preferences = { email: { ...cur.email, ...given(patch.email) }, inApp: { ...cur.inApp, ...given(patch.inApp) } }
  const now = opts.now ?? new Date()
  const consent = !next.inApp.offers
    ? { offersConsentAt: null, offersConsentSource: null }
    : cur.inApp.offers && row?.offersConsentAt && row.offersConsentSource
      ? { offersConsentAt: row.offersConsentAt, offersConsentSource: row.offersConsentSource }
      : { offersConsentAt: now, offersConsentSource: opts.offersSource ?? "settings" }
  const values = {
    emailDrops: next.email.drops,
    emailPriceDrops: next.email.price_drops,
    emailBackInStock: next.email.back_in_stock,
    emailBrandNews: next.email.brand_news,
    emailMarketing: next.email.marketing,
    inappDrops: next.inApp.drops,
    inappPriceDrops: next.inApp.price_drops,
    inappBackInStock: next.inApp.back_in_stock,
    inappBrandNews: next.inApp.brand_news,
    inappOffers: next.inApp.offers,
    ...consent,
    updatedAt: now,
  }
  await d
    .insert(notificationPreferences)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: notificationPreferences.userId, set: values })
  const turnedOn = OPTIONAL_CATEGORIES.filter((c) => patch.email?.[c] === true)
  if (turnedOn.length) {
    const [u] = await d.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
    if (u) {
      const email = u.email.toLowerCase()
      await d.delete(emailSuppressions).where(and(eq(emailSuppressions.emailLower, email), eq(emailSuppressions.reason, "unsubscribe"), inArray(emailSuppressions.category, [...turnedOn, "all"])))
    }
  }
  return next
}

/** Records a suppression (unsubscribe, bounce, complaint). Idempotent. */
export async function suppress(email: string, category: OptionalCategory | "all", reason: "unsubscribe" | "bounce" | "complaint" | "manual", ex?: Executor) {
  const d = ex ?? (await db())
  await d.insert(emailSuppressions).values({ id: newId("sup"), emailLower: email.trim().toLowerCase(), category, reason }).onConflictDoNothing()
}

/**
 * Whether email of `category` may go to `to`. Checks suppressions on the address and, for optional
 * categories, the preferences of the account that owns the address (if any).
 */
export async function emailAllowed(ex: Executor, to: string, category: EmailCategory): Promise<{ ok: boolean; reason?: string }> {
  const email = to.trim().toLowerCase()
  const rows = await ex.select({ category: emailSuppressions.category, reason: emailSuppressions.reason }).from(emailSuppressions).where(eq(emailSuppressions.emailLower, email))
  if (rows.some((r) => r.reason === "bounce" || r.reason === "complaint")) return { ok: false, reason: "address bounced or complained" }
  if (TRANSACTIONAL.has(category)) return { ok: true }
  if (rows.some((r) => r.category === "all" || r.category === category)) return { ok: false, reason: "unsubscribed" }
  const [u] = await ex.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1)
  if (u) {
    const prefs = await getPreferences(u.id, ex)
    if (!prefs.email[category as OptionalCategory]) return { ok: false, reason: "turned off in preferences" }
  }
  return { ok: true }
}

/* ---------- Unsubscribe tokens ---------- */

/** HKDF subkey for unsubscribe links (its own purpose, like security/keys.ts). */
function unsubKey(): Buffer {
  const slots = (yard.slots ??= {})
  return (slots.emailUnsubKey ??= Buffer.from(hkdfSync("sha256", getEnv().sessionSecret, Buffer.alloc(0), "yard/email-unsubscribe/v1", 32))) as Buffer
}

/** A stateless, non-expiring token naming an address, a category ('all' = every optional email) and, for a campaign, its id. */
export function unsubscribeToken(email: string, category: OptionalCategory | "all", ref?: string | null) {
  return encodeUnsubscribeToken(unsubKey(), email, category, ref)
}

export function readUnsubscribeToken(token: string): { email: string; category: OptionalCategory | "all"; ref?: string } | null {
  return decodeUnsubscribeToken(unsubKey(), token, OPTIONAL_CATEGORIES)
}

/**
 * The unsubscribe itself (the /unsubscribe page and RFC 8058 one-click; call inside withTx): the
 * suppression on the address, and for marketing (or 'all') the account's marketing preference
 * switched off too, so Settings shows what happened. A campaign's link also marks that recipient
 * as unsubscribed in the campaign's stats.
 */
export async function applyUnsubscribe(ex: Executor, t: { email: string; category: OptionalCategory | "all"; ref?: string }) {
  await suppress(t.email, t.category, "unsubscribe", ex)
  const email = t.email.trim().toLowerCase()
  if (t.category === "marketing" || t.category === "all") {
    const [u] = await ex.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1)
    if (u) {
      await ex
        .insert(notificationPreferences)
        .values({ userId: u.id, emailMarketing: false, updatedAt: new Date() })
        .onConflictDoUpdate({ target: notificationPreferences.userId, set: { emailMarketing: false, updatedAt: new Date() } })
    }
  }
  if (t.ref) {
    await ex
      .update(newsletterRecipients)
      .set({ unsubscribedAt: new Date() })
      .where(and(eq(newsletterRecipients.campaignId, t.ref), sql`lower(${newsletterRecipients.email}) = ${email}`, sql`${newsletterRecipients.unsubscribedAt} is null`))
  }
}

/** The page link put in optional emails (the frontend renders /unsubscribe and POSTs the token). */
export function unsubscribePageUrl(email: string, category: OptionalCategory, ref?: string | null) {
  return `${getEnv().publicOrigin}/unsubscribe?token=${encodeURIComponent(unsubscribeToken(email, category, ref))}`
}

/** RFC 8058 one-click endpoint for the List-Unsubscribe header. */
export function unsubscribeApiUrl(email: string, category: OptionalCategory, ref?: string | null) {
  return `${getEnv().publicOrigin}/api/notifications/preferences/unsubscribe?token=${encodeURIComponent(unsubscribeToken(email, category, ref))}`
}
