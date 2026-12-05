import "server-only"
import { and, asc, desc, eq, gt, gte, inArray, lte, sql } from "drizzle-orm"
import { db } from "../db"
import { brands, chartEntries, chartSnapshots, shopperFollows, shopperWishlist, users } from "../db/schema"
import { catalogProducts, catalogVariants } from "../db/schema/catalog"
import { drops, notificationPreferences } from "../db/schema/engagement"
import { cartLines, carts } from "../db/schema/payments"
import { variantAvailableSql } from "../catalog/availability"
import { brandForSaleSql } from "../catalog/for-sale-sql"
import { brandListedSql, productPublicWhere } from "../catalog/sellable"
import { refusedSampleBrand } from "../catalog/sample-guard"
import { cityName } from "../charts/scope"
import type { SnapshotWrite } from "../charts/editions"
import { cartReminderCopy, chartsCopy, comeBackCopy, dropAnnouncedCopy, newFromFollowsCopy, savedLowStockCopy, weeklyPicksCopy } from "./copy"
import { alreadyHad, insertPromos, offersOnSql, type PromoInput, type PromoRow, type Recheck, type RecheckResult } from "./outbox"
import { picksFor } from "./picks"
import { localDate, localIsoWeek } from "./rules"

/**
 * The seven Offers & picks kinds: who gets each (queue*), and the re-check the tick runs right
 * before sending (recheck), which rebuilds the copy from fresh numbers or says the claim is no
 * longer true. Everything reads Yard's own tables (no paid service). Every selection is limited to
 * shoppers with offers on (offersOnSql), so its cost follows the opted-in audience, not traffic.
 */

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NO: RecheckResult = { ok: false }
const iso = (d: Date) => d.toISOString()
const asDate = (v: unknown) => (typeof v === "string" || v instanceof Date ? new Date(v) : null)
const brandPath = (handle: string) => `/brands/${encodeURIComponent(handle)}`
const productPath = (slug: string) => `/products/${encodeURIComponent(slug)}`
const dropPath = (slug: string) => `/drops/${encodeURIComponent(slug)}`
const chartsPath = (citySlug: string) => `/charts?chart=city&period=weekly&city=${encodeURIComponent(citySlug)}`

/** Every shopper with offers on, in pages (the weekly and daily kinds). */
async function* offersAudience(page = 500) {
  const d = await db()
  let after = ""
  for (;;) {
    const rows = await d
      .select({ id: users.id })
      .from(users)
      .where(and(gt(users.id, after), offersOnSql(users.id)))
      .orderBy(asc(users.id))
      .limit(page)
    if (!rows.length) return
    yield rows.map((r) => r.id)
    if (rows.length < page) return
    after = rows[rows.length - 1].id
  }
}

/* ---------- 1. New from brands you follow (daily, 18:00 Lagos) ---------- */

type BrandCount = { brandId: string; name: string; handle: string; count: number }

/** Public pieces published in (since, now] by followed brands, per shopper and brand. */
async function newByFollowed(since: Date, now: Date, only?: { userId: string; brandIds: string[] }) {
  const d = await db()
  return d
    .select({ userId: shopperFollows.userId, brandId: brands.id, name: brands.name, handle: brands.handle, count: sql<number>`count(*)::int` })
    .from(catalogProducts)
    .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
    .innerJoin(shopperFollows, eq(shopperFollows.brandId, catalogProducts.brandId))
    .innerJoin(notificationPreferences, eq(notificationPreferences.userId, shopperFollows.userId))
    .where(
      and(
        productPublicWhere(now),
        gt(catalogProducts.publishedAt, since),
        lte(catalogProducts.publishedAt, now),
        // "New products and collections" switched off means not this either.
        eq(notificationPreferences.inappBrandNews, true),
        only ? and(eq(shopperFollows.userId, only.userId), inArray(shopperFollows.brandId, only.brandIds.length ? only.brandIds : ["-"])) : offersOnSql(shopperFollows.userId),
      ),
    )
    .groupBy(shopperFollows.userId, brands.id, brands.name, brands.handle)
}

