/**
 * The monthly funnel report behind Control Center › Checkout and seller steps and its CSV. From the
 * database only, with no server-only and no getEnv, so the tests run it on an in-memory PGlite
 * with the migrations applied; ./index.ts adds the guards, the memo and the route.
 *
 * One month (UTC) at a time:
 *  - steps: per flow and step, how many visitors reached it, what share of the flow's first step
 *    that is, and how many stopped there (their furthest step that month), for every device and
 *    for each of phone, tablet, desktop, iPhone app and Android app;
 *  - errors: per flow, error and detail, how many times and for how many visitors;
 *  - payments: checkouts started and their payments by status, from the checkout and payment
 *    tables (what Paystack decided, not what a browser reported).
 */
import { sql } from "drizzle-orm"
import { FUNNEL_DEVICES, FUNNEL_FLOWS, FUNNEL_FLOW_IDS, type FunnelFlow } from "../../lib/funnel"
import { rowsOf, type Db, type Guards } from "../analytics/common"

export type FunnelRow = {
  section: "steps" | "errors" | "payments"
  flow: FunnelFlow | "checkout"
  name: string
  detail: string
  device: "all" | (typeof FUNNEL_DEVICES)[number]
  visitors: number
  events: number
  /** steps: share of the flow's first step's visitors (0 to 1), or null when nobody reached the first step. */
  ofStart: number | null
  /** steps: visitors whose furthest step this month was this one. */
  stoppedHere: number | null
}

export type FunnelReport = { month: string; from: string; to: string; rows: FunnelRow[] }

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

/** The UTC window of "YYYY-MM": [from, to). Throws on anything else. */
export function monthWindow(month: string): { from: Date; to: Date } {
  const m = MONTH.exec(month)
  if (!m) throw new Error(`Not a month: ${month}`)
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  return { from: new Date(Date.UTC(y, mo, 1)), to: new Date(Date.UTC(y, mo + 1, 1)) }
}

/** "YYYY-MM" of `at` (UTC), shifted by `back` months. */
export function monthOf(at: Date, back = 0): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - back, 1))
  return d.toISOString().slice(0, 7)
}

type StepCell = { flow: string; visitor: string; name: string; device: string; events: number }
type ErrorCell = { flow: string; name: string; detail: string | null; device: string; visitors: number; events: number }

/** Turns per-visitor step counts into the steps section (pure: the tests check it directly too). */
export function stepRows(cells: StepCell[]): FunnelRow[] {
  const out: FunnelRow[] = []
  for (const flow of FUNNEL_FLOW_IDS) {
    const order: readonly string[] = FUNNEL_FLOWS[flow].steps
    const mine = cells.filter((c) => c.flow === flow && order.includes(c.name))
    // A visitor's device: the one their events came from (one browser, so normally one).
    const deviceOf = new Map<string, string>()
    const furthest = new Map<string, number>()
    for (const c of mine) {
      if (!deviceOf.has(c.visitor)) deviceOf.set(c.visitor, c.device)
      furthest.set(c.visitor, Math.max(furthest.get(c.visitor) ?? -1, order.indexOf(c.name)))
    }
    for (const device of ["all", ...FUNNEL_DEVICES] as const) {
      const inDevice = (visitor: string) => device === "all" || deviceOf.get(visitor) === device
      const reached = order.map((name) => {
        const rows = mine.filter((c) => c.name === name && inDevice(c.visitor))
        return { visitors: new Set(rows.map((r) => r.visitor)).size, events: rows.reduce((n, r) => n + r.events, 0) }
      })
      const start = reached[0].visitors
      order.forEach((name, i) => {
        let stopped = 0
        for (const [visitor, at] of furthest) if (at === i && inDevice(visitor)) stopped++
        out.push({ section: "steps", flow, name, detail: "", device, visitors: reached[i].visitors, events: reached[i].events, ofStart: start ? reached[i].visitors / start : null, stoppedHere: stopped })
      })
    }
  }
  return out
}

