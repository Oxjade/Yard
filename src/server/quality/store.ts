import "server-only"
import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm"
import { problemTitle, QUALITY_SENT_KINDS, type QualityKind } from "@/lib/quality"
import { screenNamed } from "@/lib/screens"
import { DAY_MS, dayStart, num, rowsOf, utcDay } from "../analytics/common"
import { db, withTx } from "../db"
import { qualityProblemDays, qualityProblemPeople, qualityProblems, qualityVisits } from "../db/schema"
import { pgErrorCode } from "../http/pg-errors"
import { newId } from "../ids"
import { log } from "../log"
import { publishCountsAfterCommit } from "../moderation/shared"
import { runningBuild } from "../monitoring/service"
import { notifyAdmins } from "../notify"
import { dailyHit, dailyUsed, hit } from "../security/rate-limit"
import { MAX_PEOPLE, putBack, qualityState, takeWaiting, type Batch, type VisitSum, type Waiting } from "./collect"
import { alertLevel, firstDayOf, isApp, isBack, withRelease, withVersion, type Versions } from "./core"

/**
 * Writes what ./collect.ts counted: one flush at a time, in short transactions of a few statements,
 * so it takes one database connection for a moment every 15 seconds however busy Yard is. What
 * couldn't be written goes back and is written next time; a restart loses at most those seconds.
 */
const VISIT_ROWS = 200
const PROBLEM_ROWS = 25
const PEOPLE_ROWS = 500

/** Different new problems a day. Only 150 of them may come from outside, so made-up ones never hide a fault of the server's own. */
export const NEW_A_DAY = 200
const NEW_FROM_OUTSIDE = 150
const NEW_PER_PERSON = 20
const NEW_PER_ADDRESS = 40
const NEW = "quality:new"

/** Alerts a UTC day; after them, one that says how many more there are. */
export const ALERTS_A_DAY = 5
const ALERTS = "quality:alerts"
const HREF = "/admin/experience"

const chunks = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

async function writeVisits(rows: VisitSum[]) {
  const sums = Object.fromEntries((["visits", "well", ...QUALITY_SENT_KINDS] as const).map((c) => [c, sql.raw(`quality_visits.${c} + excluded.${c}`)]))
  await (await db())
    .insert(qualityVisits)
    .values(rows.map(({ bad, ...r }) => ({ ...r, ...bad })))
    .onConflictDoUpdate({
      target: [qualityVisits.day, qualityVisits.screen, qualityVisits.device],
      // Step by step; a row from before a step was added counts as none there.
      set: { ...sums, leftEarly: sql`quality_visits.left_early + excluded.left_early`, waits: sql`(select array_agg(coalesce(a, 0) + coalesce(b, 0) order by i) from unnest(quality_visits.waits, excluded.waits) with ordinality as w(a, b, i))` },
    })
}

/** Whether a problem nobody has seen before may still be added today. */
function mayAdd(w: Waiting, used: number) {
  if (w.facts.kind === "server") return used < NEW_A_DAY
  if (used >= NEW_FROM_OUTSIDE) return false
  const { person, address } = w.by
  return (w.letIn ??= (!person || hit(`quality:new:p:${person}`, NEW_PER_PERSON, 86_400).ok) && (!address || hit(`quality:new:ip:${address}`, NEW_PER_ADDRESS, 86_400).ok))
}

/** The release that is running, or null when nothing says it. */
let release: string | null | undefined
const running = () => {
  if (release === undefined) {
    const { id, version } = runningBuild()
    release = id === "unknown" ? null : version
  }
  return release
}

/** What the row says already, and what these reports add. */
function versionsOf(w: Waiting, before: Versions = {}) {
  const sightings = [...w.seen.values()]
  const all = sightings.reduce<Versions>((v, s) => withVersion(v, s.device, s.version), before)
  const site = running()
  return site && (w.facts.kind === "server" || sightings.some((s) => !isApp(s.device))) ? withRelease(all, site) : all
}

