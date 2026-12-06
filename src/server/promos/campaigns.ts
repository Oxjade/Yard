import "server-only"
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm"
import type { CampaignAudienceDto, CampaignCitiesDto, CampaignCountsDto, CampaignDetailDto, CampaignFields, CampaignListDto, CampaignPatchBody, CampaignSendBody, CampaignSummaryDto, CampaignTestDto } from "@/lib/api/contracts/campaigns"
import { PROMO_CAMPAIGN_STATUSES } from "@/lib/api/contracts/enums"
import { cityBySlug } from "@/lib/around/gazetteer"
import { CAMPAIGN_MAX_LEAD_MS, CAMPAIGN_MIN_LEAD_MS, campaignAudienceLabel, campaignProblems, type CampaignAudience, type CampaignAudienceType, type CampaignSkipReason, type CampaignStatus } from "@/lib/campaigns"
import { writeAudit, type AuditActor } from "../audit"
import type { AdminActor } from "../auth/dal"
import { afterCommit, db, withTx, type Executor, type Tx } from "../db"
import { notificationPreferences, promoCampaigns, promoPushes, pushDevices } from "../db/schema/engagement"
import { badRequest, conflict, notFound, rule } from "../http/errors"
import { newId } from "../ids"
import { log } from "../log"
import { pushConfigured, sendToDevices, type Device, type PushPlatform } from "../push"
import { pushPath } from "../push/fcm-core"
import { offersOnSql, PROMO_CATEGORY, queuePromo } from "./outbox"
import { userCities } from "./picks"
import { sendableAt, STALE_AFTER_MS } from "./rules"

/**
 * Admin › Push campaigns (docs/APP.md › Admin campaigns). An admin writes one push (title, body, a
 * Yard path) for shoppers with Offers & picks on: everyone opted in, or those in one city. Drafts
 * autosave; Send now queues it at once, Schedule leaves it for the 5-minute promo tick
 * (index.ts › jobs.tick), which queues it once its time has come. Queueing freezes the audience and
 * hands it to queuePromo (dedupe key `campaign:<id>`): from there the outbox's rules decide who gets
 * it and when (opt-in again, 1 a day and 3 a week, quiet hours, stale after 24 h). The same tick
 * marks a campaign sent once none of its rows is waiting and copies its numbers onto it. Only a
 * scheduled campaign can be cancelled. "Send me a test" pushes the copy straight to the admin's own
 * devices, marked [Test], outside the outbox and its caps. Every state change is audited (never the
 * body); autosaves aren't.
 *
 * Permission: comms.newsletter, like the Newsletter (Yard's own messages to its people).
 */

type Row = typeof promoCampaigns.$inferSelect

const BATCH = 500
const SUBJECT = "promo_campaign"
const SYSTEM: AuditActor = { kind: "system", name: "Push campaigns" }

/** The outbox dedupe key of a campaign's rows: one per shopper, however often it is queued. */
export const campaignKey = (id: string) => `campaign:${id}`