/** The report for one month: funnel events plus the month's checkouts and payments. */
export async function funnelReportDb(db: Db, month: string, g: Guards = {}): Promise<FunnelReport> {
  const { from, to } = monthWindow(month)
  const steps = rowsOf<{ flow: string; visitor: string; name: string; device: string; events: number | string }>(
    await db.execute(sql`
      select flow, visitor_id as visitor, name, min(device) as device, count(*) as events
      from funnel_events
      where kind = 'step' and at >= ${from} and at < ${to}
      group by flow, visitor_id, name`),
  ).map((r) => ({ ...r, events: Number(r.events) }))

  const errors = rowsOf<{ flow: string; name: string; detail: string | null; device: string; visitors: number | string; events: number | string }>(
    await db.execute(sql`
      select flow, name, detail, device, count(distinct visitor_id) as visitors, count(*) as events
      from funnel_events
      where kind = 'error' and at >= ${from} and at < ${to}
      group by flow, name, detail, device
      order by flow, name, detail, device`),
  ).map((r): ErrorCell => ({ ...r, visitors: Number(r.visitors), events: Number(r.events) }))

  const realOnly = g.realUsersOnly ? sql`and not exists (select 1 from users u where u.id = c.customer_id and u.demo = true)` : sql``
  const checkouts = rowsOf<{ status: string; customers: number | string; n: number | string }>(
    await db.execute(sql`
      select c.status, count(distinct c.customer_id) as customers, count(*) as n
      from checkouts c
      where c.created_at >= ${from} and c.created_at < ${to} ${realOnly}
      group by c.status
      order by c.status`),
  )
  const payments = rowsOf<{ status: string; customers: number | string; n: number | string }>(
    await db.execute(sql`
      select p.status, count(distinct p.customer_id) as customers, count(*) as n
      from payments p join checkouts c on c.id = p.checkout_id
      where p.created_at >= ${from} and p.created_at < ${to} ${realOnly}
      group by p.status
      order by p.status`),
  )

  const blank = { device: "all" as const, ofStart: null, stoppedHere: null }
  const errorRows: FunnelRow[] = []
  for (const e of errors) {
    if (!FUNNEL_FLOW_IDS.includes(e.flow as FunnelFlow)) continue
    errorRows.push({ section: "errors", flow: e.flow as FunnelFlow, name: e.name, detail: e.detail ?? "", device: e.device as FunnelRow["device"], visitors: e.visitors, events: e.events, ofStart: null, stoppedHere: null })
  }
  const started = checkouts.reduce((n, r) => n + Number(r.n), 0)
  const startedBy = rowsOf<{ customers: number | string }>(
    await db.execute(sql`select count(distinct c.customer_id) as customers from checkouts c where c.created_at >= ${from} and c.created_at < ${to} ${realOnly}`),
  )[0]
  const paymentRows: FunnelRow[] = [
    { section: "payments", flow: "checkout", name: "checkouts_started", detail: "", visitors: Number(startedBy?.customers ?? 0), events: started, ...blank },
    ...checkouts.map((r): FunnelRow => ({ section: "payments", flow: "checkout", name: `checkout_${r.status}`, detail: "", visitors: Number(r.customers), events: Number(r.n), ...blank })),
    ...payments.map((r): FunnelRow => ({ section: "payments", flow: "checkout", name: `payment_${r.status}`, detail: "", visitors: Number(r.customers), events: Number(r.n), ...blank })),
  ]

  return { month, from: from.toISOString(), to: to.toISOString(), rows: [...stepRows(steps), ...errorRows, ...paymentRows] }
}

const HEADER = ["month", "section", "flow", "name", "detail", "device", "visitors", "events", "share_of_first_step", "stopped_here"]

/** One CSV cell: quoted when needed; a leading = + - @ is defused so a spreadsheet never runs it. */
function cell(v: string | number | null): string {
  if (v === null) return ""
  let s = String(v)
  if (/^[=+\-@]/.test(s) && typeof v === "string") s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** The report as CSV (header row first, CRLF line ends, UTF-8). */
export function funnelCsv(report: FunnelReport): string {
  const lines = [HEADER.join(",")]
  for (const r of report.rows) {
    lines.push([report.month, r.section, r.flow, r.name, r.detail, r.device, r.visitors, r.events, r.ofStart === null ? null : r.ofStart.toFixed(4), r.stoppedHere].map(cell).join(","))
  }
  return lines.join("\r\n") + "\r\n"
}
