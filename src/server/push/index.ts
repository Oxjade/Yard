import "server-only"
import { readFileSync } from "node:fs"
import { and, eq, inArray, sql } from "drizzle-orm"
import type { NotificationDto } from "@/lib/api/contracts/notifications"
import { afterCommit, db } from "../db"
import { pushDevices, PUSH_PLATFORMS } from "../db/schema/engagement"
import { getPreferencesMany, type InAppCategory } from "../email/preferences"
import { newId } from "../ids"
import { log } from "../log"
import { yard } from "../state"
import { sendAlerts } from "./apns-core"
import { apnsClient, apnsState } from "./apns-shared"
import { queueStudioMessagePush } from "./studio"
import { buildAssertion, buildFcmMessage, fcmSendUrl, fcmTokenGone, parseServiceAccount, pushPath, tokenCacheMs, tokenRequestBody, type PushNotice, type ServiceAccount } from "./fcm-core"

/**
 * Push notifications to the Yard apps. Every in-app notification (notify() and notifyEngagement())
 * for a shopper also goes, after its transaction commits, to that shopper's own devices. Brand
 * notifications go only to Studio-capable devices (registered with `studio: true`) of the brand's
 * members, through push/studio.ts (new orders, messages, low stock, payouts), so an older
 * shopper-only app never gets a Studio link it can't open. Admin notifications aren't pushed. Fire-and-forget: a slow or failing
 * push never slows or fails the request that created the notification. Optional categories
 * (drops, price drops, back in stock, brand news) follow the in-app preference.
 *
 * Android uses Firebase Cloud Messaging HTTP v1 (free). FCM_SERVICE_ACCOUNT_FILE names the service
 * account JSON on the server (e.g. /etc/yard/fcm-service-account.json, readable by the yard user);
 * the project id comes from that file. Unset or unreadable: pushes are a silent no-op (logged once).
 *
 * iOS uses APNs directly (free): alert pushes (topic = APNS_BUNDLE_ID, priority 10) to the APNs
 * device token the app registered, with the APNs key, connection and provider token the Live
 * Activity pushes already use (apns-shared.ts; settings in apns-core.ts, docs/DEPLOY.md). The
 * payload carries the same url / kind / id (and Studio scope / brandId / link) as FCM's `data`
 * (apns-core.ts › buildAlertPayload). APNs not configured: iOS pushes are a silent no-op (one boot
 * line, logIosPushConfig). Tokens either service reports gone are deleted.
 */
export type PushPlatform = (typeof PUSH_PLATFORMS)[number]

export type Device = { id: string; token: string; platform: PushPlatform }
type Sender = (devices: Device[], n: PushNotice) => Promise<void>

/* ---------- Devices ---------- */

/** Registers (or re-points to this user) a device token and bumps last_seen_at; a missing appVersion keeps the stored one. */
export async function registerDevice(userId: string, input: { platform: PushPlatform; token: string; appVersion?: string | null; studio?: boolean }) {
  const d = await db()
  const now = new Date()
  await d
    .insert(pushDevices)
    .values({ id: newId("pd"), userId, platform: input.platform, token: input.token, appVersion: input.appVersion ?? null, studio: input.studio ?? false, createdAt: now, lastSeenAt: now })
    .onConflictDoUpdate({
      target: pushDevices.token,
      // A missing `studio` keeps what the device said before (an app re-registering after an update says it again).
      set: { userId, platform: input.platform, appVersion: input.appVersion ?? sql`${pushDevices.appVersion}`, ...(input.studio !== undefined ? { studio: input.studio } : {}), lastSeenAt: now },
    })
}

/** Removes a token, only when it belongs to `userId`. */
export async function removeDevice(userId: string, token: string) {
  const d = await db()
  await d.delete(pushDevices).where(and(eq(pushDevices.token, token), eq(pushDevices.userId, userId)))
}

/** Every device of a user (account deletion). */
export async function removeDevicesOf(userId: string) {
  const d = await db()
  await d.delete(pushDevices).where(eq(pushDevices.userId, userId))
}

/* ---------- FCM (Android) ---------- */

type FcmState = { sa: ServiceAccount | null; access?: { token: string; until: number }; pending?: Promise<string> }

function fcmConfig(): FcmState {
  const slots = (yard.slots ??= {})
  return (slots.fcm ??= (() => {
    const file = process.env.FCM_SERVICE_ACCOUNT_FILE?.trim()
    if (!file) {
      log.once("push:fcm-off", "info", "[yard] push: FCM_SERVICE_ACCOUNT_FILE is not set; Android push notifications are off.")
      return { sa: null }
    }
    let text: string
    try {
      text = readFileSync(file, "utf8")
    } catch {
      log.once("push:fcm-unreadable", "info", "[yard] push: FCM_SERVICE_ACCOUNT_FILE can't be read; Android push notifications are off.")
      return { sa: null }
    }
    const sa = parseServiceAccount(text)
    if (!sa) log.once("push:fcm-invalid", "info", "[yard] push: FCM_SERVICE_ACCOUNT_FILE is not a Google service-account key; Android push notifications are off.")
    return { sa }
  })()) as FcmState
}

/** A cached access token (until ~5 minutes before it expires); concurrent callers share one exchange. */
function fcmAccessToken(state: FcmState, sa: ServiceAccount): Promise<string> {
  if (state.access && state.access.until > Date.now()) return Promise.resolve(state.access.token)
  state.pending ??= exchangeToken(state, sa).finally(() => {
    state.pending = undefined
  })
  return state.pending
}