const iso = (d: Date | null) => (d ? d.toISOString() : null)
const auditActor = (a: AdminActor): AuditActor => ({ kind: "admin", id: a.userId, name: a.name, role: a.role })
const shoppers = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "shopper" : "shoppers"}`

export function audienceOf(r: Pick<Row, "audience" | "city">): CampaignAudience {
  return r.audience === "city" ? { type: "city", city: r.city ?? "" } : { type: "opted_in" }
}

const content = (r: Row) => ({ title: r.title, body: r.body, url: r.url, audience: audienceOf(r) })

/** campaignProblems, plus that a chosen city is one Yard knows. */
function problemsOf(r: Row): Record<string, string> {
  const p = campaignProblems(content(r))
  if (r.audience === "city" && r.city && !cityBySlug(r.city)) p.audience = "Choose a city from the list."
  return p
}

async function load(ex: Executor, id: string, lock = false): Promise<Row> {
  if (!/^pcm_[\w-]{1,64}$/.test(id)) throw notFound("That campaign doesn't exist.")
  const q = ex.select().from(promoCampaigns).where(eq(promoCampaigns.id, id)).limit(1)
  const [r] = lock ? await q.for("update") : await q
  if (!r) throw notFound("That campaign doesn't exist.")
  return r
}

/* ---------- Audience ---------- */

/** Every account that may get a promo now: offers on, account in order (outbox.ts › offersOnSql). */
async function optedInIds(): Promise<string[]> {
  const d = await db()
  const rows = await d
    .select({ id: notificationPreferences.userId })
    .from(notificationPreferences)
    .where(and(eq(notificationPreferences.inappOffers, true), offersOnSql(notificationPreferences.userId)))
    .orderBy(asc(notificationPreferences.userId))
  return rows.map((r) => r.id)
}

/**
 * The city of each, as weekly picks reads it (picks.ts › userCities): the ship-to city of their
 * newest order or checkout, else the city on the account, matched against the gazetteer by exact
 * name or alias (never a guess). Null when Yard doesn't know it. One query per 500 shoppers.
 */
async function citiesOf(ids: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  for (let i = 0; i < ids.length; i += BATCH) for (const [id, c] of await userCities(ids.slice(i, i + BATCH))) out.set(id, c?.slug ?? null)
  return out
}

/** Who the campaign goes to right now. */
export async function audienceIds(a: CampaignAudience): Promise<string[]> {
  const ids = await optedInIds()
  if (a.type !== "city") return ids
  const by = await citiesOf(ids)
  return ids.filter((id) => by.get(id) === a.city)
}

/** GET /api/admin/campaigns/audience: how many shoppers it would reach right now. */
export async function campaignAudienceCount(q: { audience: CampaignAudienceType; city?: string }): Promise<{ count: number }> {
  if (q.audience === "city") {
    if (!q.city || !cityBySlug(q.city)) return { count: 0 }
    return { count: (await audienceIds({ type: "city", city: q.city })).length }
  }
  const d = await db()
  const [row] = await d
    .select({ n: sql<number>`count(*)::int` })
    .from(notificationPreferences)
    .where(and(eq(notificationPreferences.inappOffers, true), offersOnSql(notificationPreferences.userId)))
  return { count: Number(row?.n) || 0 }
}

/** GET /api/admin/campaigns/cities: the cities opted-in shoppers are in, biggest first, and how many have none Yard knows. */
export async function campaignCities(): Promise<CampaignCitiesDto> {
  const ids = await optedInIds()
  const counts = new Map<string, number>()
  for (const slug of (await citiesOf(ids)).values()) if (slug) counts.set(slug, (counts.get(slug) ?? 0) + 1)
  const cities = [...counts].map(([slug, count]) => ({ slug, name: cityBySlug(slug)?.name ?? slug, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  return { cities, total: ids.length }
}

/* ---------- Counts ---------- */

type Live = Omit<CampaignCountsDto, "queued">
const none = (): Live => ({ sent: 0, skipped: 0, waiting: 0, skippedBy: {} })

/** Sent, skipped (by reason) and waiting, straight from the outbox, for campaigns being sent. On promo_pushes_campaign_ix. */
async function liveCounts(ex: Executor, ids: string[]): Promise<Map<string, Live>> {
  const out = new Map<string, Live>()
  if (!ids.length) return out
  const rows = await ex
    .select({ key: promoPushes.dedupeKey, reason: promoPushes.skippedReason, sent: sql<number>`count(${promoPushes.sentAt})::int`, n: sql<number>`count(*)::int` })
    .from(promoPushes)
    .where(and(eq(promoPushes.kind, "campaign"), inArray(promoPushes.dedupeKey, ids.map(campaignKey))))
    .groupBy(promoPushes.dedupeKey, promoPushes.skippedReason)
  for (const r of rows) {
    const id = r.key.slice("campaign:".length)
    const c = out.get(id) ?? none()
    const n = Number(r.n) || 0
    if (r.reason) {
      c.skipped += n
      c.skippedBy[r.reason as CampaignSkipReason] = (c.skippedBy[r.reason as CampaignSkipReason] ?? 0) + n
    } else {
      const sent = Number(r.sent) || 0
      c.sent += sent
      c.waiting += n - sent
    }
    out.set(id, c)
  }
  return out
}

function countsOf(r: Row, live: Live | undefined): CampaignCountsDto | null {
  if (r.status === "sent") return { queued: r.queuedCount ?? 0, sent: r.sentCount ?? 0, skipped: r.skippedCount ?? 0, waiting: 0, skippedBy: (r.skippedReasons ?? {}) as CampaignCountsDto["skippedBy"] }
  if (r.status === "sending") return { queued: r.queuedCount ?? 0, ...(live ?? none()) }
  return null
}

function audienceDto(r: Row): CampaignAudienceDto {
  const type = r.audience as CampaignAudienceType
  const city = type === "city" ? r.city : null
  const cityName = city ? (cityBySlug(city)?.name ?? null) : null
  return { type, city, cityName, label: campaignAudienceLabel({ type, cityName }) }
}

function summaryOf(r: Row, live?: Live): CampaignSummaryDto {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    url: r.url,
    status: r.status as CampaignStatus,
    audience: audienceDto(r),
    sendAt: iso(r.sendAt),
    firstSendAt: r.sendAt ? sendableAt(r.sendAt).toISOString() : null,
    queuedAt: iso(r.queuedAt),
    finishedAt: iso(r.finishedAt),
    cancelledAt: iso(r.cancelledAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    updatedBy: r.updatedByName ?? r.createdByName ?? null,
    sentBy: r.sentByName ?? null,
    confirmedCount: r.confirmedCount ?? null,
    counts: countsOf(r, live),
  }
}

async function detailOf(ex: Executor, r: Row): Promise<CampaignDetailDto> {
  const live = r.status === "sending" ? (await liveCounts(ex, [r.id])).get(r.id) : undefined
  return { ...summaryOf(r, live), revision: r.revision, problems: r.status === "draft" ? problemsOf(r) : {} }
}

/* ---------- Reads ---------- */

/** GET /api/admin/campaigns: the newest 200 campaigns with their numbers, and how many there are by status. */
export async function listCampaigns(): Promise<CampaignListDto> {
  const d = await db()
  const rows = await d.select().from(promoCampaigns).orderBy(desc(promoCampaigns.updatedAt)).limit(200)
  const live = await liveCounts(d, rows.filter((r) => r.status === "sending").map((r) => r.id))
  const all = await d.select({ status: promoCampaigns.status, n: sql<number>`count(*)::int` }).from(promoCampaigns).groupBy(promoCampaigns.status)
  const counts = Object.fromEntries(PROMO_CAMPAIGN_STATUSES.map((s) => [s, 0])) as Record<CampaignStatus, number>
  for (const a of all) counts[a.status as CampaignStatus] = Number(a.n)
  return { items: rows.map((r) => summaryOf(r, live.get(r.id))), counts }
}

export async function getCampaign(id: string): Promise<{ campaign: CampaignDetailDto }> {
  const d = await db()
  return { campaign: await detailOf(d, await load(d, id)) }
}

/* ---------- Drafts ---------- */

/** Trimmed fields to store, refusing a city Yard doesn't know. */
function fieldsToSet(input: Partial<CampaignFields>): Partial<typeof promoCampaigns.$inferInsert> {
  const set: Partial<typeof promoCampaigns.$inferInsert> = {}
  if (input.title !== undefined) set.title = input.title.trim()
  if (input.body !== undefined) set.body = input.body.trim()
  if (input.url !== undefined) set.url = input.url.trim()
  if (input.audience !== undefined) set.audience = input.audience
  if (input.city !== undefined) {
    if (input.city && !cityBySlug(input.city)) throw badRequest({ audience: "Choose a city from the list." })
    set.city = input.city
  }
  return set
}

/** POST /api/admin/campaigns: a new draft, empty or with the given words (Copy to a new draft). Audited. */
export async function createCampaign(actor: AdminActor, input: Partial<CampaignFields> = {}): Promise<{ campaign: CampaignDetailDto }> {
  return withTx(async (tx) => {
    const id = newId("pcm")
    const [row] = await tx
      .insert(promoCampaigns)
      .values({ id, ...fieldsToSet(input), createdBy: actor.userId, createdByName: actor.name, updatedBy: actor.userId, updatedByName: actor.name })
      .returning()
    await writeAudit({ actor: auditActor(actor), action: "campaign.created", target: row.title || "New push campaign", subjectType: SUBJECT, subjectId: id, meta: { audience: row.audience, city: row.city } })
    return { campaign: await detailOf(tx, row) }
  })
}

/** PATCH …/{id}: autosave. Drafts only; a stale revision (another tab saved since) is refused. */
export async function updateCampaign(actor: AdminActor, id: string, patch: CampaignPatchBody): Promise<{ campaign: CampaignDetailDto }> {
  return withTx(async (tx) => {
    const r = await load(tx, id, true)
    if (r.status !== "draft") throw conflict(r.status === "scheduled" ? "This push is scheduled, so it can't be edited. Cancel it and copy it to a new draft." : "This push has already been queued, so it can't be edited.")
    if (patch.revision !== r.revision) throw conflict("This draft was changed in another tab or by another admin. Reload to see the latest version.")
    const { revision: _rev, ...fields } = patch
    void _rev
    const [row] = await tx
      .update(promoCampaigns)
      .set({ ...fieldsToSet(fields), revision: r.revision + 1, updatedAt: new Date(), updatedBy: actor.userId, updatedByName: actor.name })
      .where(eq(promoCampaigns.id, id))
      .returning()
    return { campaign: await detailOf(tx, row) }
  })
}

/** DELETE …/{id}: deletes a draft. Audited. */
export async function deleteCampaign(actor: AdminActor, id: string): Promise<{ ok: true }> {
  return withTx(async (tx) => {
    const r = await load(tx, id, true)
    if (r.status !== "draft") throw conflict("Only drafts can be deleted. A campaign that was scheduled or sent stays for its record.")
    await tx.delete(promoCampaigns).where(eq(promoCampaigns.id, id))
    await writeAudit({ actor: auditActor(actor), action: "campaign.deleted", target: r.title || "Untitled push", subjectType: SUBJECT, subjectId: id, meta: { audience: r.audience, city: r.city } })
    return { ok: true as const }
  })
}

/* ---------- Test ---------- */

/** The push a test sends: the campaign's words, marked [Test], under the offers category so the app files it with promos. */
export function testNotice(r: Pick<Row, "id" | "title" | "body" | "url">) {
  return { id: `campaign-test:${r.id}`, kind: PROMO_CATEGORY, title: `[Test] ${r.title}`, body: r.body, url: pushPath(r.url, "/") }
}

/**
 * POST …/{id}/test: the push, exactly as written and marked [Test], straight to the admin's own
 * devices (push_devices registered to their account). It skips the outbox, so no cap, quiet hour,
 * in-app item or stat is touched. A retry with the same key pushes nothing. Audited.
 */
export async function testCampaign(actor: AdminActor, id: string, key: string, ipHash: string | null = null): Promise<CampaignTestDto> {
  return withTx(async (tx) => {
    const r = await load(tx, id, true)
    const problems = problemsOf(r)
    delete problems.audience
    if (Object.keys(problems).length) throw badRequest(problems, "Finish the highlighted fields first.")
    const rows = await tx.select({ id: pushDevices.id, token: pushDevices.token, platform: pushDevices.platform }).from(pushDevices).where(eq(pushDevices.userId, actor.userId))
    const devices = rows.map((x) => ({ ...x, platform: x.platform as PushPlatform })) satisfies Device[]
    const delivered = devices.some((dv) => pushConfigured(dv.platform))
    if (r.testKey === key) return { devices: devices.length, delivered, created: false }
    await tx.update(promoCampaigns).set({ testKey: key }).where(eq(promoCampaigns.id, id))
    await writeAudit({ actor: auditActor(actor), action: "campaign.test_sent", target: r.title, subjectType: SUBJECT, subjectId: id, ipHash, meta: { title: r.title, url: r.url, devices: devices.length, revision: r.revision } })
    const notice = testNotice(r)
    log.info(`[yard] push: campaign test ${id} admin=${actor.userId} devices=${devices.length}${devices.length && !delivered ? " (no push sender configured: not sent)" : ""}`)
    if (devices.length) afterCommit(() => void sendToDevices(devices, notice).catch((e) => log.warn("[yard] push: campaign test failed", e)))
    return { devices: devices.length, delivered, created: true }
  })
}

/* ---------- Send, schedule, cancel ---------- */

/** Freezes the audience into the outbox (inside the caller's transaction, the row locked) and marks it sending. */
async function queueCampaign(tx: Tx, r: Row, sendAt: Date, ids: string[], now: Date): Promise<Row> {
  const { queued } = await queuePromo({ userIds: ids, dedupeKey: campaignKey(r.id), title: r.title, body: r.body, url: r.url, sendAfter: sendAt, now })
  const [row] = await tx.update(promoCampaigns).set({ status: "sending", sendAt, queuedCount: queued, queuedAt: now, updatedAt: now }).where(eq(promoCampaigns.id, r.id)).returning()
  return row
}

/**
 * POST …/{id}/send: "now" queues it at once (the tick sends it within 5 minutes, or from 08:00
 * Lagos at night); "later" schedules it and the tick queues it when its time comes. Both refuse
 * when the audience no longer matches the count the admin confirmed. A retry with the same
 * idempotency key returns the campaign as it is. Audited.
 */
export async function sendCampaign(actor: AdminActor, id: string, body: CampaignSendBody, ipHash: string | null = null, now = new Date()): Promise<{ campaign: CampaignDetailDto }> {
  return withTx(async (tx) => {
    const r = await load(tx, id, true)
    if (r.status !== "draft") {
      if (r.sendKey === body.idempotencyKey) return { campaign: await detailOf(tx, r) }
      throw conflict(r.status === "scheduled" ? "This push is already scheduled." : r.status === "cancelled" ? "This push was cancelled." : "This push has already been queued.")
    }
    const problems = problemsOf(r)
    if (Object.keys(problems).length) throw badRequest(problems, "Finish the highlighted fields first.")
    let at = now
    if (body.when === "later") {
      if (!body.at) throw badRequest({ at: "Pick when it goes out." })
      at = new Date(body.at)
      const lead = at.getTime() - now.getTime()
      if (lead < CAMPAIGN_MIN_LEAD_MS - 60_000) throw badRequest({ at: "Pick a time at least 5 minutes from now, or send it now." })
      if (lead > CAMPAIGN_MAX_LEAD_MS) throw badRequest({ at: "Pick a time in the next 60 days." })
    }
    // The admin confirmed a count for one audience: refuse if the draft now says otherwise.
    const a = audienceOf(r)
    const c = body.confirmed
    if (c.audience !== a.type || (a.type === "city" && c.city !== a.city)) throw conflict("The audience changed after you checked the count. Check the count and send again.")
    const ids = await audienceIds(a)
    if (!ids.length) throw rule("Nobody in this audience has switched on Offers & picks yet, so there's no one to send to.")
    if (ids.length !== body.expectedCount) throw conflict(`The audience changed while you were checking: it's ${shoppers(ids.length)} now. Check the count and send again.`)
    const [locked] = await tx
      .update(promoCampaigns)
      .set({ status: body.when === "later" ? "scheduled" : "draft", sendAt: body.when === "later" ? at : null, sendKey: body.idempotencyKey, confirmedCount: body.expectedCount, sentByName: actor.name, updatedAt: now, updatedBy: actor.userId, updatedByName: actor.name })
      .where(eq(promoCampaigns.id, id))
      .returning()
    const row = body.when === "now" ? await queueCampaign(tx, locked, now, ids, now) : locked
    await writeAudit({
      actor: auditActor(actor),
      action: body.when === "now" ? "campaign.sent_now" : "campaign.scheduled",
      target: r.title,
      subjectType: SUBJECT,
      subjectId: id,
      ipHash,
      meta: { title: r.title, url: r.url, audience: r.audience, city: a.type === "city" ? a.city : null, count: ids.length, queued: row.queuedCount, sendAt: at.toISOString() },
    })
    return { campaign: await detailOf(tx, row) }
  })
}