async function writeProblems(batch: [string, Waiting][]) {
  await withTx(async (tx) => {
    const keys = batch.map(([key]) => key)
    // Locked, so an admin marking one fixed and a new report of it don't pass each other by.
    const known = new Map((await tx.select().from(qualityProblems).where(inArray(qualityProblems.groupKey, keys)).orderBy(qualityProblems.id).for("update")).map((r) => [r.groupKey, r]))
    let used = known.size < batch.length ? (await dailyUsed([NEW]))[0] : 0
    let added = 0
    const kept = batch.filter(([key, w]) => {
      if (known.has(key)) return true
      if (!mayAdd(w, used)) return false
      used++
      added++
      return true
    })
    if (added) await dailyHit(NEW, NEW_A_DAY, added)
    if (kept.length < batch.length && hit("quality:over", 1, 3600).ok) log.warn("[yard] quality: too many new problems today; some new ones aren't kept")
    if (!kept.length) return

    const rows = await tx
      .insert(qualityProblems)
      .values(
        kept.map(([key, w]) => {
          const row = known.get(key)
          const { where, ...facts } = w.facts
          const sightings = [...w.seen.values()]
          const back = row?.status === "fixed" && row.fixedAt !== null && isBack({ at: row.fixedAt, versions: row.fixedVersions }, sightings)
          return {
            id: newId("qp"),
            groupKey: key,
            ...facts,
            frames: where,
            firstAt: new Date(w.firstAt),
            lastAt: new Date(w.lastAt),
            times: [...w.days.values()].reduce((n, d) => n + d.times, 0),
            versions: versionsOf(w, row?.versions),
            status: back ? "open" : (row?.status ?? "open"),
            backAt: back ? new Date(w.lastAt) : (row?.backAt ?? null),
            alertAt: back ? null : (row?.alertAt ?? null),
          }
        }),
      )
      .onConflictDoUpdate({
        target: qualityProblems.groupKey,
        set: {
          times: sql`quality_problems.times + excluded.times`,
          firstAt: sql`least(quality_problems.first_at, excluded.first_at)`,
          lastAt: sql`greatest(quality_problems.last_at, excluded.last_at)`,
          frames: sql`excluded.frames`,
          versions: sql`excluded.versions`,
          status: sql`excluded.status`,
          backAt: sql`excluded.back_at`,
          alertAt: sql`excluded.alert_at`,
        },
      })
      .returning({ id: qualityProblems.id, key: qualityProblems.groupKey })
    const idOf = new Map(rows.map((r) => [r.key, r.id]))

    const days = kept.flatMap(([key, w]) => [...w.days.values()].map((d) => ({ problemId: idOf.get(key)!, ...d })))
    await tx
      .insert(qualityProblemDays)
      .values(days)
      .onConflictDoUpdate({ target: [qualityProblemDays.problemId, qualityProblemDays.day, qualityProblemDays.device], set: { times: sql`quality_problem_days.times + excluded.times` } })

    const people = kept.flatMap(([key, w]) => [...w.people].map(([person, p]) => ({ problemId: idOf.get(key)!, person, device: p.device, lastAt: new Date(p.at) })))
    for (const some of chunks(people, PEOPLE_ROWS))
      await tx
        .insert(qualityProblemPeople)
        .values(some)
        // Someone who hits it all day is one write an hour.
        .onConflictDoUpdate({ target: [qualityProblemPeople.problemId, qualityProblemPeople.person], set: { device: sql`excluded.device`, lastAt: sql`excluded.last_at` }, setWhere: sql`quality_problem_people.last_at < excluded.last_at - interval '1 hour'` })
    if (people.length)
      await tx.execute(sql`
        delete from quality_problem_people p using (
          select id, (select x.last_at from quality_problem_people x where x.problem_id = q.id order by x.last_at desc, x.person offset ${MAX_PEOPLE} limit 1) as cut
          from quality_problems q where ${inArray(sql`q.id`, [...new Set(people.map((p) => p.problemId))])}
        ) old
        where p.problem_id = old.id and p.last_at <= old.cut`)
  })
}

/* ---------- Alerts ---------- */

type Due = { id: string; kind: QualityKind; screen: string | null; code: string | null; api: string | null; back: boolean; people: number | string; devices: string[] | null }

/** Open problems nobody was told about yet that enough people hit in the last 24 hours, or that are back after being fixed. */
async function dueAlerts(now: Date): Promise<Due[]> {
  const since = new Date(now.getTime() - DAY_MS).toISOString()
  const levels = sql`case p.kind when 'crash' then ${alertLevel("crash")}::int when 'slow' then ${alertLevel("slow")}::int when 'photo' then ${alertLevel("photo")}::int else ${alertLevel("failed")}::int end`
  return rowsOf<Due>(
    await (await db()).execute(sql`
      select p.id, p.kind, p.screen, p.code, p.api, p.back_at is not null as back, w.people,
        (select array_agg(distinct d.device) from quality_problem_days d where d.problem_id = p.id) as devices
      from quality_problems p, lateral (select count(*) as people from quality_problem_people x where x.problem_id = p.id and x.last_at > ${since}::timestamptz) w
      where p.status = 'open' and p.alert_at is null and p.last_at > ${since}::timestamptz and (p.back_at is not null or w.people >= ${levels})
      order by (p.kind = 'crash') desc, w.people desc, p.id limit ${NEW_A_DAY}`),
  )
}

