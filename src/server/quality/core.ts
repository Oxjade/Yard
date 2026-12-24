/**
 * The pure parts of faults and experience (no server-only, so the tests run them as they are): what
 * a report may hold, which reports are the same problem, app versions, waits and the levels at which
 * admins are told.
 */
import { createHash } from "node:crypto"
import type { QualityReceived } from "../../lib/api/contracts/quality"
import type { FunnelDevice } from "../../lib/funnel"
import {
  cleanApi,
  cleanMessage,
  cleanWhere,
  firstFrame,
  isBackgroundApi,
  isFailedCode,
  QUALITY_APP_VERSION,
  QUALITY_CODE,
  QUALITY_LEFT_EARLY_SECONDS,
  QUALITY_MAX_MS,
  QUALITY_MAX_PROBLEMS,
  QUALITY_MAX_SECONDS,
  QUALITY_MAX_VISITS,
  QUALITY_SENT_KINDS,
  QUALITY_SLOW_MS,
  type QualityKind,
  type QualitySentKind,
} from "../../lib/quality"
import { isControlCenter, screenOf } from "../../lib/screens"

/** `other`: a payment or delivery company's server that called Yard. */
export type ProblemDevice = FunnelDevice | "other"
export const isApp = (d: ProblemDevice) => d === "iphone_app" || d === "android_app"

/* ---------- What was sent ---------- */

export type CleanVisit = { screen: string; well: boolean; leftEarly: boolean; bad: QualitySentKind[]; ms: number | null }
export type ProblemFacts = { kind: QualityKind; screen: string | null; code: string | null; api: string | null; message: string | null; where: string | null }
/** `died`: the app died there, so the visit it was in was never sent. */
export type CleanProblem = ProblemFacts & { died: boolean }
export type CleanReport = { app: string | null; visits: CleanVisit[]; problems: CleanProblem[] }

const isPath = (v: unknown): v is string => typeof v === "string" && /^\/(?!\/)/.test(v)
const within = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : null)
/** `error` is a page's script error, and `frozen` something only an app can tell. */
const fits = (kind: unknown, app: boolean): kind is QualitySentKind => (QUALITY_SENT_KINDS as readonly unknown[]).includes(kind) && kind !== (app ? "error" : "frozen")

function cleanVisit(raw: Record<string, unknown>, app: boolean): CleanVisit | null {
  if (!isPath(raw.path) || isControlCenter(raw.path)) return null
  const sent = Array.isArray(raw.bad) ? raw.bad : []
  const bad = new Set(sent.filter((k): k is QualitySentKind => fits(k, app)))
  const ms = within(raw.ms, QUALITY_MAX_MS)
  if (ms !== null && ms > QUALITY_SLOW_MS) bad.add("slow")
  const seconds = within(raw.seconds, QUALITY_MAX_SECONDS)
  // A kind this server doesn't know yet still means the visit didn't go well.
  return { screen: screenOf(raw.path).key, well: !bad.size && !sent.length, leftEarly: seconds !== null && seconds <= QUALITY_LEFT_EARLY_SECONDS, bad: [...bad], ms }
}

function cleanProblem(raw: Record<string, unknown>, app: boolean): CleanProblem | null {
  const { kind } = raw
  if (!isPath(raw.path) || !fits(kind, app)) return null
  // Four digits in a row are never a kind of failure.
  const code = typeof raw.code === "string" && QUALITY_CODE.test(raw.code) && !/\d{4}/.test(raw.code) ? raw.code : null
  if (kind === "failed" && !isFailedCode(code)) return null
  if (kind === "slow" && code !== "screen" && code !== "request") return null
  const api = kind === "failed" || code === "request" ? cleanApi(raw.api) : null
  if (api && isBackgroundApi(api.slice(api.indexOf(" ") + 1))) return null
  const broke = kind === "crash" || kind === "error"
  return {
    kind,
    screen: screenOf(raw.path).key,
    code: kind === "stuck" || kind === "photo" ? null : code,
    api,
    message: broke ? cleanMessage(raw.message) : null,
    where: broke || kind === "frozen" ? cleanWhere(raw.where) : null,
    died: app && raw.killed === true && (kind === "crash" || kind === "frozen"),
  }
}

/** What a report holds that can be used: anything else in it is skipped, one by one. */
export function readReport(body: QualityReceived, device: FunnelDevice): CleanReport {
  const app = isApp(device)
  const each = <T>(list: unknown[], max: number, clean: (raw: Record<string, unknown>, app: boolean) => T | null) =>
    list.slice(0, max).flatMap((raw) => (raw && typeof raw === "object" ? (clean(raw as Record<string, unknown>, app) ?? []) : []))
  return {
    app: app && typeof body.app === "string" && QUALITY_APP_VERSION.test(body.app) ? body.app.trim() || null : null,
    visits: each(body.visits, QUALITY_MAX_VISITS, cleanVisit) as CleanVisit[],
    problems: each(body.problems, QUALITY_MAX_PROBLEMS, cleanProblem) as CleanProblem[],
  }
}