async function exchangeToken(state: FcmState, sa: ServiceAccount) {
  const res = await fetch(sa.tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenRequestBody(buildAssertion(sa, Math.floor(Date.now() / 1000))),
    signal: AbortSignal.timeout(10_000),
  })
  const body = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null
  if (!res.ok || typeof body?.access_token !== "string") throw new Error(`FCM token exchange answered ${res.status}`)
  state.access = { token: body.access_token, until: Date.now() + tokenCacheMs(Number(body.expires_in)) }
  return body.access_token
}

const sendFcm: Sender = async (devices, n) => {
  const state = fcmConfig()
  if (!state.sa) return
  const sa = state.sa
  let access: string
  try {
    access = await fcmAccessToken(state, sa)
  } catch (e) {
    log.warn("[yard] push: FCM sign-in failed", e)
    return
  }
  const gone: string[] = []
  const send = (token: string) =>
    fetch(fcmSendUrl(sa.projectId), {
      method: "POST",
      headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildFcmMessage(token, n)),
      signal: AbortSignal.timeout(10_000),
    })
  let refreshed = false
  for (const dev of devices) {
    try {
      let res = await send(dev.token)
      if (res.status === 401 && !refreshed) {
        // The access token was revoked or expired early: sign in again once, retry this device,
        // and use the new token for the rest of the loop.
        refreshed = true
        state.access = undefined
        try {
          access = await fcmAccessToken(state, sa)
        } catch (e) {
          log.warn("[yard] push: FCM sign-in failed", e)
          return
        }
        res = await send(dev.token)
      }
      if (res.ok) continue
      const body = await res.json().catch(() => null)
      if (fcmTokenGone(res.status, body)) gone.push(dev.id)
      else if (res.status === 401) state.access = undefined // still refused after one refresh: sign in again next time
      else log.warn(`[yard] push: FCM answered ${res.status} for device ${dev.id}`)
    } catch (e) {
      log.warn(`[yard] push: FCM send to device ${dev.id} failed`, e)
    }
  }
  if (gone.length) {
    const d = await db()
    await d.delete(pushDevices).where(inArray(pushDevices.id, gone))
  }
}

/* ---------- APNs (iOS) ---------- */

/** Once at boot (schedulers): one line saying whether iOS notifications are on. */
export function logIosPushConfig() {
  const s = apnsState()
  if (s.config) log.once("push:apns-alert", "info", `[yard] push: iOS notifications on (APNs ${s.config.env}, topic ${s.config.bundleId}, key ${s.config.keyId})`)
  else log.once("push:apns-alert", "info", `[yard] push: iOS notifications are off (${s.problem})`)
}

const sendApns: Sender = async (devices, n) => {
  const { config } = apnsState()
  const client = apnsClient()
  if (!config || !client) return
  const gone = await sendAlerts(client, devices, n, config.bundleId, (m, e) => log.warn(m, e))
  if (gone.length) {
    const d = await db()
    await d.delete(pushDevices).where(inArray(pushDevices.id, gone))
  }
}

/** One sender per platform; a platform without one keeps its devices but gets no pushes yet. */
const SENDERS: Partial<Record<PushPlatform, Sender>> = { android: sendFcm, ios: sendApns }

/** Whether a sender is configured for the platform (FCM needs its service account, APNs its key). */
export function pushConfigured(platform: PushPlatform) {
  if (platform === "android") return !!fcmConfig().sa
  if (platform === "ios") return !!apnsState().config
  return !!SENDERS[platform]
}

/** Sends one notice to these devices, platform by platform (Studio pushes, src/server/push/studio.ts). */
export async function sendToDevices(rows: Device[], notice: PushNotice) {
  for (const platform of PUSH_PLATFORMS) {
    const send = SENDERS[platform]
    const devices = rows.filter((r) => r.platform === platform)
    if (send && devices.length) await send(devices, notice)
  }
}

/* ---------- Fan-out ---------- */

async function deliver(shopperId: string, n: NotificationDto, pref: InAppCategory | null) {
  let userIds = [shopperId]
  if (pref) {
    const prefs = await getPreferencesMany(userIds)
    userIds = userIds.filter((u) => prefs.get(u)?.inApp[pref] !== false)
    if (!userIds.length) return
  }
  const d = await db()
  const rows = await d.select({ id: pushDevices.id, token: pushDevices.token, platform: pushDevices.platform }).from(pushDevices).where(inArray(pushDevices.userId, userIds))
  if (!rows.length) return
  const notice: PushNotice = { id: n.id, kind: n.category, title: n.title, body: n.body, url: pushPath(n.href, "/") }
  for (const platform of PUSH_PLATFORMS) {
    const send = SENDERS[platform]
    const devices = rows.filter((r) => r.platform === platform) as Device[]
    if (send && devices.length) await send(devices, notice)
  }
}

/**
 * Queues the push for a notification just written. Call it where the notification row is
 * written (inside its transaction or not): it runs only after commit, in the background.
 * Only shopper notifications are pushed: brand ones would land in the shopper app with Studio links
 * it can't open, and admin ones have no app. Add brand pushes with a brand app (and store which
 * actor registered each device).
 */
export function queuePush(recipient: { kind: "shopper" | "brand" | "admin"; id: string }, n: NotificationDto, pref: InAppCategory | null = null) {
  // A brand's new-message notices go to its members' Studio-capable devices (push/studio.ts).
  if (recipient.kind === "brand" && n.category === "new_message") {
    queueStudioMessagePush(recipient.id, n)
    return
  }
  if (recipient.kind !== "shopper") return
  const shopperId = recipient.id
  afterCommit(() => {
    void deliver(shopperId, n, pref).catch((e) => log.warn("[yard] push: delivery failed", e))
  })
}
