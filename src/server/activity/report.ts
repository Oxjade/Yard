/**
 * "What shoppers like" (Control Center) and its CSV, counted from activity_events. No server-only
 * and no getEnv, so the tests run it on an in-memory PGlite with the migrations applied;
 * ./likes-report.ts adds the guards and the memo.
 *
 * Every number is a count of different people (an account, or a signed-out browser), never of taps,
 * and no list says who they are. Someone who switched Personal picks off isn't counted, whatever was
 * kept before that. Search words are shown only when at least SEARCH_MIN_PEOPLE people used the
 * same ones: fewer could be someone's name and address. The rest are one number, and a search that
 * looks like an email or a phone number is left out whoever made it.
 */
import { sql, type SQL } from "drizzle-orm"
import { SEARCH_MIN_PEOPLE, type LikedRow, type LikesFrom, type LikesReport, type SearchRow } from "../../lib/api/contracts/likes-report"
import { DAY_MS, imageSrc, notSampleBrand, num, rowsOf, type Db, type Guards } from "../analytics/common"
import { csvOf } from "../csv"

/** "Looked at a lot, rarely bought": at least this many people looked, and fewer than one in RARE_ONE_IN of them bought. */
export const RARE_MIN_LOOKED = 10
export const RARE_ONE_IN = 50
const SHOWN = 20
/** Rows per list in the CSV. */
export const CSV_ROWS = 200

type Counted = { id: string; looked: number | string; saved: number | string; bag: number | string; bought: number | string; no: number | string }
type Named = Counted & { list?: string; name: string | null; brand: string | null; slug: string | null; media: string | null; path: string | null }

const deviceSql = (from: LikesFrom): SQL => (from === "web" ? sql`device in ('phone', 'tablet', 'desktop')` : from === "apps" ? sql`device in ('iphone_app', 'android_app')` : sql`true`)

/** People per piece, brand or category (`column`), for each thing they did: one row a person first, then counted, which sorts the rows once and not once for each count. */
const counted = (column: "product_id" | "brand_id" | "category_slug", where: SQL) => sql`
  select id,
    count(*) filter (where looked) as looked,
    count(*) filter (where saved) as saved,
    count(*) filter (where bag) as bag,
    count(*) filter (where bought) as bought,
    count(*) filter (where no) as no
  from (
    select ${sql.raw(column)} as id, person_id,
      bool_or(kind = 'product_view') as looked,
      bool_or(kind = 'save') as saved,
      bool_or(kind = 'bag_add') as bag,
      bool_or(kind = 'purchase') as bought,
      bool_or(kind in ('not_for_me', 'disliked')) as no
    from activity_events
    where ${where} and ${sql.raw(column)} is not null and product_id is not null
      and kind in ('product_view', 'save', 'bag_add', 'purchase', 'not_for_me', 'disliked')
    group by 1, 2
  ) each_person
  group by 1`

/** The `limit` first by each of the four counts, so the list can be sorted by any of them. */
const leaders = (from: SQL, limit: number) => sql`
  select id, looked, saved, bag, bought, no from (
    select c.*,
      row_number() over (order by looked desc, bought desc, id) as by_looked,
      row_number() over (order by saved desc, looked desc, id) as by_saved,
      row_number() over (order by bag desc, looked desc, id) as by_bag,
      row_number() over (order by bought desc, looked desc, id) as by_bought
    from (${from}) c
  ) r
  where (looked > 0 and by_looked <= ${limit}) or (saved > 0 and by_saved <= ${limit}) or (bag > 0 and by_bag <= ${limit}) or (bought > 0 and by_bought <= ${limit})`

const COLUMNS = sql`id, looked, saved, bag, bought, no`
/** The three lists of pieces, from one count of them all. */
const pieceLists = (byPiece: SQL, limit: number) => sql`
  with counts as materialized (${byPiece}),
  l as (
    select 'pieces' as list, ${COLUMNS} from (${leaders(sql`select * from counts`, limit)}) a
    union all
    select 'rare', ${COLUMNS} from (
      select * from counts c where looked >= ${RARE_MIN_LOOKED} and bought * ${RARE_ONE_IN} < looked and exists (select 1 from catalog_products p where p.id = c.id and p.status = 'published') order by looked desc, id limit ${limit}
    ) b
    union all
    select 'no', ${COLUMNS} from (select * from counts where no > 0 order by no desc, looked desc, id limit ${limit}) c
  )
  select l.*, p.title as name, p.slug as slug, b.name as brand, i.media_id as media, i.path as path
  from l
  left join catalog_products p on p.id = l.id
  left join brands b on b.id = p.brand_id
  left join lateral (select media_id, path from catalog_product_images x where x.product_id = l.id order by x.position limit 1) i on true
  order by l.looked desc, l.bought desc, l.id`