function newFromFollowsPush(list: BrandCount[]) {
  const sorted = [...list].filter((b) => !refusedSampleBrand(b.brandId)).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  if (!sorted.length) return null
  return { copy: newFromFollowsCopy(sorted), url: sorted.length === 1 ? brandPath(sorted[0].handle) : "/", brandIds: sorted.map((b) => b.brandId) }
}

export async function queueNewFromFollows(now = new Date()) {
  const since = new Date(now.getTime() - DAY)
  const byUser = new Map<string, BrandCount[]>()
  for (const r of await newByFollowed(since, now)) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), { ...r, count: Number(r.count) }])
  const list: PromoInput[] = []
  for (const [userId, counts] of byUser) {
    const p = newFromFollowsPush(counts)
    if (p) list.push({ userId, kind: "new_from_follows", dedupeKey: `new_from_follows:${localDate(now)}`, ...p.copy, url: p.url, subject: { since: iso(since), brandIds: p.brandIds } })
  }
  return insertPromos(list, now)
}

async function recheckNewFromFollows(row: PromoRow, now: Date): Promise<RecheckResult> {
  const since = asDate(row.subject.since)
  const brandIds = Array.isArray(row.subject.brandIds) ? (row.subject.brandIds as string[]) : []
  if (!since || !brandIds.length) return NO
  const p = newFromFollowsPush((await newByFollowed(since, now, { userId: row.userId, brandIds })).map((r) => ({ ...r, count: Number(r.count) })))
  return p ? { ok: true, copy: p.copy, url: p.url } : NO
}

/* ---------- 2. Drop announced (when a followed brand schedules a drop) ---------- */

async function dropInfo(dropId: string, now: Date) {
  const d = await db()
  const [row] = await d
    .select({ id: drops.id, slug: drops.slug, brandId: drops.brandId, startsAt: drops.startsAt, brand: brands.name })
    .from(drops)
    .innerJoin(brands, eq(brands.id, drops.brandId))
    .where(and(eq(drops.id, dropId), eq(drops.status, "scheduled"), gt(drops.startsAt, now), brandListedSql()))
    .limit(1)
  return row && !refusedSampleBrand(row.brandId) ? row : null
}

/** Followers who want drop news, have offers on and haven't set a reminder for this drop (`userId`: just that one). */
async function dropAudience(dropId: string, brandId: string, userId?: string) {
  const d = await db()
  const rows = await d
    .select({ userId: shopperFollows.userId })
    .from(shopperFollows)
    .innerJoin(notificationPreferences, eq(notificationPreferences.userId, shopperFollows.userId))
    .where(
      and(
        eq(shopperFollows.brandId, brandId),
        userId ? eq(shopperFollows.userId, userId) : offersOnSql(shopperFollows.userId),
        eq(notificationPreferences.inappDrops, true),
        sql`not exists (select 1 from shopper_reminders r where r.user_id = ${shopperFollows.userId} and r.drop_id = ${dropId})`,
      ),
    )
  return rows.map((r) => r.userId)
}

export async function queueDropAnnounced(dropId: string, now = new Date()) {
  const drop = await dropInfo(dropId, now)
  if (!drop) return 0
  const copy = dropAnnouncedCopy({ brand: drop.brand, startsAt: drop.startsAt, now })
  const list = (await dropAudience(drop.id, drop.brandId)).map((userId): PromoInput => ({ userId, kind: "drop_announced", dedupeKey: `drop_announced:${drop.id}`, ...copy, url: dropPath(drop.slug), subject: { dropId: drop.id } }))
  return insertPromos(list, now)
}

async function recheckDrop(row: PromoRow, now: Date): Promise<RecheckResult> {
  const drop = typeof row.subject.dropId === "string" ? await dropInfo(row.subject.dropId, now) : null
  if (!drop || !(await dropAudience(drop.id, drop.brandId, row.userId)).length) return NO
  return { ok: true, copy: dropAnnouncedCopy({ brand: drop.brand, startsAt: drop.startsAt, now }), url: dropPath(drop.slug) }
}

/* ---------- 3. Saved item running low (after a sale or a stock edit) ---------- */