/** Marks a problem as told, once: false when another server, or an admin, got there first. */
const claim = async (id: string, now: Date) =>
  !!(await (await db()).update(qualityProblems).set({ alertAt: now }).where(and(eq(qualityProblems.id, id), isNull(qualityProblems.alertAt), eq(qualityProblems.status, "open"))).returning({ id: qualityProblems.id })).length

async function sendAlerts(now: Date) {
  let more = false
  for (const p of await dueAlerts(now)) {
    await withTx(async () => {
      if (!(await claim(p.id, now))) return
      publishCountsAfterCommit()
      if ((await dailyHit(ALERTS, ALERTS_A_DAY)).ok) {
        const title = problemTitle({ kind: p.kind, screen: p.screen ? screenNamed(p.screen) : null, code: p.code, api: p.api, devices: p.devices ?? [] })
        await notifyAdmins("audit.view", { key: `quality:${p.id}`, template: "quality.problem", vars: { title, people: num(p.people), back: p.back ? 1 : undefined }, href: HREF })
      } else more = true
    })
  }
  if (!more) return
  const [used] = await dailyUsed([ALERTS])
  await notifyAdmins("audit.view", { key: `quality:more:${utcDay(now.getTime())}`, template: "quality.more", vars: { n: used - ALERTS_A_DAY }, href: HREF })
}

/* ---------- One flush ---------- */

/** A value Postgres will refuse every time: trying it again would hold up everything behind it. */
const isRefused = (e: unknown) => /^2[23]/.test(pgErrorCode(e) ?? "")

async function writeAll<T>(rows: Map<string, T>, size: number, write: (some: [string, T][]) => Promise<void>) {
  for (const some of chunks([...rows].sort(([a], [b]) => (a < b ? -1 : 1)), size)) {
    try {
      await write(some)
    } catch (e) {
      if (!isRefused(e)) throw e
      log.error(`[yard] quality: ${some.length} sums were refused and dropped`, e)
    }
    for (const [key] of some) rows.delete(key)
  }
}

async function flushOnce(now: Date) {
  const s = qualityState()
  const batch: Batch = takeWaiting()
  if (batch.problems.size) s.alertsDue = true
  try {
    await writeAll(batch.visits, VISIT_ROWS, (some) => writeVisits(some.map(([, v]) => v)))
    await writeAll(batch.problems, PROBLEM_ROWS, writeProblems)
    if (s.alertsDue) await sendAlerts(now)
    s.alertsDue = false
  } catch (e) {
    putBack(batch)
    if (hit("quality:failed", 1, 60).ok) log.warn("[yard] quality: not written yet; trying again in a moment", e)
  }
}

/** Writes everything waiting: every 15 seconds (src/server/schedulers.ts) and at shutdown. One at a time; never throws. */
export function flushQuality(now = new Date()): Promise<void> {
  const s = qualityState()
  return (s.flushing = s.flushing.then(() => flushOnce(now)))
}

/* ---------- The badge and the purge ---------- */

const KEEP_VISITS_DAYS = 400
const KEEP_PROBLEMS_DAYS = 90
/** The longest period Control Center › Experience shows, so the badge never counts something nobody can find there. */
const SHOWN_DAYS = 30

/** Open problems enough people hit for admins to be told. */
export async function openProblemCount(now = new Date()) {
  const [row] = await (await db())
    .select({ n: sql<number>`count(*)::int` })
    .from(qualityProblems)
    .where(and(eq(qualityProblems.status, "open"), isNotNull(qualityProblems.alertAt), sql`${qualityProblems.lastAt} >= ${dayStart(firstDayOf(SHOWN_DAYS, now.getTime())).toISOString()}::timestamptz`))
  return num(row?.n)
}

/** Sums after 400 days, a problem 90 days after it was last seen, and who hit it and how often a day after 90 days. */
export async function purgeQuality(now = new Date()) {
  const d = await db()
  const cut = new Date(now.getTime() - KEEP_PROBLEMS_DAYS * DAY_MS)
  const visits = await d.delete(qualityVisits).where(lt(qualityVisits.day, utcDay(now.getTime() - KEEP_VISITS_DAYS * DAY_MS))).returning({ day: qualityVisits.day })
  const problems = await d.delete(qualityProblems).where(lt(qualityProblems.lastAt, cut)).returning({ id: qualityProblems.id })
  await d.delete(qualityProblemDays).where(lt(qualityProblemDays.day, utcDay(cut.getTime())))
  await d.delete(qualityProblemPeople).where(lt(qualityProblemPeople.lastAt, cut))
  return visits.length + problems.length
}
