import {
  cleanApi,
  failedCode,
  isBackgroundApi,
  QUALITY_MAX_MS,
  QUALITY_MAX_PER_HOUR,
  QUALITY_MAX_PER_VISIT,
  QUALITY_MAX_SECONDS,
  QUALITY_SLOW_MS,
  QUALITY_SLOW_REQUEST_MS,
  QUALITY_STUCK_MS,
  QUALITY_STUCK_TAPS,
  type QualityProblem,
  type QualitySentKind,
  type QualityVisit,
} from "@/lib/quality"
import { errorFacts, isMissingChunk, isNoise, qualityBodies } from "@/lib/quality-web"

/**
 * Notices by itself how each page visit went and what went wrong in it, for Control Center ›
 * Experience (POST /api/quality, src/lib/quality.ts, docs/APP.md › Faults and experience). Started
 * once by src/instrumentation-client.ts, before the page is interactive. Like reportActivity, what
 * it notices waits in memory and goes together: ten seconds after the first, or at once when the page
 * is hidden or left. Nothing on the page waits for it, nothing is sent twice, and it never throws.
 * Only a page's path, an API address without its query and a program's own cleaned error text are
 * sent: never who it was, what they typed or what an answer said.
 */
const FLUSH_MS = 10_000
/** Something that failed is looked at again after this long: by then a page being left is gone, and the browser knows it is offline. */
const SETTLE_MS = 1500

type Visit = {
  /** What is sent. The list waiting to go holds this same object, so what is noticed just after the visit still counts. */
  sent: QualityVisit
  openedAt: number
  /** The history state when it was opened: the router writes a new one as it shows the page. Null for a page that is already shown. */
  before: { state: unknown } | null
  /** Its content isn't there yet, and the person has been looking since it was opened. */
  waiting: boolean
  frontMs: number
  /** In front since then; null while hidden. */
  since: number | null
  /** The problems already sent for it. */
  told: Set<string>
  over: boolean
  /** Back in front after it was sent: sent again only when something goes wrong. */
  again: boolean
}

let visit: Visit | null = null
let visits: QualityVisit[] = []
let problems: QualityProblem[] = []
let flushTimer: number | null = null
let lookTimer: number | null = null
let hour = { from: 0, sent: 0 }
/** How often the page was hidden or left. A request or a photo that was cut off by it says nothing. */
let hides = 0
/** When something last happened that a tap may have caused. */
let happened = 0
/** The browser's id was asked for since the page was loaded. */
let greeted = false

const now = () => performance.now()
const inFront = () => document.visibilityState === "visible"

/** Noticing a fault must never add one. */
const quietly =
  <A extends unknown[]>(fn: (...args: A) => void) =>
  (...args: A) => {
    try {
      fn(...args)
    } catch {
      /* it isn't noticed, and nothing else changes */
    }
  }

/* ---------- Sending ---------- */

function send(body: string) {
  try {
    if (typeof navigator.sendBeacon === "function" && navigator.sendBeacon("/api/quality", new Blob([body], { type: "text/plain" }))) return
  } catch {
    /* fall through to fetch */
  }
  void fetch("/api/quality", { method: "POST", body, keepalive: true, credentials: "same-origin", headers: { "Content-Type": "text/plain" } }).catch(() => {})
}

function flush() {
  if (flushTimer !== null) window.clearTimeout(flushTimer)
  flushTimer = null
  const bodies = qualityBodies(visits, problems)
  visits = []
  problems = []
  bodies.forEach(send)
}

function flushSoon() {
  flushTimer ??= window.setTimeout(quietly(flush), FLUSH_MS)
}

function withinTheHour() {
  const at = Date.now()
  if (at - hour.from >= 3_600_000) hour = { from: at, sent: 0 }
  return ++hour.sent <= QUALITY_MAX_PER_HOUR
}

/**
 * People are told apart by a cookie the server gives, and a report that comes without it is nobody's.
 * So a browser that has none yet asks for it when something goes wrong, seconds before it tells what.
 */
function greet() {
  if (greeted) return
  greeted = true
  send('{"visits":[],"problems":[]}')
}

/** A problem in a visit. The same one is sent once per visit. */
function note(v: Visit, kind: QualitySentKind, { code = null, api = null, message = null, where = null }: Partial<Pick<QualityProblem, "code" | "api" | "message" | "where">> = {}) {
  const key = JSON.stringify([kind, code, api, message])
  if (v.told.has(key)) return
  if (!v.sent.bad.includes(kind)) v.sent.bad.push(kind)
  if (v.told.size >= QUALITY_MAX_PER_VISIT || !withinTheHour()) return
  v.told.add(key)
  greet()
  problems.push({ kind, path: v.sent.path, code, api, message, where, killed: false })
  flushSoon()
}