/** POST …/{id}/cancel: a scheduled campaign is cancelled (nothing was queued, nobody gets it). Once queued it can't be. Audited. */
export async function cancelCampaign(actor: AdminActor, id: string, ipHash: string | null = null): Promise<{ campaign: CampaignDetailDto }> {
  return withTx(async (tx) => {
    const r = await load(tx, id, true)
    if (r.status !== "scheduled")
      throw conflict(r.status === "draft" ? "This push isn't scheduled." : r.status === "cancelled" ? "This push is already cancelled." : "This push is already queued for shoppers, so it can't be cancelled. The 1-a-day and 3-a-week caps still apply to it.")
    const now = new Date()
    const [row] = await tx.update(promoCampaigns).set({ status: "cancelled", cancelledAt: now, updatedAt: now, updatedBy: actor.userId, updatedByName: actor.name }).where(eq(promoCampaigns.id, id)).returning()
    await writeAudit({ actor: auditActor(actor), action: "campaign.cancelled", target: r.title, subjectType: SUBJECT, subjectId: id, ipHash, meta: { title: r.title, sendAt: iso(r.sendAt), confirmedCount: r.confirmedCount } })
    return { campaign: await detailOf(tx, row) }
  })
}

/* ---------- The tick ---------- */

/**
 * Queues scheduled campaigns whose time has come: the first step of the 5-minute promo tick
 * (index.ts › jobs.tick), so they go out in that same tick. One indexed query when nothing is due.
 * A campaign more than 24 hours overdue (Yard was down) is cancelled rather than sent a day late,
 * like the outbox's stale rule.
 */
