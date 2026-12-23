import "server-only"
import { and, desc, eq, gte, inArray, isNotNull, like, lt, notLike, or, sql } from "drizzle-orm"
import type { ActivityKind, ActivityServerKind } from "@/lib/activity"
import type { FunnelDevice } from "@/lib/funnel"
import { memo } from "../cache"
import { brandListedSql, productPublicWhere } from "../catalog/sellable"
import { db, withTx, type Tx } from "../db"
import { activityEvents, brands, hiddenPieces, personLikes, users } from "../db/schema"
import { catalogCategories, catalogProducts, catalogVariants } from "../db/schema/catalog"
import { log } from "../log"
import { yard } from "../state"
import { priceBand, searchNames, type CleanEvent } from "./core"
import { forgetFeeds } from "./feed"
import { likesFrom, LIKES_MAX_ROWS, type ActivityRow } from "./likes"

/**
 * What people do on Yard, kept to choose what they see first (docs/APP.md › Activity and picks).
 *
 *  - POST /api/activity stores views, pieces seen, searches, shares, "more like this" and "not for
 *    me" (recordBatch); saves, follows, bag adds, checkouts and purchases are recorded by the code
 *    that does them (hooks.ts → recordOwn).
 *  - Each person's likes are worked out from their newest rows in the background (likes.ts), a
 *    second or so after they do something, into one person_likes row; a page only reads that row.
 *  - Never stored: anything from an admin or a demo account, a brand member's own brand, or a
 *    person who switched Personal picks off. Bots are turned away by the route.
 *  - Rows go after 180 days, with the account, or when the person clears them.
 *
 * Everything stays in Yard's database, and none of it touches chart_events: charts count as before.
 */
export const IMPL: string = "ACTIVITY-2026-12-23"
export const KEEP_DAYS = 180
const DAY_MS = 86_400_000
/** A second look at a piece within this long is the same view, with more seconds. */
const VIEW_WINDOW_MS = 30 * 60_000
/** The same search again within this long is the same search. */
const SEARCH_WINDOW_MS = 10 * 60_000
/** The most pieces one person can hide; past it the oldest come back. */
const MAX_HIDDEN = 500
const ANON = "anon_"
export const isAnon = (personId: string) => personId.startsWith(ANON)

type Row = typeof activityEvents.$inferInsert

/* ---------- Who ---------- */

type Account = { keep: boolean; personalPicks: boolean; ownBrands: Set<string> }

