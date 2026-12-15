"use client"

import { useEffect } from "react"
import { ApiError } from "@/lib/api/client"
import type { FunnelError, FunnelFlow, FunnelStep } from "@/lib/funnel"

/**
 * Fire-and-forget funnel events (POST /api/funnel, src/lib/funnel.ts): a step reached or an error
 * hit in checkout or seller setup. Like reportSignal: navigator.sendBeacon (text/plain JSON),
 * falling back to fetch(keepalive); never throws and never blocks the page. Only the page's path
 * goes with it, never its query. A step is sent once per page load, an error at most once every
 * ten seconds, so re-renders and retries don't pile up.
 */
const sentSteps = new Set<string>()
const lastError = new Map<string, number>()

function send(payload: Record<string, string>) {
  if (typeof window === "undefined") return
  const body = JSON.stringify({ ...payload, path: window.location.pathname })
  try {
    if (typeof navigator.sendBeacon === "function" && navigator.sendBeacon("/api/funnel", new Blob([body], { type: "text/plain" }))) return
  } catch {
    /* fall through to fetch */
  }
  void fetch("/api/funnel", { method: "POST", body, keepalive: true, credentials: "same-origin", headers: { "Content-Type": "text/plain" } }).catch(() => {})
}

export function reportFunnelStep<F extends FunnelFlow>(flow: F, name: FunnelStep<F>) {
  const key = `${flow}:${name}`
  if (sentSteps.has(key)) return
  sentSteps.add(key)
  send({ flow, kind: "step", name })
}

export function reportFunnelError<F extends FunnelFlow>(flow: F, name: FunnelError<F>, detail?: string) {
  const key = `${flow}:${name}:${detail ?? ""}`
  const now = Date.now()
  if (now - (lastError.get(key) ?? 0) < 10_000) return
  lastError.set(key, now)
  send({ flow, kind: "error", name, ...(detail ? { detail } : {}) })
}

/** A short code for what went wrong (http_409, offline, other): never the message itself. */
export function funnelErrorDetail(error: unknown): string {
  if (error instanceof ApiError) return `http_${error.status}`
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline"
  return "other"
}

/** Sends the step whenever it changes (null sends nothing). */
export function useFunnelStep<F extends FunnelFlow>(flow: F, name: FunnelStep<F> | null) {
  useEffect(() => {
    if (name) reportFunnelStep(flow, name)
  }, [flow, name])
}

/** Renders nothing; sends the step when it mounts. For a branch of a page that is a step itself. */
export function FunnelStepMark<F extends FunnelFlow>({ flow, name }: { flow: F; name: FunnelStep<F> }) {
  useFunnelStep(flow, name)
  return null
}