export const LOW_STOCK_MAX = 3
const LOW_STOCK_EVERY = 7 * DAY

/** Public, for-sale products among `productIds` whose active sizes have 1–3 left in all (untracked counts as plenty). */
async function lowStock(productIds: string[], now: Date) {
  if (!productIds.length) return []
  const d = await db()
  const rows = await d
    .select({ productId: catalogProducts.id, slug: catalogProducts.slug, title: catalogProducts.title, brandId: brands.id, brand: brands.name, available: sql<number>`sum(${variantAvailableSql()})::int` })
    .from(catalogProducts)
    .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
    .innerJoin(catalogVariants, and(eq(catalogVariants.productId, catalogProducts.id), eq(catalogVariants.status, "active")))
    .where(and(inArray(catalogProducts.id, productIds), productPublicWhere(now), brandForSaleSql()))
    .groupBy(catalogProducts.id, catalogProducts.slug, catalogProducts.title, brands.id, brands.name)
  return rows.map((r) => ({ ...r, available: Number(r.available) })).filter((r) => r.available >= 1 && r.available <= LOW_STOCK_MAX && !refusedSampleBrand(r.brandId))
}

/** Called after commit when a sale or a Studio stock change touched these variants (hooks.ts). */
export async function queueSavedLowStock(variantIds: string[], now = new Date()) {
  if (!variantIds.length) return 0
  const d = await db()
  const products = await d.selectDistinct({ id: catalogVariants.productId }).from(catalogVariants).where(inArray(catalogVariants.id, variantIds))
  let queued = 0
  for (const p of await lowStock(products.map((r) => r.id), now)) {
    const holders = (await d.select({ userId: shopperWishlist.userId }).from(shopperWishlist).where(and(eq(shopperWishlist.productId, p.productId), offersOnSql(shopperWishlist.userId)))).map((r) => r.userId)
    // Once per product per shopper per 7 days (sent or waiting; a skipped one doesn't count).
    const had = await alreadyHad(holders, "saved_low_stock", `saved_low_stock:${p.productId}:`, new Date(now.getTime() - LOW_STOCK_EVERY))
    const copy = savedLowStockCopy({ product: p.title, brand: p.brand, available: p.available })
    queued += await insertPromos(
      holders.filter((u) => !had.has(u)).map((userId) => ({ userId, kind: "saved_low_stock", dedupeKey: `saved_low_stock:${p.productId}:${localDate(now)}`, ...copy, url: productPath(p.slug), subject: { productId: p.productId } })),
      now,
    )
  }
  return queued
}

async function recheckLowStock(row: PromoRow, now: Date): Promise<RecheckResult> {
  const productId = typeof row.subject.productId === "string" ? row.subject.productId : null
  if (!productId) return NO
  const d = await db()
  const [saved] = await d.select({ id: shopperWishlist.productId }).from(shopperWishlist).where(and(eq(shopperWishlist.userId, row.userId), eq(shopperWishlist.productId, productId))).limit(1)
  const [p] = saved ? await lowStock([productId], now) : []
  return p ? { ok: true, copy: savedLowStockCopy({ product: p.title, brand: p.brand, available: p.available }), url: productPath(p.slug) } : NO
}

/* ---------- 4. Cart reminder (hourly) ---------- */

/** The cart's lines a shopper could still buy: how many pieces and from which brands. */
async function cartSummary(cartId: string, now: Date) {
  const d = await db()
  const rows = await d
    .select({ qty: cartLines.qty, brandId: brands.id, brand: brands.name })
    .from(cartLines)
    .innerJoin(catalogVariants, eq(catalogVariants.id, cartLines.variantId))
    .innerJoin(catalogProducts, eq(catalogProducts.id, catalogVariants.productId))
    .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
    .where(and(eq(cartLines.cartId, cartId), eq(catalogVariants.status, "active"), productPublicWhere(now)))
  const names = new Map<string, string>()
  let pieces = 0
  for (const r of rows) {
    if (refusedSampleBrand(r.brandId)) continue
    pieces += r.qty
    names.set(r.brandId, r.brand)
  }
  return { pieces, brands: [...names.values()] }
}