/** Whether Yard keeps anything about this account, and the brands it is a member of. */
async function accountOf(userId: string): Promise<Account> {
  const d = await db()
  const uid = sql.raw('"users"."id"')
  const [u] = await d
    .select({
      demo: users.demo,
      personalPicks: users.personalPicks,
      admin: sql<boolean>`exists (select 1 from admin_members a where a.user_id = ${uid})`,
      ownBrands: sql<string[] | null>`(select json_agg(m.brand_id) from brand_members m where m.user_id = ${uid})`,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  if (!u) return { keep: false, personalPicks: false, ownBrands: new Set() }
  return { keep: !u.demo && !u.admin && u.personalPicks, personalPicks: u.personalPicks, ownBrands: new Set(u.ownBrands ?? []) }
}

/** The person behind a batch: their account, or the browser's anonymous id with the brand it is signed in to (Studio), if any. */
export type Who = { userId: string } | { anonId: string; brandId?: string | null }

async function resolveWho(who: Who): Promise<{ personId: string; ownBrands: Set<string> } | null> {
  if ("anonId" in who) return { personId: who.anonId, ownBrands: new Set(who.brandId ? [who.brandId] : []) }
  const a = await accountOf(who.userId)
  return a.keep ? { personId: who.userId, ownBrands: a.ownBrands } : null
}

/* ---------- What ---------- */

type Piece = { brandId: string; categorySlug: string; priceBand: number | null }

async function piecesById(ids: string[], publicOnly: boolean): Promise<Map<string, Piece>> {
  if (!ids.length) return new Map()
  const d = await db()
  const rows = await d
    .select({ id: catalogProducts.id, brandId: catalogProducts.brandId, categorySlug: catalogProducts.categorySlug, priceMinor: catalogProducts.priceMinor, currency: catalogProducts.currency })
    .from(catalogProducts)
    .innerJoin(brands, eq(brands.id, catalogProducts.brandId))
    .where(and(inArray(catalogProducts.id, ids), publicOnly ? productPublicWhere() : undefined))
  return new Map(rows.map((r) => [r.id, { brandId: r.brandId, categorySlug: r.categorySlug, priceBand: priceBand(r.priceMinor, r.currency) }]))
}

/** The names a search can hit: every category and listed brand (ten minutes old at most). */
const searchable = () =>
  memo("activity:names", 10 * 60_000, async () => {
    const d = await db()
    const [categories, listed] = await Promise.all([
      d.select({ slug: catalogCategories.slug, name: catalogCategories.name }).from(catalogCategories),
      d.select({ id: brands.id, name: brands.name, handle: brands.handle }).from(brands).where(brandListedSql()).limit(5000),
    ])
    return { categories, brands: listed }
  })

/* ---------- Storing ---------- */

/** Marks a person's likes as out of date; the background run picks it up. */
async function markDirty(personId: string) {
  const now = new Date()
  await (await db()).insert(personLikes).values({ personId, dirtyAt: now }).onConflictDoUpdate({ target: personLikes.personId, set: { dirtyAt: now } })
}

/**
 * Stores a batch from a page or an app and returns how many events it kept. Pieces and brands that
 * aren't public, and a member's own brand, are skipped one by one.
 */
export async function recordBatch(events: readonly CleanEvent[], who: Who, device: FunnelDevice, now = new Date()): Promise<number> {
  if (!events.length) return 0
  const person = await resolveWho(who)
  if (!person) return 0
  const { personId, ownBrands } = person
  const pieces = await piecesById([...new Set(events.flatMap((e) => (e.productId ? [e.productId] : [])))], true)
  const brandIds = [...new Set(events.flatMap((e) => (!e.productId && e.brandId ? [e.brandId] : [])))]
  const listed = brandIds.length ? new Set((await (await db()).select({ id: brands.id }).from(brands).where(and(inArray(brands.id, brandIds), brandListedSql()))).map((b) => b.id)) : new Set<string>()
  const names = events.some((e) => e.kind === "search") ? await searchable() : null

  const views = new Map<string, Row>()
  const seen = new Map<string, Row>()
  const searches = new Map<string, Row>()
  const rows: Row[] = []
  const hide = new Map<string, boolean>()
  for (const e of events) {
    const base = { personId, at: e.at, source: e.source, device }
    if (e.kind === "search") {
      const named = searchNames(e.query!, names!.categories, names!.brands)
      // The category the search was made in counts when the words don't name one, if Yard has it.
      const inside = e.categorySlug && names!.categories.some((c) => c.slug === e.categorySlug) ? e.categorySlug : null
      searches.set(e.query!, { ...base, kind: "search", query: e.query, results: e.results, categorySlug: named.categorySlug ?? inside, brandId: named.brandId && !ownBrands.has(named.brandId) ? named.brandId : null })
      continue
    }
    if (!e.productId) {
      if (listed.has(e.brandId!) && !ownBrands.has(e.brandId!)) rows.push({ ...base, kind: "share", brandId: e.brandId })
      continue
    }
    const piece = pieces.get(e.productId)
    if (!piece || ownBrands.has(piece.brandId)) continue
    const row = { ...base, productId: e.productId, ...piece }
    if (e.kind === "product_view") {
      const cur = views.get(e.productId)
      views.set(e.productId, { ...row, kind: "product_view", seconds: Math.max(cur?.seconds ?? 0, e.seconds ?? 0) })
    } else if (e.kind === "seen") seen.set(e.productId, { ...row, kind: "seen" })
    else if (e.kind === "undo_not_for_me") hide.set(e.productId, false)
    else {
      if (e.kind === "not_for_me") hide.set(e.productId, true)
      // Asking for more like a piece takes back an earlier "Not for me" on it.
      if (e.kind === "more_like_this") hide.set(e.productId, false)
      rows.push({ ...row, kind: e.kind })
    }
  }
  if (!views.size && !seen.size && !searches.size && !rows.length && !hide.size) return 0

  await withTx(async (tx) => {
    const mine = eq(activityEvents.personId, personId)
    if (views.size) {
      const recent = await tx
        .select({ seq: activityEvents.seq, productId: activityEvents.productId, seconds: activityEvents.seconds })
        .from(activityEvents)
        .where(and(mine, eq(activityEvents.kind, "product_view"), inArray(activityEvents.productId, [...views.keys()]), gte(activityEvents.at, new Date(now.getTime() - VIEW_WINDOW_MS))))
        .orderBy(activityEvents.at)
      for (const r of new Map(recent.map((x) => [x.productId!, x])).values()) {
        const v = views.get(r.productId!)!
        if ((v.seconds ?? 0) > (r.seconds ?? 0)) await tx.update(activityEvents).set({ seconds: v.seconds }).where(eq(activityEvents.seq, r.seq))
        views.delete(r.productId!)
      }
    }
    if (seen.size) {
      const today = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS)
      const again = await tx
        .update(activityEvents)
        .set({ count: sql`least(${activityEvents.count} + 1, 1000)` })
        .where(and(mine, eq(activityEvents.kind, "seen"), inArray(activityEvents.productId, [...seen.keys()]), gte(activityEvents.at, today)))
        .returning({ productId: activityEvents.productId })
      for (const r of again) seen.delete(r.productId!)
    }
    if (searches.size) {
      const recent = await tx
        .select({ query: activityEvents.query })
        .from(activityEvents)
        .where(and(mine, eq(activityEvents.kind, "search"), inArray(activityEvents.query, [...searches.keys()]), gte(activityEvents.at, new Date(now.getTime() - SEARCH_WINDOW_MS))))
      for (const r of recent) searches.delete(r.query!)
    }
    if (hide.size) {
      // One "not for me" per piece at a time, and none once it is undone.
      await tx.delete(activityEvents).where(and(mine, eq(activityEvents.kind, "not_for_me"), inArray(activityEvents.productId, [...hide.keys()])))
      const on = [...hide].filter(([, v]) => v).map(([id]) => id)
      const off = [...hide].filter(([, v]) => !v).map(([id]) => id)
      if (off.length) await tx.delete(hiddenPieces).where(and(eq(hiddenPieces.personId, personId), inArray(hiddenPieces.productId, off)))
      if (on.length) await hidePieces(tx, personId, on, now)
    }
    // A piece turned down and undone (or twice) in one batch keeps only its last word.
    const last = new Map(rows.map((r) => [`${r.kind}:${r.productId ?? r.brandId}`, r]))
    const keep = [...views.values(), ...seen.values(), ...searches.values(), ...last.values()].filter((r) => r.kind !== "not_for_me" || hide.get(r.productId!) === true)
    if (keep.length) await tx.insert(activityEvents).values(keep)
    await markDirty(personId)
  })
  likesSoon(personId)
  return events.length
}

async function hidePieces(tx: Tx, personId: string, productIds: string[], at: Date) {
  await tx.insert(hiddenPieces).values(productIds.map((productId) => ({ personId, productId, at }))).onConflictDoNothing()
  await tx.delete(hiddenPieces).where(
    and(
      eq(hiddenPieces.personId, personId),
      inArray(hiddenPieces.productId, tx.select({ id: hiddenPieces.productId }).from(hiddenPieces).where(eq(hiddenPieces.personId, personId)).orderBy(desc(hiddenPieces.at), hiddenPieces.productId).offset(MAX_HIDDEN)),
    ),
  )
}

/**
 * Records something Yard's own server just did for a person: one row per piece (or one for a
 * brand). `device` "checkout" is the device of their last checkout.
 */
export async function recordOwn(personId: string, kind: ActivityServerKind, what: { productIds?: string[]; variantIds?: string[]; brandId?: string }, device: FunnelDevice | "checkout" | null, now = new Date()) {
  const person = await resolveWho(isAnon(personId) ? { anonId: personId } : { userId: personId })
  if (!person) return 0
  const d = await db()
  let rows: Row[] = []
  if (what.brandId) rows = person.ownBrands.has(what.brandId) ? [] : [{ personId, kind, at: now, brandId: what.brandId }]
  else {
    let ids = what.productIds ?? []
    if (what.variantIds?.length) ids = (await d.selectDistinct({ id: catalogVariants.productId }).from(catalogVariants).where(inArray(catalogVariants.id, what.variantIds.slice(0, 50)))).map((r) => r.id)
    for (const [productId, piece] of await piecesById(ids, false)) if (!person.ownBrands.has(piece.brandId)) rows.push({ personId, kind, at: now, productId, ...piece })
  }
  if (!rows.length) return 0
  const on = device === "checkout" ? await checkoutDevice(personId) : device
  await d.insert(activityEvents).values(rows.map((r) => ({ ...r, device: on })))
  await markDirty(personId)
  likesSoon(personId)
  return rows.length
}

/**
 * What a shopper said about a delivered piece: "Love it" and "Not for me" each become one row, "It's
 * okay" none. A changed answer replaces the one before it, so a piece never counts twice.
 */
export async function recordAnswer(userId: string, productId: string, answer: "loved" | "disliked" | null, device: FunnelDevice | null, now = new Date()) {
  const d = await db()
  await d.delete(activityEvents).where(and(eq(activityEvents.personId, userId), eq(activityEvents.productId, productId), inArray(activityEvents.kind, ["loved", "disliked"])))
  if (answer && (await recordOwn(userId, answer, { productIds: [productId] }, device, now))) return 1
  if ((await d.update(personLikes).set({ dirtyAt: now }).where(eq(personLikes.personId, userId)).returning({ id: personLikes.personId })).length) likesSoon(userId)
  return 0
}

async function checkoutDevice(personId: string) {
  const [r] = await (await db()).select({ device: activityEvents.device }).from(activityEvents).where(and(eq(activityEvents.personId, personId), eq(activityEvents.kind, "checkout"))).orderBy(desc(activityEvents.at)).limit(1)
  return r?.device ?? null
}

/* ---------- Signed out, then signed in ---------- */

/**
 * Moves what a browser did signed out to the account that just signed in there. The rows change
 * hands, so they join once, and a later person on the same browser never gets them. Nothing about
 * the member's own brands goes along; with Personal picks off the signed-out rows are deleted.
 */
export async function joinActivity(anonId: string, userId: string) {
  if (!isAnon(anonId)) return { moved: 0 }
  const a = await accountOf(userId)
  if (!a.keep && a.personalPicks) return { moved: 0 }
  const moved = await withTx(async (tx) => {
    const theirs = eq(activityEvents.personId, anonId)
    if (!a.keep) {
      await forgetPerson(tx, anonId)
      return 0
    }
    if (a.ownBrands.size) await tx.delete(activityEvents).where(and(theirs, inArray(activityEvents.brandId, [...a.ownBrands])))
    const n = (await tx.update(activityEvents).set({ personId: userId }).where(theirs).returning({ seq: activityEvents.seq })).length
    const hidden = await tx.delete(hiddenPieces).where(eq(hiddenPieces.personId, anonId)).returning({ productId: hiddenPieces.productId })
    if (hidden.length) await hidePieces(tx, userId, hidden.map((h) => h.productId), new Date())
    await tx.delete(personLikes).where(eq(personLikes.personId, anonId))
    if (n || hidden.length) await markDirty(userId)
    return n
  })
  forgetFeeds(anonId)
  if (moved) likesSoon(userId)
  return { moved }
}

/* ---------- Personal picks: the switch, and clearing ---------- */

export async function personalPicks(userId: string): Promise<{ personalPicks: boolean }> {
  const [u] = await (await db()).select({ on: users.personalPicks }).from(users).where(eq(users.id, userId)).limit(1)
  return { personalPicks: u?.on ?? true }
}

/** Off: nothing new is kept and the plain order shows from the next page on; what was kept stays until cleared, so switching back on picks up where it was. */
export async function setPersonalPicks(userId: string, on: boolean) {
  await (await db()).update(users).set({ personalPicks: on }).where(eq(users.id, userId))
  forgetFeeds(userId)
  return { personalPicks: on }
}

async function forgetPerson(tx: Tx, personId: string) {
  const n = (await tx.delete(activityEvents).where(eq(activityEvents.personId, personId)).returning({ seq: activityEvents.seq })).length
  await tx.delete(hiddenPieces).where(eq(hiddenPieces.personId, personId))
  await tx.delete(personLikes).where(eq(personLikes.personId, personId))
  return n
}

/** "Clear my activity": everything kept about these people (an account and the browser it is on). Saved pieces and follows are lists of their own and stay. */
export async function clearActivity(personIds: string[]) {
  const n = await withTx(async (tx) => {
    let gone = 0
    for (const id of personIds) gone += await forgetPerson(tx, id)
    return gone
  })
  for (const id of personIds) forgetFeeds(id)
  return { cleared: n }
}

/** Account deletion (auth/erasure.ts). */
export async function eraseCustomerData(tx: Tx, userId: string) {
  const erased = await forgetPerson(tx, userId)
  forgetFeeds(userId)
  return { erased }
}

/** Hourly: rows older than 180 days, and what is left of people with none. */
export async function purgeActivity(now = new Date()) {
  const cut = new Date(now.getTime() - KEEP_DAYS * DAY_MS)
  const d = await db()
  const n = (await d.delete(activityEvents).where(lt(activityEvents.at, cut)).returning({ seq: activityEvents.seq })).length
  // Likes with nothing newer than that behind them, and pieces hidden by a browser that never signed in.
  await d.delete(personLikes).where(and(lt(personLikes.computedAt, cut), sql`${personLikes.dirtyAt} is null`))
  await d.delete(hiddenPieces).where(and(like(hiddenPieces.personId, `${ANON}%`), lt(hiddenPieces.at, cut)))
  return n
}

/* ---------- Likes, in the background ---------- */

type Slots = { timers: Map<string, NodeJS.Timeout>; running: Set<Promise<unknown>> }
const slots = () => ((yard.slots ??= {}).activity ??= { timers: new Map(), running: new Set() }) as Slots
const SOON_MS = 1200
const MAX_TIMERS = 500

/** Works a person's likes out shortly, once for everything they do meanwhile. Past MAX_TIMERS the minute job does it. */
function likesSoon(personId: string) {
  const s = slots()
  if (s.timers.has(personId) || s.timers.size >= MAX_TIMERS) return
  const timer = setTimeout(() => {
    s.timers.delete(personId)
    const p = refreshLikes(personId)
      .catch((e: unknown) => log.error("[yard] activity: likes failed", e))
      .finally(() => s.running.delete(p))
    s.running.add(p)
  }, SOON_MS)
  timer.unref()
  s.timers.set(personId, timer)
}

/** Works out one person's likes from their newest rows and stores them. */
export async function refreshLikes(personId: string, now = new Date()) {
  const d = await db()
  const rows = (await d
    .select({ kind: activityEvents.kind, at: activityEvents.at, productId: activityEvents.productId, brandId: activityEvents.brandId, categorySlug: activityEvents.categorySlug, priceBand: activityEvents.priceBand, query: activityEvents.query, seconds: activityEvents.seconds, count: activityEvents.count })
    .from(activityEvents)
    .where(and(eq(activityEvents.personId, personId), gte(activityEvents.at, new Date(now.getTime() - KEEP_DAYS * DAY_MS))))
    .orderBy(desc(activityEvents.at), desc(activityEvents.seq))
    .limit(LIKES_MAX_ROWS)) as (Omit<ActivityRow, "kind"> & { kind: string })[]
  const likes = likesFrom(rows.map((r) => ({ ...r, kind: r.kind as ActivityKind })), now)
  // Something newer may have come in while this ran: then it stays marked for the next run. A row that is gone was cleared meanwhile.
  await d
    .update(personLikes)
    .set({ likes, computedAt: now, dirtyAt: sql`case when ${personLikes.dirtyAt} > ${now.toISOString()}::timestamptz then ${personLikes.dirtyAt} end` })
    .where(eq(personLikes.personId, personId))
  return likes
}

/** Every minute: likes the quick run missed (a restart, a burst), oldest first, 200 a run. One small indexed read when there are none. */
export async function refreshDueLikes(now = new Date()) {
  const due = await (await db())
    .select({ personId: personLikes.personId })
    .from(personLikes)
    .where(and(isNotNull(personLikes.dirtyAt), lt(personLikes.dirtyAt, new Date(now.getTime() - 10_000))))
    .orderBy(personLikes.dirtyAt)
    .limit(200)
  for (const { personId } of due) await refreshLikes(personId)
  return { refreshed: due.length }
}

/** Runs every waiting likes job now and resolves when they are done (tests). */
export async function activityIdle() {
  const s = slots()
  for (const [id, timer] of [...s.timers]) {
    clearTimeout(timer)
    s.timers.delete(id)
    await refreshLikes(id)
  }
  while (s.running.size) await Promise.allSettled([...s.running])
}

export const jobs = { refreshDueLikes }

/* ---------- You might also like ---------- */

/** The fewest people who must like both pieces before one is shown next to the other. */
export const ALSO_LIKED_PEOPLE = 3
const ALSO_LIKED_KINDS = ["save", "bag_add", "purchase", "share", "more_like_this"] as const

/**
 * Pieces liked (saved, put in the bag, bought, shared, "more like this") by the people who liked
 * this one, the most people first: only pieces at least three accounts have in common, so nobody's
 * own choices show and one person can't put a piece there. Signed-out browsers don't count (a script
 * could make any number of them). Ten minutes old at most; at most the 500 newest people are read.
 */
export function alsoLiked(productId: string, limit = 24): Promise<string[]> {
  return memo(`activity:also:${productId}`, 10 * 60_000, async () => {
    const d = await db()
    const since = new Date(Date.now() - KEEP_DAYS * DAY_MS)
    const e = activityEvents
    // A saved piece that was taken off the list again, or one that was hidden or turned down after delivery, isn't liked.
    const stillLiked = and(
      inArray(e.kind, [...ALSO_LIKED_KINDS]),
      gte(e.at, since),
      notLike(e.personId, `${ANON}%`),
      or(sql`${e.kind} <> 'save'`, sql`not exists (select 1 from activity_events u where u.person_id = ${e.personId} and u.product_id = ${e.productId} and u.kind = 'unsave' and u.at > ${e.at})`),
      sql`not exists (select 1 from hidden_pieces h where h.person_id = ${e.personId} and h.product_id = ${e.productId})`,
      sql`not exists (select 1 from activity_events u where u.person_id = ${e.personId} and u.product_id = ${e.productId} and u.kind = 'disliked')`,
    )
    const people = await d.select({ id: e.personId }).from(e).where(and(eq(e.productId, productId), stillLiked)).groupBy(e.personId).orderBy(desc(sql`max(${e.at})`)).limit(500)
    if (people.length < ALSO_LIKED_PEOPLE) return []
    const n = sql`count(distinct ${e.personId})`
    const rows = await d
      .select({ id: e.productId })
      .from(e)
      .where(and(inArray(e.personId, people.map((p) => p.id)), isNotNull(e.productId), sql`${e.productId} <> ${productId}`, stillLiked))
      .groupBy(e.productId)
      .having(sql`${n} >= ${ALSO_LIKED_PEOPLE}`)
      .orderBy(desc(n), e.productId)
      .limit(limit)
    return rows.map((r) => r.id!)
  })
}