const rowOf = (r: Named, gone: string, href: string | null): LikedRow => ({
  id: r.id,
  name: r.name ?? gone,
  brand: r.brand ?? null,
  href: r.name && r.slug ? `${href}${encodeURIComponent(r.slug)}` : null,
  image: imageSrc(r.media, r.path),
  looked: num(r.looked),
  saved: num(r.saved),
  bag: num(r.bag),
  bought: num(r.bought),
  notForMe: num(r.no),
})
const GONE_PIECE = "A piece no longer on Yard"
const pieceRow = (r: Named) => rowOf(r, GONE_PIECE, "/products/")

export async function likesReportDb(db: Db, q: { days: number; from: LikesFrom }, g: Guards = {}, limit = SHOWN, now = new Date()): Promise<LikesReport> {
  const since = new Date(now.getTime() - q.days * DAY_MS)
  const where = sql`at >= ${since.toISOString()}::timestamptz and at <= ${now.toISOString()}::timestamptz and ${deviceSql(q.from)} and (brand_id is null or ${notSampleBrand(sql`brand_id`, g)})
    and not exists (select 1 from users off where off.id = person_id and not off.personal_picks)`
  const all = async (query: SQL) => rowsOf<Named>(await db.execute(query))

  const lists = await all(pieceLists(counted("product_id", where), limit))
  const pieces = (list: string) => lists.filter((r) => r.list === list).map(pieceRow)
  const brands = await all(sql`
    select l.*, b.name as name, b.handle as slug, null as brand, null as media, null as path
    from (${leaders(counted("brand_id", where), limit)}) l left join brands b on b.id = l.id
    order by l.looked desc, l.bought desc, l.id`)
  const categories = await all(sql`
    select l.*, c.name as name, l.id as slug, null as brand, null as media, null as path
    from (${leaders(counted("category_slug", where), limit)}) l left join catalog_categories c on c.slug = l.id
    order by l.looked desc, l.bought desc, l.id`)

  const searched = sql`
    select query, count(distinct person_id) as people, (array_agg(results order by at desc) filter (where results is not null))[1] as results
    from activity_events
    where ${where} and kind = 'search' and query is not null and query not like '%@%' and query !~ '[0-9][0-9 ()+.-]{5,}[0-9]'
    group by query`
  const shown = sql`people >= ${SEARCH_MIN_PEOPLE}`
  const searches = async (only: SQL) =>
    rowsOf<{ query: string; people: number | string; results: number | string | null }>(await db.execute(sql`select * from (${searched}) s where ${shown} and ${only} order by people desc, query limit ${limit}`)).map(
      (r): SearchRow => ({ query: r.query, people: num(r.people), results: r.results === null ? null : num(r.results) }),
    )
  const [few] = rowsOf<{ n: number | string; empty: number | string }>(await db.execute(sql`select count(*) as n, count(*) filter (where results = 0) as empty from (${searched}) s where not (${shown})`))
  const [total] = rowsOf<{ n: number | string }>(await db.execute(sql`select count(*) as n from (select 1 from activity_events where ${where} and kind in ('product_view', 'save', 'bag_add', 'purchase', 'search') group by person_id) x`))

  return {
    days: q.days,
    from: q.from,
    since: since.toISOString(),
    until: now.toISOString(),
    people: num(total?.n),
    pieces: pieces("pieces"),
    brands: brands.map((r) => rowOf(r, "A brand no longer on Yard", "/brands/")),
    categories: categories.map((r) => rowOf(r, r.id, "/categories/")),
    rarelyBought: pieces("rare"),
    notForMe: pieces("no").sort((a, b) => b.notForMe - a.notForMe),
    searches: await searches(sql`true`),
    searchesEmpty: await searches(sql`results = 0`),
    fewSearches: num(few?.n),
    fewSearchesEmpty: num(few?.empty),
  }
}

const HEADER = ["days", "from", "list", "name", "brand", "looked", "saved", "in_bag", "bought", "not_for_me", "searched_by", "pieces_found"]

/** Every list of the report as one CSV, a `list` column telling them apart. */
export function likesCsv(r: LikesReport): string {
  const liked = (list: string, rows: LikedRow[]) => rows.map((x) => [r.days, r.from, list, x.name, x.brand, x.looked, x.saved, x.bag, x.bought, x.notForMe, null, null])
  const searched = (list: string, rows: SearchRow[], few: number) => [
    ...rows.map((x) => [r.days, r.from, list, x.query, null, null, null, null, null, null, x.people, x.results]),
    ...(few ? [[r.days, r.from, `${list} (made by one or two people)`, `${few} in all`, null, null, null, null, null, null, null, null]] : []),
  ]
  return csvOf(HEADER, [
    ...liked("pieces", r.pieces),
    ...liked("brands", r.brands),
    ...liked("categories", r.categories),
    ...liked("looked at a lot, rarely bought", r.rarelyBought),
    ...liked("not for me", r.notForMe),
    ...searched("searches", r.searches, r.fewSearches),
    ...searched("searches that found nothing", r.searchesEmpty, r.fewSearchesEmpty),
  ])
}