/**
 * A cart's last change: the cart row or any line, whichever moved last. Cut to milliseconds, so the
 * value stored in the promo (a JS date) compares equal at send time.
 */
const cartChangedSql = sql<Date>`date_trunc('milliseconds', greatest(${carts.updatedAt}, max(${cartLines.updatedAt}), max(${cartLines.addedAt})))`

/** Signed-in carts with items, last changed in [from, to], and no order placed since (`cartId`: just that one). */
async function cartsToRemind(from: Date, to: Date, cartId?: string) {
  const d = await db()
  const rows = await d
    .select({ cartId: carts.id, userId: carts.customerId, changed: cartChangedSql })
    .from(carts)
    .innerJoin(cartLines, eq(cartLines.cartId, carts.id))
    .where(and(sql`${carts.customerId} is not null`, cartId ? eq(carts.id, cartId) : offersOnSql(sql`${carts.customerId}`)))
    .groupBy(carts.id, carts.customerId, carts.updatedAt)
    .having(and(gte(cartChangedSql, from), lte(cartChangedSql, to), sql`not exists (select 1 from order_refs o where o.customer_id = ${carts.customerId} and o.placed_at >= ${cartChangedSql})`))
  return rows.map((r) => ({ cartId: r.cartId, userId: r.userId!, changed: new Date(r.changed) }))
}

export async function queueCartReminders(now = new Date()) {
  const list: PromoInput[] = []
  for (const c of await cartsToRemind(new Date(now.getTime() - 48 * HOUR), new Date(now.getTime() - 24 * HOUR))) {
    const sum = await cartSummary(c.cartId, now)
    if (!sum.pieces) continue
    // Keyed by the cart's last change: once per cart as the shopper left it; a cart changed later is a new one.
    list.push({ userId: c.userId, kind: "cart_reminder", dedupeKey: `cart_reminder:${c.cartId}:${c.changed.getTime()}`, ...cartReminderCopy(sum), url: "/bag", subject: { cartId: c.cartId, changed: iso(c.changed) } })
  }
  return insertPromos(list, now)
}

async function recheckCart(row: PromoRow, now: Date): Promise<RecheckResult> {
  const cartId = typeof row.subject.cartId === "string" ? row.subject.cartId : null
  const changed = asDate(row.subject.changed)
  if (!cartId || !changed) return NO
  // Same window edges as queueing, plus: not changed since (the shopper came back) and no order since.
  const [c] = await cartsToRemind(changed, changed, cartId)
  if (!c || c.userId !== row.userId) return NO
  const sum = await cartSummary(cartId, now)
  return sum.pieces ? { ok: true, copy: cartReminderCopy(sum), url: "/bag" } : NO
}

/* ---------- 5. Weekly picks (Fridays, 18:00 Lagos) ---------- */

export const PICKS_MIN = 5

export async function queueWeeklyPicks(now = new Date()) {
  const since = new Date(now.getTime() - 7 * DAY)
  let queued = 0
  for await (const ids of offersAudience()) {
    const picks = await picksFor(ids, since, now)
    const list: PromoInput[] = []
    for (const [userId, p] of picks) {
      if (p.count < PICKS_MIN) continue
      list.push({ userId, kind: "weekly_picks", dedupeKey: `weekly_picks:${localIsoWeek(now)}`, ...weeklyPicksCopy({ count: p.count, city: p.city?.name ?? null }), url: "/", subject: { since: iso(since) } })
    }
    queued += await insertPromos(list, now)
  }
  return queued
}

async function recheckPicks(row: PromoRow, now: Date): Promise<RecheckResult> {
  const since = asDate(row.subject.since)
  if (!since) return NO
  const p = (await picksFor([row.userId], since, now)).get(row.userId)
  return p && p.count >= PICKS_MIN ? { ok: true, copy: weeklyPicksCopy({ count: p.count, city: p.city?.name ?? null }) } : NO
}

/* ---------- 6. Come back (daily, 12:00 Lagos) ---------- */

export const AWAY_DAYS = 14
export const COME_BACK_MIN = 5
const COME_BACK_EVERY = 30 * DAY