/** Looks again a moment later, unless the page was hidden or left meanwhile, or the device is offline. */
function later(ms: number, check: () => void) {
  const seen = hides
  window.setTimeout(
    quietly(() => {
      if (seen === hides && inFront() && navigator.onLine !== false) check()
    }),
    ms,
  )
}

/* ---------- Visits ---------- */

function open(path: string, openedAt: number, before: Visit["before"]) {
  close()
  const front = inFront()
  return (visit = { sent: { path, ms: null, seconds: 0, bad: [] }, openedAt, before, waiting: front, frontMs: 0, since: front ? openedAt : null, told: new Set(), over: false, again: false })
}

/** The visit ends: the person goes to another page, or the page is hidden or left. */
function close() {
  const v = visit
  if (!v || v.over) return
  if (lookTimer !== null) window.clearTimeout(lookTimer)
  lookTimer = null
  const waited = now() - v.openedAt
  if (v.waiting && waited > QUALITY_SLOW_MS) arrived(v, waited)
  if (v.since !== null) v.frontMs += now() - v.since
  v.over = true
  v.since = null
  v.sent.seconds = Math.min(QUALITY_MAX_SECONDS, Math.round(v.frontMs / 1000))
  // A tab opened behind another one and never looked at was no visit.
  if (!v.frontMs || (v.again && !v.sent.bad.length)) return
  visits.push(v.sent)
  flushSoon()
}

/** The content was there, or they stopped waiting for it, after this long. */
function arrived(v: Visit, ms: number) {
  v.waiting = false
  v.sent.ms = Math.min(QUALITY_MAX_MS, Math.max(0, Math.round(ms)))
  if (v.sent.ms > QUALITY_SLOW_MS) note(v, "slow", { code: "screen" })
}

/** What Yard shows in the place of content that is still on its way. */
const PLACEHOLDERS = ".skeleton, .animate-pulse, [aria-busy=true]:not(button)"

/** Whether the page is shown without a placeholder where people look. Only the edge of what comes next may show one: the last quarter of the screen. */
function contentIsThere(v: Visit) {
  if (v.before && window.history.state === v.before.state) return false
  const main = document.querySelector("main")
  if (!main) return false
  const edge = window.innerHeight * 0.75
  for (const el of main.querySelectorAll(PLACEHOLDERS)) {
    const box = el.getBoundingClientRect()
    if (box.width && box.height && box.bottom > 0 && box.right > 0 && box.top < edge && box.left < window.innerWidth) return false
  }
  return true
}

/** Looks for the content: often at first, then less, and only while it isn't there. */
function look() {
  lookTimer = null
  const v = visit
  if (!v?.waiting || v.over) return
  const waited = now() - v.openedAt
  if (contentIsThere(v)) {
    // Where a redirect led, not the address that was asked for.
    v.sent.path = window.location.pathname
    return arrived(v, waited)
  }
  lookTimer = window.setTimeout(quietly(look), waited < 5000 ? 100 : waited < 20_000 ? 250 : 1000)
}

/** The page the browser loaded. */
function openFirst() {
  const page = performance.getEntriesByType("navigation")[0] as (PerformanceNavigationTiming & { activationStart?: number }) | undefined
  const start = page?.activationStart ?? 0
  const v = open(window.location.pathname, start, null)
  // Opened behind another tab: nobody was waiting for it.
  if (performance.getEntriesByType("visibility-state").some((e) => e.name === "hidden" && e.startTime >= start)) v.waiting = false
  if (v.waiting && contentIsThere(v)) {
    // This script often starts after the content is on screen: it was there once all of the page had been read and was painted.
    const paint = performance.getEntriesByName("first-contentful-paint")[0]?.startTime
    const at = page?.domInteractive && paint ? Math.min(now(), Math.max(page.domInteractive, paint)) : now()
    arrived(v, at - start)
  }
  look()
}

/** Another page is on its way (onRouterTransitionStart). A new filter or tab on the same page is the same visit. */
export const pageOpening = quietly((address: string, type: "push" | "replace" | "traverse") => {
  happened = now()
  const v = visit
  const to = new URL(address, window.location.href)
  if (!v || to.origin !== window.location.origin || to.pathname === v.sent.path) return
  const before = { state: window.history.state as unknown }
  // A page that sends people on before it showed anything (to sign in, say) wasn't left by them: the wait goes on.
  if (type === "replace" && v.waiting && !v.over) {
    v.before = before
    v.sent.path = to.pathname
    return
  }
  open(to.pathname, now(), before)
  look()
})

