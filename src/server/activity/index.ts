import "server-only"
import { and, desc, eq, gte, inArray, isNotNull, like, lt, lte, or, sql } from "drizzle-orm"
import type { ActivityKind, ActivityServerKind } from "@/lib/activity"
import type { FunnelDevice } from "@/lib/funnel"
import { memo } from "../cache"
import { brandListedSql, productPublicWhere } from "../catalog/sellable"
import { db, withTx, type Tx } from "../db"
import { activityEvents, brands, hiddenPieces, personLikes, users } from "../db/schema"
import { catalogCategories, catalogProducts, catalogVariants } from "../db/schema/catalog"
import { accountDeletions } from "../db/schema/identity"
import { log } from "../log"
import { dailyHit, dailyUsed } from "../security/rate-limit"
import { yard } from "../state"
import { priceBand, searchIndex, searchNames, type CleanEvent } from "./core"
import { forgetFeeds } from "./feed"
import { likesFrom, LIKES_MAX_ROWS, type ActivityRow } from "./likes"
import { turns } from "./turns"

/**
 * What people do on Yard, kept to choose what they see first (docs/APP.md › Activity and picks).
 *
 *  - POST /api/activity stores views, pieces seen, searches, shares, "more like this" and "not for
 *    me" (recordBatch); saves, follows, bag adds, checkouts and purchases are recorded by the code
 *    that does them (hooks.ts → recordOwn).
 *  - Each person's likes are worked out from their newest rows in the background (likes.ts), a
 *    second or so after they do something, into one person_likes row; a page only reads that row.
 *  - Never stored: anything from an admin or a demo account, a brand member's own brand, a person
 *    who switched Personal picks off, or an account that is suspended or being deleted. Bots are
 *    turned away by the route.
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

/** Whether Yard keeps anything about this account, and the brands it is a member of. A deleted account keeps its row, so a payment confirmed late must not start it again. */
async function accountOf(userId: string): Promise<Account> {
  const d = await db()
  const uid = sql.raw('"users"."id"')
  const [u] = await d
    .select({
      demo: users.demo,
      personalPicks: users.personalPicks,
      status: users.status,
      leaving: sql<boolean>`exists (select 1 from account_deletions x where x.user_id = ${uid})`,
      admin: sql<boolean>`exists (select 1 from admin_members a where a.user_id = ${uid})`,
      ownBrands: sql<string[] | null>`(select json_agg(m.brand_id) from brand_members m where m.user_id = ${uid})`,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  if (!u) return { keep: false, personalPicks: false, ownBrands: new Set() }
  return { keep: !u.demo && !u.admin && u.status !== "suspended" && !u.leaving && u.personalPicks, personalPicks: u.personalPicks, ownBrands: new Set(u.ownBrands ?? []) }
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

/** The names a search can hit: every category and listed brand, ready to compare (ten minutes old at most). */
const searchable = () =>
  memo("activity:names", 10 * 60_000, async () => {
    const d = await db()
    const [categories, listed] = await Promise.all([
      d.select({ slug: catalogCategories.slug, name: catalogCategories.name }).from(catalogCategories),
      d.select({ id: brands.id, name: brands.name, handle: brands.handle }).from(brands).where(brandListedSql()).limit(5000),
    ])
    return { slugs: new Set(categories.map((c) => c.slug)), index: searchIndex(categories, listed) }
  })

/* ---------- Storing ---------- */

/** Marks a person's likes as out of date; the background run picks it up. */
async function markDirty(personId: string) {
  const now = new Date()
  await (await db()).insert(personLikes).values({ personId, dirtyAt: now }).onConflictDoUpdate({ target: personLikes.personId, set: { dirtyAt: now } })
}

const dayStart = (at: Date) => new Date(Math.floor(at.getTime() / DAY_MS) * DAY_MS)
/** SQL: the row is within `ms` of any of these moments (the caller picks the row nearest its own). */
const near = (moments: Date[], ms: number) => {
  const times = moments.map((m) => m.getTime())
  return and(gte(activityEvents.at, new Date(Math.min(...times) - ms)), lte(activityEvents.at, new Date(Math.max(...times) + ms)))
}
const within = (a: Date, b: Date | undefined, ms: number) => !!b && Math.abs(a.getTime() - b.getTime()) <= ms

/** Rows everyone signed out may add in a day, together (some 130 MB): their ids cost nothing to make. Counted under SIGNED_OUT. */
export const SIGNED_OUT_DAY = 400_000
export const SIGNED_OUT = "activity:signed-out"

/**
 * Stores a batch from a page or an app and returns how many rows it added, opinions ("More like
 * this", "Not for me") aside. Pieces and brands that aren't public, and a member's own brand, are
 * skipped one by one. What was already stored is merged by when it happened, not by when it
 * arrived, so sending the same thing late, or twice, never adds a row.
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
      const named = searchNames(e.query!, names!.index)
      // The category the search was made in counts when the words don't name one, if Yard has it.
      const inside = e.categorySlug && names!.slugs.has(e.categorySlug) ? e.categorySlug : null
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
    } else if (e.kind === "seen") {
      const day = dayStart(e.at)
      seen.set(`${e.productId}|${day.getTime()}`, { ...row, kind: "seen", at: day })
    } else if (e.kind === "undo_not_for_me") hide.set(e.productId, false)
    else {
      if (e.kind === "not_for_me") hide.set(e.productId, true)
      // Asking for more like a piece takes back an earlier "Not for me" on it.
      if (e.kind === "more_like_this") hide.set(e.productId, false)
      rows.push({ ...row, kind: e.kind })
    }
  }
  if (!views.size && !seen.size && !searches.size && !rows.length && !hide.size) return 0

  const added = await withTx(async (tx) => {
    let n = 0
    const mine = eq(activityEvents.personId, personId)
    if (views.size) {
      const recent = await tx
        .select({ seq: activityEvents.seq, at: activityEvents.at, productId: activityEvents.productId, seconds: activityEvents.seconds })
        .from(activityEvents)
        .where(and(mine, eq(activityEvents.kind, "product_view"), inArray(activityEvents.productId, [...views.keys()]), near([...views.values()].map((v) => v.at!), VIEW_WINDOW_MS)))
        .orderBy(desc(activityEvents.at))
      for (const [productId, v] of [...views]) {
        const same = recent.find((r) => r.productId === productId && within(v.at!, r.at, VIEW_WINDOW_MS))
        if (!same) continue
        if ((v.seconds ?? 0) > (same.seconds ?? 0)) await tx.update(activityEvents).set({ seconds: v.seconds }).where(eq(activityEvents.seq, same.seq))
        views.delete(productId)
      }
    }
    if (seen.size) {
      // One row per person, piece and UTC day (activity_events_seen_ux); in one order, so two batches never wait on each other.
      const stored = await tx
        .insert(activityEvents)
        .values([...seen].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, r]) => r))
        .onConflictDoUpdate({
          target: [activityEvents.personId, activityEvents.productId, activityEvents.at],
          targetWhere: sql`kind = 'seen'`,
          set: { count: sql`least(${activityEvents.count} + 1, 1000)` },
        })
        // Postgres's own mark of a new row; an updated one has it set.
        .returning({ added: sql<boolean>`xmax = 0` })
      n += stored.filter((r) => r.added).length
    }
    if (searches.size) {
      const recent = await tx
        .select({ query: activityEvents.query, at: activityEvents.at })
        .from(activityEvents)
        .where(and(mine, eq(activityEvents.kind, "search"), inArray(activityEvents.query, [...searches.keys()]), near([...searches.values()].map((r) => r.at!), SEARCH_WINDOW_MS)))
      for (const [query, s] of [...searches]) if (recent.some((r) => r.query === query && within(s.at!, r.at, SEARCH_WINDOW_MS))) searches.delete(query)
    }
    if (hide.size) {
      // One opinion per piece at a time, the newest, and none once "Not for me" is undone.
      await tx.delete(activityEvents).where(and(mine, inArray(activityEvents.kind, ["not_for_me", "more_like_this"]), inArray(activityEvents.productId, [...hide.keys()])))
      const on = [...hide].filter(([, v]) => v).map(([id]) => id)
      const off = [...hide].filter(([, v]) => !v).map(([id]) => id)
      if (off.length) await tx.delete(hiddenPieces).where(and(eq(hiddenPieces.personId, personId), inArray(hiddenPieces.productId, off)))
      if (on.length) await hidePieces(tx, personId, on, now)
    }
    // A piece turned down and undone (or twice) in one batch keeps only its last word.
    const last = new Map(rows.map((r) => [`${r.kind}:${r.productId ?? r.brandId}`, r]))
    const keep = [...views.values(), ...searches.values(), ...last.values()].filter((r) => (r.kind !== "not_for_me" && r.kind !== "more_like_this") || hide.get(r.productId!) === (r.kind === "not_for_me"))
    if (keep.length) await tx.insert(activityEvents).values(keep)
    await markDirty(personId)
    return n + keep.filter((r) => r.kind !== "not_for_me" && r.kind !== "more_like_this").length
  })
  likesSoon(personId)
  return added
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

/** What a person can do over and over, or do and take back all day: one row per piece or brand and UTC day, with the time of the last. */
const ONCE_A_DAY: readonly ActivityServerKind[] = ["save", "unsave", "follow", "unfollow", "bag_add", "checkout"]

/**
 * Records something Yard's own server just did for a person (their id, or who the request is from
 * when that takes more to say): one row per piece, or one for a brand. `device` "checkout" is the
 * device of their last checkout. What signed-out browsers do shares the day's room with their batches.
 */
export async function recordOwn(who: string | Who, kind: ActivityServerKind, what: { productIds?: string[]; variantIds?: string[]; brandId?: string }, device: FunnelDevice | "checkout" | null, now = new Date()) {
  const person = await resolveWho(typeof who !== "string" ? who : isAnon(who) ? { anonId: who } : { userId: who })
  if (!person) return 0
  const { personId } = person
  const d = await db()
  let rows: Row[] = []
  if (what.brandId) rows = person.ownBrands.has(what.brandId) ? [] : [{ personId, kind, at: now, brandId: what.brandId }]
  else {
    let ids = what.productIds ?? []
    if (what.variantIds?.length) ids = (await d.selectDistinct({ id: catalogVariants.productId }).from(catalogVariants).where(inArray(catalogVariants.id, what.variantIds.slice(0, 50)))).map((r) => r.id)
    for (const [productId, piece] of await piecesById(ids, false)) if (!person.ownBrands.has(piece.brandId)) rows.push({ personId, kind, at: now, productId, ...piece })
  }
  if (!rows.length) return 0
  const signedOut = isAnon(personId)
  if (signedOut && (await dailyUsed([SIGNED_OUT]))[0] >= SIGNED_OUT_DAY) return 0
  const on = device === "checkout" ? await checkoutDevice(personId) : device
  let fresh = rows
  if (ONCE_A_DAY.includes(kind)) {
    const again = await d
      .update(activityEvents)
      .set({ at: now, device: on })
      .where(
        and(
          eq(activityEvents.personId, personId),
          eq(activityEvents.kind, kind),
          gte(activityEvents.at, dayStart(now)),
          what.brandId ? eq(activityEvents.brandId, what.brandId) : inArray(activityEvents.productId, rows.map((r) => r.productId!)),
        ),
      )
      .returning({ productId: activityEvents.productId })
    fresh = rows.filter((r) => !again.some((a) => a.productId === (r.productId ?? null)))
  }
  if (fresh.length) await d.insert(activityEvents).values(fresh.map((r) => ({ ...r, device: on })))
  if (signedOut && fresh.length) await dailyHit(SIGNED_OUT, SIGNED_OUT_DAY, fresh.length)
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
    // A piece seen on the same day on both stays one row, with both counts. In one step, so another
    // device of theirs storing the same piece just then is added up too, and can't stop the join.
    const seen = await tx.execute(sql`
      with gone as (
        delete from activity_events where person_id = ${anonId} and kind = 'seen'
        returning at, product_id, brand_id, category_slug, price_band, count, source, device
      )
      insert into activity_events (person_id, kind, at, product_id, brand_id, category_slug, price_band, count, source, device)
      select ${userId}, 'seen', at, product_id, brand_id, category_slug, price_band, count, source, device from gone order by product_id, at
      on conflict (person_id, product_id, at) where kind = 'seen' do update set count = least(activity_events.count + excluded.count, 1000)
      returning seq`)
    const n = seen.rows.length + (await tx.update(activityEvents).set({ personId: userId }).where(theirs).returning({ seq: activityEvents.seq })).length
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

/**
 * Hourly: rows older than 180 days, and what is left of people with none. Also anything of an
 * account whose deletion is done: a release from before these tables, back in service for a while,
 * finishes a deletion without them, and a finished one never runs again.
 */
export async function purgeActivity(now = new Date()) {
  const cut = new Date(now.getTime() - KEEP_DAYS * DAY_MS)
  const d = await db()
  let n = (await d.delete(activityEvents).where(lt(activityEvents.at, cut)).returning({ seq: activityEvents.seq })).length
  // From the deletions, one index probe each, not from every row kept.
  const holds = (table: typeof activityEvents | typeof personLikes | typeof hiddenPieces) => sql`exists (select 1 from ${table} where ${table.personId} = ${accountDeletions.userId})`
  const left = await d.selectDistinct({ id: accountDeletions.userId }).from(accountDeletions).where(and(eq(accountDeletions.status, "completed"), or(holds(activityEvents), holds(personLikes), holds(hiddenPieces))))
  for (const { id } of left) n += await withTx((tx) => forgetPerson(tx, id))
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
/** One person at a time: when hundreds act in the same second (a drop, a push), their likes mustn't hold every database connection. */
const inTurn = turns("activity:likes", { atOnce: 1, waiting: MAX_TIMERS })

/** Works a person's likes out shortly, once for everything they do meanwhile. Past MAX_TIMERS the minute job does it. */
function likesSoon(personId: string) {
  const s = slots()
  if (s.timers.has(personId) || s.timers.size >= MAX_TIMERS) return
  const timer = setTimeout(() => {
    s.timers.delete(personId)
    const p = inTurn(() => refreshLikes(personId))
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
export const ALSO_LIKED_PEOPLE = 5
/** Fewer will do when at least ALSO_LIKED_BUYERS of them bought it: made-up accounts are free, a purchase isn't. */
export const ALSO_LIKED_PEOPLE_BOUGHT = 3
export const ALSO_LIKED_BUYERS = 2
/** An account younger than this says nothing about other people's pages yet. */
const ALSO_LIKED_MIN_AGE_DAYS = 7
/** How many of the piece's newest likers are read. */
const ALSO_LIKED_READ = 500
const ALSO_LIKED_SHOWN = 24

/**
 * Pieces liked by the people who liked this one, the most people first. Liked means what only the
 * server records: saved (and still on the list), put in the bag or bought, and not turned down
 * since; a share or "More like this" is one tap anyone can send. Only accounts in good standing, a
 * week old or more and with Personal picks on, count. A piece needs five of them, or three when two
 * of those bought it, so nobody's own choices show and a seller's spare accounts can't put a piece
 * on a rival's page.
 */
export async function findAlsoLiked(productId: string, now = new Date()): Promise<string[]> {
  const since = new Date(now.getTime() - KEEP_DAYS * DAY_MS).toISOString()
  const madeBy = new Date(now.getTime() - ALSO_LIKED_MIN_AGE_DAYS * DAY_MS).toISOString()
  // `kinds` are what the person did to the piece, taken together.
  const liked = sql`bool_or(e.kind in ('bag_add', 'purchase')) or coalesce(max(e.at) filter (where e.kind = 'save') > coalesce(max(e.at) filter (where e.kind = 'unsave'), '-infinity'), false)`
  const kinds = sql`e.kind in ('save', 'unsave', 'bag_add', 'purchase', 'disliked') and e.at >= ${since}::timestamptz`
  const { rows } = (await (await db()).execute(sql`
    with near as (
      select l.person_id, max(l.at) as at
      from activity_events l join users u on u.id = l.person_id
      where l.product_id = ${productId} and l.kind in ('save', 'bag_add', 'purchase') and l.at >= ${since}::timestamptz
        and u.status = 'active' and u.personal_picks and not u.demo and u.created_at <= ${madeBy}::timestamptz
      group by l.person_id order by at desc limit ${ALSO_LIKED_READ}
    ), both_ways as (
      select e.person_id, e.product_id, bool_or(e.kind = 'purchase') as bought
      from near join activity_events e on e.person_id = near.person_id
      where ${kinds} and e.product_id is not null
      group by e.person_id, e.product_id
      having not bool_or(e.kind = 'disliked') and (${liked})
    )
    select o.product_id as id, count(*) as people
    from both_ways me join both_ways o on o.person_id = me.person_id and o.product_id <> me.product_id
    where me.product_id = ${productId}
      and not exists (select 1 from hidden_pieces h where h.person_id = o.person_id and h.product_id in (o.product_id, me.product_id))
    group by o.product_id
    having count(*) >= ${ALSO_LIKED_PEOPLE} or (count(*) >= ${ALSO_LIKED_PEOPLE_BOUGHT} and count(*) filter (where o.bought) >= ${ALSO_LIKED_BUYERS})
    order by people desc, o.product_id limit ${ALSO_LIKED_SHOWN}`)) as unknown as { rows: { id: string }[] }
  return rows.map((r) => r.id)
}

/** How old an answer may be before it is worked out again, how many pieces' answers are held, and how many may wait. */
const ALSO_FRESH_MS = 10 * 60_000
const MAX_ALSO = 5000
const MAX_ALSO_WAITING = 200
type Also = { known: Map<string, { at: number; ids: string[] }>; waiting: Set<string>; running: Promise<void> | null }
const also = () => ((yard.slots ??= {}).alsoLiked ??= { known: new Map(), waiting: new Set(), running: null }) as Also

/**
 * What findAlsoLiked last said about a piece, at once: a product page never waits for it. Nothing
 * known yet is an empty list (the page shows its category's newest); an answer that is missing or
 * over ten minutes old is worked out in the background, one piece at a time, for the next visit.
 */
export function alsoLiked(productId: string): string[] {
  const a = also()
  const cur = a.known.get(productId)
  if ((!cur || Date.now() - cur.at >= ALSO_FRESH_MS) && a.waiting.size < MAX_ALSO_WAITING) {
    a.waiting.add(productId)
    a.running ??= workOutAlsoLiked(a).finally(() => (a.running = null))
  }
  return cur?.ids ?? []
}

async function workOutAlsoLiked(a: Also) {
  // After the page that asked.
  await new Promise((r) => setImmediate(r))
  for (const id of a.waiting) {
    let ids: string[] = a.known.get(id)?.ids ?? []
    try {
      ids = await findAlsoLiked(id)
    } catch (e) {
      log.error("[yard] activity: also liked failed", e)
    }
    // Re-inserted: the Map's order is oldest answer first.
    a.known.delete(id)
    a.known.set(id, { at: Date.now(), ids })
    while (a.known.size > MAX_ALSO) a.known.delete(a.known.keys().next().value as string)
    a.waiting.delete(id)
  }
}

/** Resolves when every answer asked for so far is in (tests). */
export async function alsoLikedIdle() {
  while (also().running) await also().running
}