export async function startDueCampaigns(now = new Date()): Promise<{ queued: number; missed: number }> {
  const d = await db()
  const due = await d
    .select({ id: promoCampaigns.id })
    .from(promoCampaigns)
    .where(and(eq(promoCampaigns.status, "scheduled"), lte(promoCampaigns.sendAt, now)))
    .orderBy(asc(promoCampaigns.sendAt))
    .limit(10)
  const out = { queued: 0, missed: 0 }
  for (const c of due) {
    await withTx(async (tx) => {
      const r = await load(tx, c.id, true)
      if (r.status !== "scheduled" || !r.sendAt || r.sendAt > now) return
      if (now.getTime() - r.sendAt.getTime() > STALE_AFTER_MS) {
        await tx.update(promoCampaigns).set({ status: "cancelled", cancelledAt: now, updatedAt: now }).where(eq(promoCampaigns.id, r.id))
        await writeAudit({ actor: SYSTEM, action: "campaign.missed", target: r.title, subjectType: SUBJECT, subjectId: r.id, meta: { sendAt: iso(r.sendAt) } })
        out.missed++
        return
      }
      const ids = await audienceIds(audienceOf(r))
      const row = await queueCampaign(tx, r, r.sendAt, ids, now)
      await writeAudit({ actor: SYSTEM, action: "campaign.queued", target: r.title, subjectType: SUBJECT, subjectId: r.id, meta: { audience: r.audience, city: r.city, count: ids.length, queued: row.queuedCount } })
      out.queued++
    })
  }
  if (out.queued || out.missed) log.info(`[yard] promos: campaigns queued ${out.queued}, missed ${out.missed}`)
  return out
}

