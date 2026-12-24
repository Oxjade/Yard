import "server-only"
import type { FunnelDevice } from "@/lib/funnel"
import { cleanApi, cleanFrame, cleanMessage, namesIn, QUALITY_SENT_KINDS, withoutWords, type BadVisits } from "@/lib/quality"
import { screenOf } from "@/lib/screens"
import { utcDay } from "../analytics/common"
import { deviceFrom } from "../funnel/core"
import { pgDataException } from "../http/pg-errors"
import { redact } from "../log"
import { hmacHex } from "../security/crypto"
import { keys } from "../security/keys"
import { anonActorId, anonCookieName } from "../signals/anon"
import { isBot } from "../signals/bots"
import { yard } from "../state"
import { groupKey, noWaits, waitStep, type CleanProblem, type CleanVisit, type ProblemDevice, type ProblemFacts, type Sighting } from "./core"

/**
 * Faults and experience, counted in memory: a report only bumps numbers here, and ./store.ts writes
 * them as sums every 15 seconds. State lives on globalThis, because instrumentation.ts (pages that
 * didn't render) and the routes are separate bundles in one process. Nothing here touches the
 * database, so recording is instant and works while the database is what is broken; what waits is
 * bounded, and past a bound the rest is dropped.
 */
const MAX_WAITING_PROBLEMS = 1000
const MAX_WAITING_PEOPLE = 20_000
const MAX_WAITING_SUMS = 5000
/** Different people kept per problem. */
export const MAX_PEOPLE = 1000
/** Reports a minute in all. The last ones are kept for the server's own faults, so nobody can crowd those out. */
const REPORTS_A_MINUTE = 5000
const FROM_OUTSIDE = 4500

export type VisitSum = { day: string; screen: string; device: FunnelDevice; visits: number; well: number; leftEarly: number; bad: BadVisits; waits: number[] }
export type Waiting = {
  facts: ProblemFacts
  firstAt: number
  lastAt: number
  /** Per UTC day and device. */
  days: Map<string, { day: string; device: ProblemDevice; times: number }>
  people: Map<string, { device: ProblemDevice; at: number }>
  /** The last time each device, and each version of an app, reported it. */
  seen: Map<string, Sighting>
  /** Who told Yard first, for the limits on new problems. In memory only. */
  by: Reporter
  /** What those limits said. Asked once: a problem that waits for a broken database is tried again and again. */
  letIn?: boolean
}
export type Reporter = { person: string | null; address: string | null }
export type Batch = { visits: Map<string, VisitSum>; problems: Map<string, Waiting> }
type State = Batch & { people: number; minute: number; reports: number; flushing: Promise<void>; alertsDue: boolean }

export function qualityState(): State {
  const slots = (yard.slots ??= {})
  return (slots.quality ??= { visits: new Map(), problems: new Map(), people: 0, minute: 0, reports: 0, flushing: Promise.resolve(), alertsDue: false } satisfies State) as State
}

/** Who a report is from: an HMAC made only for this, so it fits no other table. */
export const personOf = (visitorId: string) => hmacHex(keys().anon, `quality:${visitorId}`).slice(0, 20)

export function addVisit(v: CleanVisit, device: FunnelDevice, now = Date.now()) {
  const s = qualityState()
  const day = utcDay(now)
  const key = `${day}|${v.screen}|${device}`
  let sum = s.visits.get(key)
  if (!sum) {
    if (s.visits.size >= MAX_WAITING_SUMS) return
    s.visits.set(key, (sum = { day, screen: v.screen, device, visits: 0, well: 0, leftEarly: 0, bad: Object.fromEntries(QUALITY_SENT_KINDS.map((k) => [k, 0])) as BadVisits, waits: noWaits() }))
  }
  sum.visits++
  if (v.well) sum.well++
  if (v.leftEarly) sum.leftEarly++
  for (const kind of v.bad) sum.bad[kind]++
  if (v.ms !== null) sum.waits[waitStep(v.ms)]++
}