/**
 * A shopper's last sign of life: a signed-in request (sessions.last_seen_at), the app registering
 * its push token (push_devices.last_seen_at, every launch), a counted view, follow or save
 * (chart_events), else when the account was made.
 */
async function lastActive(userIds: string[]) {
  if (!userIds.length) return new Map<string, Date>()
  const d = await db()
  // Spelled out: drizzle leaves columns unqualified in a one-table select, and a bare "id" inside
  // these subqueries would name the subquery's own table.
  const uid = sql.raw('"users"."id"')
  const rows = await d
    .select({
      id: users.id,
      at: sql<Date>`greatest(
        "users"."created_at",
        (select max(s.last_seen_at) from sessions s where s.user_id = ${uid}),
        (select max(pd.last_seen_at) from push_devices pd where pd.user_id = ${uid}),
        (select max(e.created_at) from chart_events e where e.actor_id = ${uid})
      )`,
    })
    .from(users)
    .where(inArray(users.id, userIds))
  return new Map(rows.map((r) => [r.id, new Date(r.at)]))
}

async function newSince(since: Date, now: Date) {
  const d = await db()
  const [row] = await d
    .select({ n: sql<number>`count(*)::int` })
    .from(catalogProducts)
    .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
    .where(and(productPublicWhere(now), gt(catalogProducts.publishedAt, since), lte(catalogProducts.publishedAt, now)))
  return Number(row?.n ?? 0)
}

export async function queueComeBack(now = new Date()) {
  const away = new Date(now.getTime() - AWAY_DAYS * DAY)
  let queued = 0
  for await (const ids of offersAudience()) {
    const seen = await lastActive(ids)
    const quiet = ids.filter((id) => (seen.get(id) ?? now) <= away)
    const had = await alreadyHad(quiet, "come_back", "come_back:", new Date(now.getTime() - COME_BACK_EVERY))
    const list: PromoInput[] = []
    for (const userId of quiet) {
      if (had.has(userId)) continue
      const since = seen.get(userId)!
      const count = await newSince(since, now)
      if (count >= COME_BACK_MIN) list.push({ userId, kind: "come_back", dedupeKey: `come_back:${localDate(now)}`, ...comeBackCopy({ count }), url: "/", subject: { lastActive: iso(since) } })
    }
    queued += await insertPromos(list, now)
  }
  return queued
}

async function recheckComeBack(row: PromoRow, now: Date): Promise<RecheckResult> {
  const was = asDate(row.subject.lastActive)
  const at = (await lastActive([row.userId])).get(row.userId)
  // Back since it was queued: nothing to win back.
  if (!was || !at || at.getTime() > was.getTime()) return NO
  const count = await newSince(was, now)
  return count >= COME_BACK_MIN ? { ok: true, copy: comeBackCopy({ count }) } : NO
}

/* ---------- 7. Charts (after the weekly edition closes) ---------- */

/** The weekly City chart editions that close an ISO week (Sunday's, closed at 00:00 UTC Monday), from the last 2 days. */
function weeklyCityBoards(writes: SnapshotWrite[], now: Date) {
  const recent = new Date(now.getTime() - 2 * DAY).toISOString().slice(0, 10)
  return writes.filter((w) => w.key.chart === "city" && w.key.period === "weekly" && /^city:[^|]+$/.test(w.key.scope) && w.status === "final" && w.edition >= recent && new Date(`${w.edition}T00:00:00Z`).getUTCDay() === 0)
}

/**
 * Called by charts/index.ts closeEditions after the editions are written. Followers of brands
 * ranked #1–#3 on their city's weekly board hear about their best-ranked followed brand, once per
 * ISO week. Only the edition that closes the week (Sunday's) counts: weekly boards close every day,
 * and one push a week is the rule.
 */
