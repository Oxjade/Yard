import "server-only"
import { readFileSync } from "node:fs"
import { yard } from "../state"
import { ApnsClient } from "./apns"
import { readApnsConfig, type ApnsConfig } from "./apns-core"

/**
 * The process's APNs settings and its one HTTP/2 connection (and provider token), shared by the
 * iOS Live Activity pushes (live-activity.ts) and the iOS notifications (index.ts). Read once
 * from /etc/yard.env (apns-core.ts › readApnsConfig); `config` is null when APNs is off.
 */
export type ApnsState = { config: ApnsConfig | null; problem: string | null; client?: ApnsClient }

export function apnsState(): ApnsState {
  const slots = (yard.slots ??= {})
  return (slots.apns ??= (() => {
    const r = readApnsConfig(process.env, (p) => readFileSync(p, "utf8"))
    return { config: r.config, problem: r.problem }
  })()) as ApnsState
}

/** The shared client, opened on first use; null while APNs is off. */
export function apnsClient(): ApnsClient | null {
  const s = apnsState()
  return s.config ? (s.client ??= new ApnsClient(s.config)) : null
}