/** The same kind, screen, code, api, message and first frame are the same problem, whatever the device and the release. */
export const groupKey = (p: ProblemFacts) =>
  createHash("sha256")
    .update(JSON.stringify([p.kind, p.screen, p.code, p.api, p.message, firstFrame(p.where)]))
    .digest("hex")
    .slice(0, 32)

/* ---------- App versions ---------- */

/** "1.4.0 (12)" → the version's numbers and the build's. */
function numbersOf(version: string): [number[], number[]] {
  const [name, build = ""] = version.split("(")
  const all = (s: string) => (s.match(/\d+/g) ?? []).map(Number)
  return [all(name), all(build)]
}

/** Above 0 when `a` is newer than `b`: the version first, then its build. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [numbersOf(a), numbersOf(b)]
  for (const part of [0, 1] as const) for (let i = 0; i < Math.max(x[part].length, y[part].length); i++) if ((x[part][i] ?? 0) !== (y[part][i] ?? 0)) return (x[part][i] ?? 0) - (y[part][i] ?? 0)
  return 0
}

/** Versions kept per app, and releases of the website, per problem. */
const VERSIONS = 5
export type Versions = Record<string, string[]>
/** One report's app and version. An app that didn't say its version is still remembered, with none. */
export function withVersion(all: Versions, device: ProblemDevice, version: string | null): Versions {
  if (!isApp(device)) return all
  const list = [...new Set([...(all[device] ?? []), ...(version ? [version] : [])])].sort((a, b) => compareVersions(b, a))
  return { ...all, [device]: list.slice(0, VERSIONS) }
}
/** The website's release that was running when it was reported, the newest first: it says which build a frame is from. */
export const withRelease = (all: Versions, release: string): Versions => ({ ...all, website: [...new Set([release, ...(all.website ?? [])])].slice(0, VERSIONS) })
/** The newest of each app, kept when a problem is marked fixed. */
export const newestVersions = (all: Versions): Record<string, string> => Object.fromEntries(Object.entries(all).map(([device, list]) => [device, list[0] ?? ""]))

/** Pages that were open, and answers on their way, when a problem was marked fixed. */
const FIXED_GRACE_MS = 10 * 60_000
export type Sighting = { device: ProblemDevice; version: string | null; at: number }

/** Whether a fixed problem is back: seen again after a while, and in an app only in a newer version than the ones it was fixed for. */
export function isBack(fixed: { at: Date; versions: Record<string, string> | null }, seen: Iterable<Sighting>): boolean {
  for (const s of seen) {
    if (s.at <= fixed.at.getTime() + FIXED_GRACE_MS) continue
    const had = isApp(s.device) ? fixed.versions?.[s.device] : undefined
    if (had === undefined || (s.version && compareVersions(s.version, had) > 0)) return true
  }
  return false
}

/* ---------- Waits ---------- */

/** Upper ends in ms of the steps waits are counted in; none is longer than QUALITY_MAX_MS. */
export const WAIT_STEPS = [250, 500, 750, 1000, 1250, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000, 10_000, 15_000, 30_000, 60_000, QUALITY_MAX_MS] as const
export const noWaits = () => WAIT_STEPS.map(() => 0)
export const waitStep = (ms: number) => Math.max(0, WAIT_STEPS.findIndex((end) => ms <= end))

/** Half of the visits waited less than this, reading each step as evenly filled. Null without any. */
export function typicalWait(waits: readonly number[]): number | null {
  const all = waits.reduce((a, b) => a + b, 0)
  let before = 0
  for (let i = 0; i < waits.length; i++) {
    if (waits[i] && before + waits[i] >= all / 2) {
      const from = i ? WAIT_STEPS[i - 1] : 0
      return Math.round(from + (WAIT_STEPS[i] - from) * ((all / 2 - before) / waits[i]))
    }
    before += waits[i]
  }
  return null
}

/* ---------- Periods ---------- */

/**
 * The first UTC day a period counts from. Visits are kept a whole day at a time, so 7 and 30 days are that
 * many calendar days with today, and the shortest period is today and yesterday.
 */
export const firstDayOf = (days: number, now: number) => new Date(now - Math.max(1, days - 1) * 86_400_000).toISOString().slice(0, 10)

/* ---------- When admins are told ---------- */

/** How many different people within 24 hours it takes. */
export const alertLevel = (kind: QualityKind) => (kind === "crash" ? 2 : kind === "slow" || kind === "photo" ? 20 : 5)