/**
 * Marks sending campaigns `sent` once none of their rows is waiting (every one sent or skipped) and
 * copies the numbers onto the campaign: the last step of the promo tick. One indexed query when
 * nothing is sending.
 */
export async function finishCampaigns(now = new Date()): Promise<number> {
  const d = await db()
  const sending = await d.select({ id: promoCampaigns.id }).from(promoCampaigns).where(eq(promoCampaigns.status, "sending")).orderBy(asc(promoCampaigns.queuedAt)).limit(50)
  if (!sending.length) return 0
  const live = await liveCounts(d, sending.map((s) => s.id))
  let finished = 0
  for (const c of sending) {
    if ((live.get(c.id)?.waiting ?? 0) > 0) continue
    await withTx(async (tx) => {
      const r = await load(tx, c.id, true)
      if (r.status !== "sending") return
      const n = (await liveCounts(tx, [r.id])).get(r.id) ?? none()
      if (n.waiting > 0) return
      await tx.update(promoCampaigns).set({ status: "sent", finishedAt: now, sentCount: n.sent, skippedCount: n.skipped, skippedReasons: n.skippedBy, updatedAt: now }).where(eq(promoCampaigns.id, r.id))
      await writeAudit({ actor: SYSTEM, action: "campaign.finished", target: r.title, subjectType: SUBJECT, subjectId: r.id, meta: { queued: r.queuedCount, sent: n.sent, skipped: n.skipped, skippedBy: n.skippedBy } })
      finished++
    })
  }
  return finished
}
