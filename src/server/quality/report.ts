/**
 * Control Center › Experience and its CSV, from the sums ./store.ts writes. No server-only and no
 * getEnv, so the tests run it on an in-memory PGlite with the migrations applied; ./index.ts binds
 * it to the server's database. People are counted, never listed.
 */
import { sql } from "drizzle-orm"
import type { QualityFrom, QualityProblemRow, QualityReport, QualityScreenRow, QualityStatus } from "../../lib/api/contracts/quality"
import { FUNNEL_DEVICE_LABELS, type FunnelDevice } from "../../lib/funnel"
import { problemTitle, QUALITY_SENT_KINDS, scoreOf, screenReason, type BadVisits, type QualityKind } from "../../lib/quality"
import { isNamed, screenNamed } from "../../lib/screens"
import { DAY_MS, dayStart, num, rowsOf, type Db } from "../analytics/common"
import { csvOf } from "../csv"
import { firstDayOf, isApp, noWaits, typicalWait, type ProblemDevice, type Versions } from "./core"

const SHOWN = 100
/** Problems in the CSV. */
export const CSV_ROWS = 1000

const DEVICES: readonly ProblemDevice[] = ["phone", "tablet", "desktop", "iphone_app", "android_app", "other"]
const deviceName = (d: ProblemDevice) => (d === "other" ? "Another company's server" : FUNNEL_DEVICE_LABELS[d as FunnelDevice])
const fromSql = (from: QualityFrom) => (from === "web" ? sql`device in ('phone', 'tablet', 'desktop')` : from === "all" ? sql`true` : sql`device = ${from}`)

type ProblemRow = {
  id: string
  kind: QualityKind
  screen: string | null
  code: string | null
  api: string | null
  message: string | null
  frames: string | null
  first_at: string | Date
  last_at: string | Date
  versions: Versions
  status: QualityStatus
  fixed_at: string | Date | null
  fixed_by_name: string | null
  back_at: string | Date | null
  people: number | string
  times: number | string
  devices: ProblemDevice[]
  total: number | string
  open: number | string
}
type ReasonRow = { id: string; api: string; code: string | null; message: string | null; frames: string | null }
const iso = (d: string | Date) => new Date(d).toISOString()

function problemRow(r: ProblemRow, reasons: Map<string, ReasonRow>, now: Date): QualityProblemRow {
  const screen = r.screen ? screenNamed(r.screen) : null
  const devices = DEVICES.filter((d) => r.devices.includes(d))
  const reason = r.kind === "failed" && r.api ? reasons.get(r.api) : undefined
  const isNew = r.status === "open" && now.getTime() - new Date(r.first_at).getTime() < DAY_MS
  return {
    id: r.id,
    title: problemTitle({ kind: r.kind, screen, code: r.code, api: r.api, devices }),
    status: r.status,
    chip: r.back_at ? "back" : isNew ? "new" : null,
    kind: r.kind,
    screen,
    code: r.code,
    api: r.api,
    message: r.message,
    where: r.frames,
    reason: reason ? { id: reason.id, code: reason.code, message: reason.message, where: reason.frames } : null,
    people: num(r.people),
    times: num(r.times),
    firstAt: iso(r.first_at),
    lastAt: iso(r.last_at),
    devices: devices.map(deviceName),
    versions: [...devices.filter(isApp).flatMap((d) => (r.versions[d] ?? []).map((v) => `${deviceName(d)} ${v}`)), ...(r.kind === "server" || devices.some((d) => !isApp(d)) ? (r.versions.website ?? []).map((v) => `Website ${v}`) : [])],
    fixedAt: r.fixed_at ? iso(r.fixed_at) : null,
    fixedBy: r.fixed_by_name,
  }
}

type ScreenSums = Record<"visits" | "well" | "left_early" | (typeof QUALITY_SENT_KINDS)[number], number | string> & { screen: string }
const share = (n: number, of: number) => Math.round((n / of) * 100)

function screenRow(r: ScreenSums, waits: number[]): QualityScreenRow {
  const visits = num(r.visits)
  const bad = Object.fromEntries(QUALITY_SENT_KINDS.map((k) => [k, num(r[k])])) as BadVisits
  return { ...screenNamed(r.screen), visits, score: scoreOf(num(r.well), visits) ?? 0, slow: share(bad.slow, visits), leftEarly: share(num(r.left_early), visits), waitMs: typicalWait(waits), reason: screenReason(visits, bad) }
}