export async function queueChartPromos(writes: SnapshotWrite[], now = new Date()) {
  const best = new Map<string, { rank: number; slug: string; edition: string; scope: string }>()
  for (const w of weeklyCityBoards(writes, now)) {
    for (const e of w.entries) {
      if (e.rank > 3 || e.subjectType !== "brand" || refusedSampleBrand(e.brandId)) continue
      const cur = best.get(e.brandId)
      if (!cur || e.rank < cur.rank) best.set(e.brandId, { rank: e.rank, slug: w.key.scope.slice("city:".length), edition: w.edition, scope: w.key.scope })
    }
  }
  if (!best.size) return 0
  const d = await db()
  const names = new Map((await d.select({ id: brands.id, name: brands.name }).from(brands).where(inArray(brands.id, [...best.keys()]))).map((b) => [b.id, b.name]))
  const fans = await d
    .select({ userId: shopperFollows.userId, brandId: shopperFollows.brandId })
    .from(shopperFollows)
    .where(and(inArray(shopperFollows.brandId, [...best.keys()]), offersOnSql(shopperFollows.userId)))
  const pick = new Map<string, string>()
  for (const f of fans) {
    const cur = pick.get(f.userId)
    const a = best.get(f.brandId)!
    const b = cur ? best.get(cur)! : null
    if (!b || a.rank < b.rank || (a.rank === b.rank && (names.get(f.brandId) ?? "").localeCompare(names.get(cur!) ?? "") < 0)) pick.set(f.userId, f.brandId)
  }
  const list: PromoInput[] = []
  for (const [userId, brandId] of pick) {
    const b = best.get(brandId)!
    const city = cityName(b.slug)
    if (!city) continue
    list.push({
      userId,
      kind: "charts",
      dedupeKey: `charts:${localIsoWeek(new Date(`${b.edition}T12:00:00Z`))}`,
      ...chartsCopy({ brand: names.get(brandId) ?? "", rank: b.rank, city }),
      url: chartsPath(b.slug),
      subject: { brandId, scope: b.scope, edition: b.edition },
    })
  }
  return insertPromos(list, now)
}

async function recheckCharts(row: PromoRow): Promise<RecheckResult> {
  const { brandId, scope, edition } = row.subject as { brandId?: string; scope?: string; edition?: string }
  if (typeof brandId !== "string" || typeof scope !== "string" || typeof edition !== "string") return NO
  const d = await db()
  const [follows] = await d.select({ id: shopperFollows.brandId }).from(shopperFollows).where(and(eq(shopperFollows.userId, row.userId), eq(shopperFollows.brandId, brandId))).limit(1)
  if (!follows) return NO
  // The newest final weekly edition of that board (the one in the push, or a later one).
  const [snap] = await d
    .select({ id: chartSnapshots.id })
    .from(chartSnapshots)
    .where(and(eq(chartSnapshots.chart, "city"), eq(chartSnapshots.period, "weekly"), eq(chartSnapshots.scope, scope), eq(chartSnapshots.status, "final"), gte(chartSnapshots.edition, edition)))
    .orderBy(desc(chartSnapshots.edition))
    .limit(1)
  if (!snap) return NO
  const [entry] = await d
    .select({ rank: chartEntries.rank, brand: brands.name })
    .from(chartEntries)
    .innerJoin(brands, eq(brands.id, chartEntries.brandId))
    .where(and(eq(chartEntries.snapshotId, snap.id), eq(chartEntries.subjectId, brandId), eq(chartEntries.subjectType, "brand"), lte(chartEntries.rank, 3)))
    .limit(1)
  const slug = scope.slice("city:".length)
  const city = cityName(slug)
  return entry && city ? { ok: true, copy: chartsCopy({ brand: entry.brand, rank: entry.rank, city }), url: chartsPath(slug) } : NO
}

/* ---------- Re-check before sending ---------- */

/** The tick's re-check, by kind. Campaigns carry the admin's own copy and aren't re-checked. */
export const recheck: Recheck = async (row, now) => {
  switch (row.kind) {
    case "new_from_follows":
      return recheckNewFromFollows(row, now)
    case "drop_announced":
      return recheckDrop(row, now)
    case "saved_low_stock":
      return recheckLowStock(row, now)
    case "cart_reminder":
      return recheckCart(row, now)
    case "weekly_picks":
      return recheckPicks(row, now)
    case "come_back":
      return recheckComeBack(row, now)
    case "charts":
      return recheckCharts(row)
    default:
      return { ok: true }
  }
}