/** The visit an app died in: it was never sent, so its problem stands for it. */
export function addDeadVisit(p: CleanProblem, device: FunnelDevice, now = Date.now()) {
  if (!p.died || !p.screen || /^admin(_|$)/.test(p.screen)) return
  addVisit({ screen: p.screen, well: false, leftEarly: false, bad: [p.kind === "frozen" ? "frozen" : "crash"], ms: null }, device, now)
}

function withinTheMinute(s: State, limit: number, now: number) {
  const minute = Math.floor(now / 60_000)
  if (s.minute !== minute) Object.assign(s, { minute, reports: 0 })
  return s.reports < limit && !!++s.reports
}

/** One report of a problem. False when it was dropped: too many this minute, or too much waiting already. */
export function addProblem(facts: ProblemFacts, from: { device: ProblemDevice; version: string | null } & Reporter, now = Date.now()): boolean {
  const s = qualityState()
  if (!withinTheMinute(s, facts.kind === "server" ? REPORTS_A_MINUTE : FROM_OUTSIDE, now)) return false
  const key = groupKey(facts)
  let p = s.problems.get(key)
  if (!p) {
    // Room is kept for the server's own faults here too.
    if (s.problems.size >= (facts.kind === "server" ? MAX_WAITING_PROBLEMS : MAX_WAITING_PROBLEMS * 0.9)) return false
    const { kind, screen, code, api, message, where } = facts
    s.problems.set(key, (p = { facts: { kind, screen, code, api, message, where }, firstAt: now, lastAt: now, days: new Map(), people: new Map(), seen: new Map(), by: { person: from.person, address: from.address } }))
  }
  p.lastAt = now
  const day = utcDay(now)
  const count = p.days.get(`${day}|${from.device}`)
  if (count) count.times++
  else p.days.set(`${day}|${from.device}`, { day, device: from.device, times: 1 })
  const seen = `${from.device}|${from.version ?? ""}`
  if (p.seen.has(seen) || p.seen.size < 50) p.seen.set(seen, { device: from.device, version: from.version, at: now })
  if (from.person) {
    const known = p.people.has(from.person)
    if (known || (p.people.size < MAX_PEOPLE && s.people < MAX_WAITING_PEOPLE)) {
      if (!known) s.people++
      p.people.set(from.person, { device: from.device, at: now })
    }
  }
  return true
}

/* ---------- The server's own faults ---------- */

/** Ways Next leaves a page on purpose, and someone who closed it: nothing is wrong. */
function isOnPurpose(e: unknown) {
  const { digest, name, code, message } = (e ?? {}) as { digest?: unknown; name?: unknown; code?: unknown; message?: unknown }
  return (typeof digest === "string" && /^(NEXT_|BAILOUT|DYNAMIC_SERVER|HANGING_PROMISE)/.test(digest)) || name === "AbortError" || name === "ResponseAborted" || code === "ECONNRESET" || code === "ABORT_ERR" || message === "aborted"
}

/** "pg_42703", "econnrefused" or "type_error": what kind of fault it was. Null for a plain Error. */
function faultCode(e: unknown): string | null {
  for (let cur = e as { code?: unknown; cause?: unknown } | null | undefined, depth = 0; cur && typeof cur === "object" && depth < 4; cur = cur.cause as typeof cur, depth++) {
    if (typeof cur.code !== "string") continue
    if (/^[0-9A-Z]{5}$/.test(cur.code)) return `pg_${cur.code.toLowerCase()}`
    if (/^[A-Z][A-Z_]{2,39}$/.test(cur.code)) return cur.code.toLowerCase()
  }
  const name = e instanceof Error && /^[A-Za-z]{1,30}$/.test(e.name) ? e.name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase() : "error"
  return name === "error" ? null : name
}

function cookieOf(headers: Headers, name: string) {
  return headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1)
}

