"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { CheckCircleIcon, NavigationArrowIcon, WarningCircleIcon } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { errorMessage, isApiError } from "@/lib/api/errors"
import type { ReverseDto } from "@/lib/api/contracts/geo"
import { reverseGeocode } from "@/lib/api/geo"
import { cn } from "@/lib/utils"

/**
 * "Use my current location" for address forms (checkout's delivery address, Studio's courier
 * pickup address, a brand's location-link page). Location is asked for only on a tap, never on load. The fix goes to Yard's
 * reverse geocoder (POST /api/geo/reverse) for the address words; the form keeps the coordinates
 * with the address, so the courier can place it exactly. Filling never overwrites what the person
 * typed: the form fills empty fields only and says which it kept.
 */

export type LocateState =
  | { kind: "idle" }
  | { kind: "asking" }
  | { kind: "locating" }
  | { kind: "looking-up" }
  | { kind: "denied" }
  | { kind: "failed"; message: string }
  | { kind: "done"; message: string }

export type LocationFix = { lat: number; lng: number; address: ReverseDto }

const OFF = "Location is off — type your address instead."
const FAILED = "Couldn't get your location — type your address instead."

/**
 * Position → address. `onFix` returns the success line to show ("Filled from your location — check it."), or a refusal.
 * `as` "pickup": a brand's location-link page (/pickup/{token}), signed out; `lookup` asks POST /api/pickup/reverse with the link.
 */
export function useMyLocation(as: "shopper" | "brand" | "admin" | "pickup", onFix: (fix: LocationFix) => { ok: true; message: string } | { ok: false; message: string }, lookup?: (lat: number, lng: number) => Promise<ReverseDto>) {
  const [state, setState] = useState<LocateState>({ kind: "idle" })
  const run = useRef(0)
  // The latest onFix: the person may type while the location is found, and the fill must see that.
  const fixRef = useRef(onFix)
  const lookupRef = useRef(lookup)
  useEffect(() => {
    fixRef.current = onFix
    lookupRef.current = lookup
  }, [onFix, lookup])

  const start = useCallback(async () => {
    const id = ++run.current
    const live = () => id === run.current
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setState({ kind: "failed", message: FAILED })
      return
    }
    // "asking" only while the browser shows its own permission prompt; already allowed → straight to locating.
    let permission: PermissionState | "unknown" = "unknown"
    let status: PermissionStatus | undefined
    try {
      status = await navigator.permissions?.query({ name: "geolocation" as PermissionName })
      if (status) permission = status.state
    } catch {
      /* no Permissions API (older Safari): the browser asks if it needs to */
    }
    if (!live()) return
    if (permission === "denied") {
      setState({ kind: "denied" })
      return
    }
    setState({ kind: permission === "granted" ? "locating" : "asking" })
    // The moment the person allows it in the browser's prompt, the line moves on to "Finding your location…".
    const onPermission = () => {
      if (live() && status?.state === "granted") setState((s) => (s.kind === "asking" ? { kind: "locating" } : s))
    }
    status?.addEventListener("change", onPermission)
    const pos = await new Promise<GeolocationPosition | GeolocationPositionError>((resolve) => {
      navigator.geolocation.getCurrentPosition(resolve, resolve, { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 })
    }).finally(() => status?.removeEventListener("change", onPermission))
    if (!live()) return
    if (!("coords" in pos)) {
      setState(pos.code === pos.PERMISSION_DENIED ? { kind: "denied" } : { kind: "failed", message: pos.code === pos.TIMEOUT ? "Finding your location took too long — type your address instead, or try again." : FAILED })
      return
    }
    const lat = pos.coords.latitude
    const lng = pos.coords.longitude
    // The position is in (so permission was given, prompt or not): never "Allow location…" from here on.
    setState({ kind: "looking-up" })
    try {
      const address = as === "pickup" ? await lookupRef.current!(lat, lng) : await reverseGeocode(lat, lng, as)
      if (!live()) return
      const r = fixRef.current({ lat, lng, address })
      setState(r.ok ? { kind: "done", message: r.message } : { kind: "failed", message: r.message })
    } catch (e) {
      if (!live()) return
      const message = isApiError(e, "not_found") ? errorMessage(e) : isApiError(e, "rate_limited") ? "You've used your location a lot just now. Type your address, or try again later." : FAILED
      setState({ kind: "failed", message })
    }
  }, [as])

  const busy = state.kind === "asking" || state.kind === "locating" || state.kind === "looking-up"
  return { state, start, busy }
}

const STATUS: Record<"asking" | "locating" | "looking-up", string> = {
  asking: "Allow location in your browser's prompt to continue.",
  locating: "Finding your location…",
  "looking-up": "Looking up your address…",
}

/** The button and its status line, in the form's own field styles. */
export function UseMyLocation({ state, busy, onStart, disabled, className, size = "sm" }: { state: LocateState; busy: boolean; onStart: () => void; disabled?: boolean; className?: string; size?: "sm" | "lg" }) {
  const line =
    state.kind === "asking" || state.kind === "locating" || state.kind === "looking-up"
      ? { tone: "muted" as const, text: STATUS[state.kind] }
      : state.kind === "denied"
        ? { tone: "warn" as const, text: OFF }
        : state.kind === "failed"
          ? { tone: "warn" as const, text: state.message }
          : state.kind === "done"
            ? { tone: "ok" as const, text: state.message }
            : null
  return (
    <div className={cn("grid content-start gap-1.5", className)}>
      <Button type="button" variant={size === "lg" ? "primary" : "secondary"} size={size} className={size === "lg" ? "w-full" : "w-fit"} loading={busy} disabled={disabled} onClick={onStart}>
        <NavigationArrowIcon aria-hidden />
        Use my current location
      </Button>
      <p role="status" aria-live="polite" className={cn("flex items-start gap-1.5", size === "lg" ? "text-sm" : "text-xs", line?.tone === "warn" ? "text-ink" : "text-ink-2", !line && "sr-only")}>
        {line?.tone === "warn" ? <WarningCircleIcon className="mt-px size-3.5 shrink-0 text-danger" aria-hidden /> : line?.tone === "ok" ? <CheckCircleIcon className="mt-px size-3.5 shrink-0 text-violet" aria-hidden /> : null}
        {line?.text ?? ""}
      </p>
    </div>
  )
}

/**
 * Fills the empty fields from the looked-up address and names the ones it kept. `fields`: label,
 * current value and suggested value per field. Returns the new values and the success line.
 */
export function fillEmpty<K extends string>(fields: Record<K, { label: string; current: string; next: string | null }>, approximate: boolean): { values: Partial<Record<K, string>>; message: string } {
  const values: Partial<Record<K, string>> = {}
  const kept: string[] = []
  for (const k of Object.keys(fields) as K[]) {
    const f = fields[k]
    if (!f.next) continue
    if (!f.current.trim()) values[k] = f.next
    else if (f.current.trim().toLowerCase() !== f.next.trim().toLowerCase()) kept.push(f.label.toLowerCase())
  }
  const filled = Object.keys(values).length > 0
  let message = filled ? (approximate ? "Filled from your location — add your street and number, and check it." : "Filled from your location — check it.") : "Your address fields are already filled, so nothing was changed."
  if (filled && kept.length) message += ` Kept the ${kept.join(" and ")} you typed.`
  return { values, message }
}
