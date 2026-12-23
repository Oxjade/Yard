"use client"

import { useCallback, useEffect } from "react"
import { ACTIVITY_MAX_SECONDS, activityBatches, activitySourceOf, type ActivityEvent, type ActivitySource } from "@/lib/activity"

/**
 * What people look at, search for and share, sent to POST /api/activity to choose what they see
 * first (src/lib/activity.ts). Events wait in memory and go together: ten seconds after the first,
 * or at once when the page is hidden or left. navigator.sendBeacon (text/plain JSON), falling back
 * to fetch(keepalive), like reportSignal: it never throws, and nothing on the page waits for it.
 * The server decides what is kept (nothing for a person who switched Personal picks off).
 */
const FLUSH_MS = 10_000
const MAX_WAITING = 300
let queue: ActivityEvent[] = []
let timer: number | null = null
let listening = false

function send(body: string) {
  try {
    if (typeof navigator.sendBeacon === "function" && navigator.sendBeacon("/api/activity", new Blob([body], { type: "text/plain" }))) return
  } catch {
    /* fall through to fetch */
  }
  void fetch("/api/activity", { method: "POST", body, keepalive: true, credentials: "same-origin", headers: { "Content-Type": "text/plain" } }).catch(() => {})
}

/** Sends what is waiting now. */
export function flushActivity() {
  if (timer !== null) window.clearTimeout(timer)
  timer = null
  const events = queue
  queue = []
  for (const body of activityBatches(events)) send(body)
}

/** Forgets what is waiting ("Clear my activity"). */
export function dropActivity() {
  queue = []
}

export function reportActivity(event: ActivityEvent) {
  if (typeof window === "undefined") return
  noteRoute()
  if (!listening) {
    listening = true
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushActivity())
    window.addEventListener("pagehide", flushActivity)
  }
  // One longer look replaces the shorter one still waiting, and an opened piece wasn't just seen.
  if (event.kind === "product_view") queue = queue.filter((e) => e.productId !== event.productId || (e.kind !== "product_view" && e.kind !== "seen"))
  if (queue.length >= MAX_WAITING) return
  queue.push({ at: new Date().toISOString(), source: page.source, ...event })
  timer ??= window.setTimeout(flushActivity, FLUSH_MS)
}

/* ---------- Where the person is, and where they came from ---------- */

const page: { key: string; source: ActivitySource | undefined; from: ActivitySource | undefined; seen: Set<string> } = { key: "", source: undefined, from: undefined, seen: new Set() }
let hint: ActivitySource | null = null

/** The next page is opened from here (a search result in the search window over any page). */
export function openingFrom(source: ActivitySource) {
  hint = source
}

/** Notices a new page. Safe to call any number of times and from any component: only a change counts. */
function noteRoute() {
  const { pathname, search } = window.location
  const searching = new URLSearchParams(search).has("q")
  const key = `${pathname}${searching ? "?q" : ""}`
  if (key === page.key) return
  // The first page: an outside link, unless it was reloaded from within Yard.
  page.from = hint ?? (page.key ? page.source : document.referrer.startsWith(`${window.location.origin}/`) ? undefined : "link")
  hint = null
  page.key = key
  page.source = activitySourceOf(pathname, searching)
  page.seen = new Set()
}

/* ---------- A product page ---------- */

/**
 * Times a look at a piece: the seconds its page was on screen, sent when it is hidden or left (again
 * with the longer time if they come back to it). A look under a second isn't one.
 */
export function useViewTime(productId: string | undefined) {
  useEffect(() => {
    if (!productId) return
    noteRoute()
    const source = page.from
    let since = document.visibilityState === "visible" ? performance.now() : null
    let ms = 0
    let sent = 0
    const pause = () => {
      if (since !== null) ms += performance.now() - since
      since = null
      const seconds = Math.min(ACTIVITY_MAX_SECONDS, Math.round(ms / 1000))
      if (ms < 1000 || seconds === sent) return
      sent = seconds
      reportActivity({ kind: "product_view", productId, seconds, source })
    }
    const onVisibility = () => {
      if (document.visibilityState === "visible") since ??= performance.now()
      else {
        pause()
        flushActivity()
      }
    }
    const onLeave = () => {
      pause()
      flushActivity()
    }
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", onLeave)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("pagehide", onLeave)
      pause()
    }
  }, [productId])
}

/* ---------- Pieces seen ---------- */

const SEEN_MS = 1000
let observer: IntersectionObserver | null = null
const ids = new WeakMap<Element, string>()
const timers = new Map<Element, number>()

function stop(el: Element) {
  const t = timers.get(el)
  if (t !== undefined) window.clearTimeout(t)
  timers.delete(el)
}

function onIntersect(entries: IntersectionObserverEntry[]) {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) stop(target)
    else if (!timers.has(target))
      timers.set(
        target,
        window.setTimeout(() => {
          timers.delete(target)
          const productId = ids.get(target)
          noteRoute()
          if (!productId || document.visibilityState !== "visible" || page.seen.has(productId)) return
          page.seen.add(productId)
          reportActivity({ kind: "seen", productId })
        }, SEEN_MS),
      )
  }
}

/**
 * A ref for a product card: half of it on screen for a second counts the piece as seen, once a
 * page. One observer for every card. Not in Studio or the Control Center, which show cards as previews.
 */
export function useSeen(productId: string) {
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el || typeof IntersectionObserver === "undefined" || /^\/(studio|admin)(\/|$)/.test(window.location.pathname)) return
      observer ??= new IntersectionObserver(onIntersect, { threshold: 0.5 })
      ids.set(el, productId)
      observer.observe(el)
      return () => {
        observer?.unobserve(el)
        stop(el)
      }
    },
    [productId],
  )
}

/* ---------- Searches ---------- */

const SAME_SEARCH_MS = 10 * 60_000
const searches = new Map<string, number>()

/** A search and how many pieces it found (left out when filters narrowed them). The same words count once in ten minutes. */
export function reportSearch(query: string, results?: number, categorySlug?: string) {
  const q = query.trim().toLowerCase()
  const now = Date.now()
  if (q.length < 2 || now - (searches.get(q) ?? -Infinity) < SAME_SEARCH_MS) return
  searches.set(q, now)
  reportActivity({ kind: "search", query: q, ...(results !== undefined ? { results } : {}), ...(categorySlug ? { categorySlug } : {}), source: "search" })
}