/** The time, without Date.now(): while Next prepares a page in advance, that call makes it throw the page away. */
const clock = () => Math.round(performance.timeOrigin + performance.now())

/**
 * An unexpected 500 (route()) or a page that didn't render (instrumentation.ts), as a problem of kind
 * `server`: its API address or page, the cleaned message and the first frame of Yard's own code. A
 * `failed` report from a screen has the same `api`, so the two are shown together. Never throws,
 * never waits, and leaves POST /api/quality itself out, so it can't go round in circles.
 */
export function recordServerFault(e: unknown, req: { method: string; path: string; headers: Headers }, now = clock()) {
  try {
    const path = req.path.split(/[?#]/)[0]
    // A value Postgres refuses came with the address (route() answers those 400): somebody trying things out.
    if (path === "/api/quality" || isOnPurpose(e) || pgDataException(e)) return
    const webhook = path.startsWith("/api/webhooks/")
    if (!webhook && isBot(req.headers.get("user-agent"))) return
    const isApi = /^\/api(\/|$)/.test(path)
    const api = isApi ? cleanApi(`${req.method} ${path}`) : null
    if (isApi && !api) return
    const error = redact(e) as { message?: unknown; stack?: unknown } | null
    const stack = typeof error?.stack === "string" ? error.stack.split("\n").filter((l) => /^\s+at /.test(l)) : []
    let where: string | null = null
    for (let i = 0; i < stack.length && !where; i++) where = cleanFrame(stack[i])
    const visitor = anonActorId(cookieOf(req.headers, anonCookieName()))?.actorId
    addProblem(
      { kind: "server", screen: isApi ? null : screenOf(path).key, code: faultCode(e), api, message: withoutWords(cleanMessage(e instanceof Error ? error?.message : typeof e === "string" ? redact(e) : null), namesIn(req.path)), where },
      { device: webhook ? "other" : deviceFrom(req.headers), version: null, person: visitor ? personOf(visitor) : null, address: null },
      now,
    )
  } catch {
    /* noticing a fault must never add one */
  }
}

/* ---------- Handing over ---------- */

/** Everything waiting, leaving nothing behind: reports that come in meanwhile start again from zero. */
export function takeWaiting(): Batch {
  const s = qualityState()
  const { visits, problems } = s
  Object.assign(s, { visits: new Map(), problems: new Map(), people: 0 })
  return { visits, problems }
}

/** What couldn't be written goes back, added to what came in since. */
export function putBack(batch: Batch) {
  const s = qualityState()
  for (const [key, old] of batch.visits) {
    const now = s.visits.get(key)
    if (now) {
      now.visits += old.visits
      now.well += old.well
      now.leftEarly += old.leftEarly
      for (const kind of QUALITY_SENT_KINDS) now.bad[kind] += old.bad[kind]
      now.waits = now.waits.map((n, i) => n + old.waits[i])
    } else if (s.visits.size < MAX_WAITING_SUMS) s.visits.set(key, old)
  }
  for (const [key, old] of batch.problems) {
    const now = s.problems.get(key)
    if (!now && s.problems.size >= MAX_WAITING_PROBLEMS) continue
    // The older one is the base, so what it already counted stays first.
    if (now) {
      old.lastAt = now.lastAt
      s.people -= now.people.size
      for (const [k, d] of now.days) old.days.set(k, { ...d, times: d.times + (old.days.get(k)?.times ?? 0) })
      for (const [k, v] of now.seen) old.seen.set(k, v)
      for (const [person, v] of now.people) if (old.people.has(person) || old.people.size < MAX_PEOPLE) old.people.set(person, v)
    }
    if (s.people + old.people.size > MAX_WAITING_PEOPLE) old.people = new Map([...old.people].slice(0, Math.max(0, MAX_WAITING_PEOPLE - s.people)))
    s.people += old.people.size
    s.problems.set(key, old)
  }
}