export async function qualityReportDb(db: Db, q: { days: number; from: QualityFrom }, limit = SHOWN, now = new Date()): Promise<QualityReport> {
  const firstDay = firstDayOf(q.days, now.getTime())
  const since = dayStart(firstDay)
  const from = fromSql(q.from)

  const problems = rowsOf<ProblemRow>(
    await db.execute(sql`
      with counted as (
        select problem_id, sum(times) as times, array_agg(distinct device) as devices
        from quality_problem_days where day >= ${firstDay} and ${from} group by problem_id
      ), who as (
        select problem_id, count(*) as people
        from quality_problem_people where last_at >= ${since.toISOString()}::timestamptz and ${from} group by problem_id
      )
      select p.id, p.kind, p.screen, p.code, p.api, p.message, p.frames, p.first_at, p.last_at, p.versions, p.status, p.fixed_at, p.back_at, u.name as fixed_by_name,
        coalesce(w.people, 0) as people, c.times, c.devices, count(*) over () as total, count(*) filter (where p.status = 'open') over () as open
      from counted c join quality_problems p on p.id = c.problem_id left join who w on w.problem_id = p.id left join users u on u.id = p.fixed_by
      order by (p.status = 'open') desc, coalesce(w.people, 0) desc, c.times desc, p.last_at desc, p.id limit ${limit}`),
  )
  const apis = [...new Set(problems.flatMap((p) => (p.kind === "failed" && p.api ? [p.api] : [])))]
  // What the server said for the same request, whoever and wherever it was: that is why it failed.
  const reasons = apis.length
    ? rowsOf<ReasonRow>(
        await db.execute(sql`
          select distinct on (api) id, api, code, message, frames from quality_problems
          where kind = 'server' and last_at >= ${since.toISOString()}::timestamptz and api in (${sql.join(
            apis.map((a) => sql`${a}`),
            sql`, `,
          )})
          order by api, last_at desc`),
      )
    : []

  // A page nobody named, or an address that doesn't exist, is no screen that works well or badly.
  const sums = rowsOf<ScreenSums>(
    await db.execute(sql`
      select screen, sum(visits) as visits, sum(well) as well, sum(left_early) as left_early, ${sql.raw(QUALITY_SENT_KINDS.map((k) => `sum(${k}) as ${k}`).join(", "))}
      from quality_visits where day >= ${firstDay} and ${from} group by screen`),
  ).filter((r) => isNamed(screenNamed(r.screen)))
  const waits = new Map<string, number[]>()
  for (const r of rowsOf<{ screen: string; i: number | string; n: number | string }>(
    await db.execute(sql`select screen, w.i, sum(w.n) as n from quality_visits, unnest(waits) with ordinality as w(n, i) where day >= ${firstDay} and ${from} group by screen, w.i`),
  )) {
    const all = waits.get(r.screen) ?? noWaits()
    all[num(r.i) - 1] = num(r.n)
    waits.set(r.screen, all)
  }
  const all = (key: "visits" | "well" | "slow") => sums.reduce((n, r) => n + num(r[key]), 0)
  const visits = all("visits")

  const byApi = new Map(reasons.map((r) => [r.api, r]))
  return {
    days: q.days,
    from: q.from,
    since: since.toISOString(),
    until: now.toISOString(),
    figures: { visits, score: scoreOf(all("well"), visits), open: num(problems[0]?.open), slow: all("slow"), slowShare: visits ? share(all("slow"), visits) : null },
    problems: problems.map((p) => problemRow(p, byApi, now)),
    moreProblems: Math.max(0, num(problems[0]?.total) - problems.length),
    screens: sums.map((r) => screenRow(r, waits.get(r.screen) ?? [])).sort((a, b) => a.score - b.score || b.visits - a.visits || a.name.localeCompare(b.name)),
  }
}

const COLUMNS = ["section", "name", "status", "people", "times", "first_seen", "last_seen", "devices", "versions", "kind", "screen", "code", "api", "message", "where", "server_reason", "visits", "went_well_of_100", "slow_of_100", "left_within_5s_of_100", "typical_wait_ms", "main_reason"] as const

/** One table for a spreadsheet or an AI: a `section` column says whether a row is a problem or a screen. */
export function qualityCsv(r: QualityReport): string {
  const said = (p: { code: string | null; message: string | null; where: string | null }) => [p.code, p.message, p.where].filter(Boolean).join(" · ") || null
  return csvOf(COLUMNS, [
    ...r.problems.map((p) => [
      "problems",
      p.title,
      p.chip === "back" ? "back again" : p.status,
      p.people,
      p.times,
      p.firstAt,
      p.lastAt,
      p.devices.join("; "),
      p.versions.join("; "),
      p.kind,
      p.screen?.name ?? null,
      p.code,
      p.api,
      p.message,
      p.where,
      p.reason && said(p.reason),
      ...Array<null>(6).fill(null),
    ]),
    ...r.screens.map((s) => ["screens", s.name, ...Array<null>(8).fill(null), s.key, ...Array<null>(5).fill(null), s.visits, s.score, s.slow, s.leftEarly, s.waitMs, s.reason]),
  ])
}