const onHidden = () => {
  hides++
  close()
  flush()
}

function onVisibility() {
  if (!inFront()) return onHidden()
  const v = visit
  if (!v) return
  if (v.over) visit = { ...v, sent: { path: v.sent.path, ms: null, seconds: 0, bad: [] }, waiting: false, frontMs: 0, since: now(), over: false, again: true }
  else v.since ??= now()
}

/* ---------- What breaks ---------- */

/** A part of the site that went missing is cured by reloading. Only one that is still missing just after a reload is a fault. */
const curedByReload = (error: unknown) => isMissingChunk(error) && !((performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload" && now() < 60_000)

/** What this page's address names and what is typed in it. Only compared with an error's text, never sent. */
const wordsHere = () =>
  [window.location.pathname.replace(/^\/[^/]*/, ""), ...new URLSearchParams(window.location.search).values(), ...[...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].map((field) => field.value)].join(" ")

const factsOf = (error: unknown, place?: string) => errorFacts(error, window.location.origin, place, wordsHere())

/** The page fell back to "Something broke". */
export const reportCrash = quietly((error: unknown) => {
  if (!visit) return
  visit.waiting = false
  visit.sent.path = window.location.pathname
  if (!curedByReload(error)) note(visit, "crash", factsOf(error))
})

function onScriptError(error: unknown, place?: string) {
  if (!visit || isNoise(error) || curedByReload(error)) return
  const facts = factsOf(error, place)
  // Null when it isn't Yard's own code.
  if (facts.where) note(visit, "error", facts)
}

function onError(e: Event) {
  if (e.target instanceof HTMLImageElement) onPhotoError(e.target)
  else if (e instanceof ErrorEvent) onScriptError(e.error ?? { message: e.message }, `${e.filename}:${e.lineno}`)
}

const isYards = (address: string) => address.startsWith(`${window.location.origin}/`)

function onPhotoError(img: HTMLImageElement) {
  const v = visit
  if (!v || !isYards(img.currentSrc || img.src)) return
  later(SETTLE_MS, () => {
    if (!(img.isConnected && img.naturalWidth)) note(v, "photo")
  })
}

/** Photos that failed before this script could hear it. A drawing (.svg) may say it has no size though it is there. */
function photosBefore() {
  for (const img of document.images) if (img.complete && !img.naturalWidth && !/\.svg\b/i.test(img.currentSrc)) onPhotoError(img)
}

/* ---------- Requests ---------- */

export type RequestOutcome = number | "network" | "timeout" | "cancelled"

/** A request somebody waits for, from now until the returned function is told its status or how it ended. */
export function watchRequest(method: string, address: string): (outcome: RequestOutcome) => void {
  const v = visit
  const path = address.split(/[?#]/)[0]
  if (!v || isBackgroundApi(path)) return () => {}
  const api = cleanApi(`${method} ${path}`)
  const seen = inFront() ? hides : -1
  happened = now()
  const slow = window.setTimeout(
    quietly(() => {
      if (seen === hides && !v.over) note(v, "slow", { code: "request", api })
    }),
    QUALITY_SLOW_REQUEST_MS,
  )
  return quietly((outcome) => {
    window.clearTimeout(slow)
    if (outcome === "cancelled") return
    if (typeof outcome !== "number") return seen === hides ? later(SETTLE_MS, () => note(v, "failed", { code: outcome, api })) : undefined
    const code = failedCode(outcome)
    if (code) note(v, "failed", { code, api })
  })
}

/** fetch() for something the person waits for. It behaves exactly like fetch. */
export async function watchedFetch(address: string, init: RequestInit = {}): Promise<Response> {
  const ended = watchRequest(init.method ?? "GET", address)
  try {
    const res = await fetch(address, init)
    ended(res.status)
    return res
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name
    ended(name === "TimeoutError" ? "timeout" : name === "AbortError" || init.signal?.aborted ? "cancelled" : "network")
    throw e
  }
}

/* ---------- Taps that do nothing ---------- */

const SAME_SPOT_PX = 24
/** Something that comes this long after the last tap still counts. */
const ANSWER_MS = 1000
/** Where fast tapping is normal: number steppers, sliders, carousels, maps, text fields, canvases, video. */
const FAST_TAPS =
  "input, textarea, select, label, [contenteditable], [role=slider], [role=spinbutton], [role=scrollbar], canvas, video, audio, iframe, [aria-roledescription], .snap-x, .maplibregl-map, [role=group][aria-label^=Quantity], " +
  ["Increase", "Decrease", "One more", "One fewer", "Next", "Previous", "Zoom"].map((word) => `[aria-label^="${word}"]`).join(", ")

/**
 * What changes by itself (rolling words, countdowns, rails that glide) carries data-self-moving, or every
 * one of its changes would pass for the answer to a tap. In the document's head nothing is seen.
 */
const SELF_MOVING = "head, [data-self-moving]"

type Tap = { x: number; y: number; at: number }
let down: Tap | null = null
let taps: Tap[] = []
let tapped: Element | null = null
let screenWatch: MutationObserver | null = null
let screenWatchTimer: number | undefined

/** Whether a change here may be what a tap did. In something that moves by itself, only when the tap was in it too. */
function mayBeAnswer(changed: Node) {
  const el = changed instanceof Element ? changed : changed.parentElement
  // Already gone again: that it went is a change of what it was in.
  if (!el?.isConnected) return false
  const moving = el.closest(SELF_MOVING)
  return !moving || (moving !== el && moving.contains(tapped))
}

/** Until a moment after the last tap: one change on the page is an answer, and then it stops looking. */
function watchScreen() {
  screenWatch ??= new MutationObserver(
    quietly((changes) => {
      if (!changes.some((c) => mayBeAnswer(c.target))) return
      happened = now()
      screenWatch?.disconnect()
    }),
  )
  screenWatch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  window.clearTimeout(screenWatchTimer)
  screenWatchTimer = window.setTimeout(() => screenWatch?.disconnect(), QUALITY_STUCK_MS + ANSWER_MS)
}

const near = (a: Tap, b: Tap) => Math.hypot(a.x - b.x, a.y - b.y) <= SAME_SPOT_PX

function onPointerDown(e: PointerEvent) {
  down = null
  const el = e.target instanceof Element ? e.target : null
  if (!e.isPrimary || e.button !== 0 || !el || el.closest(FAST_TAPS)) return void (taps = [])
  down = { x: e.clientX, y: e.clientY, at: now() }
  tapped = el
  watchScreen()
}

function onPointerUp(e: PointerEvent) {
  const tap = down
  down = null
  const v = visit
  // A drag or a long press isn't a tap.
  if (!tap || !v || !near(tap, { x: e.clientX, y: e.clientY, at: 0 }) || now() - tap.at > 500) return
  taps = [...taps.filter((t) => near(t, tap) && tap.at - t.at <= QUALITY_STUCK_MS), tap]
  if (taps.length !== QUALITY_STUCK_TAPS) return
  const first = taps[0].at
  later(ANSWER_MS, () => {
    // Words that were selected are a change on the screen too.
    if (happened < first && document.getSelection()?.type !== "Range") note(v, "stuck")
  })
}

const somethingHappened = () => {
  happened = now()
}

/** The browser goes somewhere (Navigation API; older browsers never tell). */
function onNavigate(e: Event) {
  somethingHappened()
  const to = (e as Event & { destination?: { url: string; sameDocument: boolean } }).destination
  const v = visit
  if (!to || to.sameDocument || !v?.before || v.over || v.sent.bad.length || now() - v.openedAt > QUALITY_SLOW_MS) return
  // The page that was just opened is loaded afresh, because a newer version is live: that load is the visit, not this.
  if (new URL(to.url).pathname === v.sent.path) visit = null
}

/* ---------- Starting ---------- */

/** Starts noticing. Called once, before React takes the page over. */
export const watchQuality = quietly(() => {
  if (visit) return
  openFirst()
  photosBefore()
  document.addEventListener("visibilitychange", quietly(onVisibility))
  window.addEventListener("pagehide", quietly(onHidden))
  // Back from the browser's own copy of the page: it is there at once, and it is a new visit.
  window.addEventListener(
    "pageshow",
    quietly((e) => {
      if (!e.persisted) return
      open(window.location.pathname, now(), null)
      look()
    }),
  )
  window.addEventListener("error", quietly(onError), true)
  window.addEventListener("unhandledrejection", quietly((e) => onScriptError(e.reason)))
  document.addEventListener("pointerdown", quietly(onPointerDown), { capture: true, passive: true })
  document.addEventListener("pointerup", quietly(onPointerUp), { capture: true, passive: true })
  // What a tap can do that the page itself doesn't show: scroll, open another app or window, or load another page.
  document.addEventListener("scroll", somethingHappened, { capture: true, passive: true })
  window.addEventListener("blur", somethingHappened)
  ;(window as Window & { navigation?: EventTarget }).navigation?.addEventListener("navigate", quietly(onNavigate))
})
