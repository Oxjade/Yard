import "server-only"
import type { AdminAnnouncementDto, AdminAnnouncementResponse, AnnouncementResponse, AnnouncementSaveBody, AnnouncementSaveResult } from "@/lib/api/contracts/announcement"
import { announcementProblems, announcementState, normalizeAnnouncement, toPublicAnnouncement, type AnnouncementFields, type AnnouncementVersion, type PublicAnnouncement } from "@/lib/announcement"
import { writeAudit, type AuditActor } from "../audit"
import type { AdminActor } from "../auth/dal"
import { invalidateMemo, memo } from "../cache"
import { afterCommit, db, withTx } from "../db"
import { badRequest, conflict } from "../http/errors"
import { newId } from "../ids"
import { log } from "../log"
import { newestAnnouncement, saveVersion, type Exec } from "./store"

/**
 * The offer strip (src/lib/announcement.ts, docs/APP.md › Offer strip): the one line at the very top
 * of the marketplace and the apps' Home. Read by GET /api/announcement and the marketplace shell;
 * written from Admin › Push campaigns › Offer strip (comms.newsletter, like the campaigns).
 *
 * Reads cost time, not traffic: the newest version is memoised in-process for 30 s and dropped on
 * every save, and the public route is cached by browsers and proxies for 60 s. Whether it is live
 * (on, not ended) is decided at each read, so a strip stops showing at its end time even inside the
 * memo. Every save that changes something adds a version (a new id) and writes one audit row with
 * the strip before and after; a save that changes nothing writes nothing and keeps the id.
 */

const MEMO = "announcement:newest"
const TTL = 30_000
const SUBJECT = "announcement"

const exec = async () => (await db()) as unknown as Exec
const auditActor = (a: AdminActor): AuditActor => ({ kind: "admin", id: a.userId, name: a.name, role: a.role })

const newest = () => memo(MEMO, TTL, async () => newestAnnouncement(await exec()))

/** The strip to show now, or null (off, ended or none). */
export async function activeAnnouncement(now = Date.now()): Promise<PublicAnnouncement | null> {
  const v = await newest()
  return v && announcementState(v, now) === "live" ? toPublicAnnouncement(v) : null
}

/** GET /api/announcement. */
export async function publicAnnouncement(): Promise<AnnouncementResponse> {
  return { announcement: await activeAnnouncement() }
}

/** The marketplace shell's read: never throws (no strip rather than a broken page). */
export async function shellAnnouncement(): Promise<PublicAnnouncement | null> {
  try {
    return await activeAnnouncement()
  } catch (e) {
    log.once("announcement-read", "warn", "[yard] offer strip: the read failed, so no strip is shown", e)
    return null
  }
}

function adminDto(v: AnnouncementVersion): AdminAnnouncementDto {
  return { id: v.id, enabled: v.enabled, message: v.message, linkLabel: v.linkLabel, linkPath: v.linkPath, audience: v.audience, endsAt: v.endsAt, state: announcementState(v), createdAt: v.createdAt, createdByName: v.createdByName }
}

/** GET /api/admin/announcement: the newest version, on or off, read past the memo. */
export async function adminAnnouncement(): Promise<AdminAnnouncementResponse> {
  const v = await newestAnnouncement(await exec())
  return { announcement: v ? adminDto(v) : null }
}

/** What the audit row keeps of a version (the words are public copy, never a person's). */
const snapshot = (f: AnnouncementFields) => ({ enabled: f.enabled, message: f.message, linkLabel: f.linkLabel, linkPath: f.linkPath, audience: f.audience, endsAt: f.endsAt })

function actionOf(prev: AnnouncementVersion | null, next: AnnouncementFields) {
  if (!next.enabled) return prev?.enabled ? "announcement.turned_off" : "announcement.updated"
  return prev?.enabled ? "announcement.updated" : "announcement.turned_on"
}

/**
 * PUT /api/admin/announcement: saves the strip as a new version. Refused with field messages (400)
 * by announcementProblems, and with 409 when another save landed since the editor loaded
 * `expectedId`. A save identical to the newest version changes nothing (`changed: false`).
 */
export async function saveAnnouncement(actor: AdminActor, body: AnnouncementSaveBody, ipHash: string | null): Promise<AnnouncementSaveResult> {
  const { expectedId, ...fields } = body
  const next = normalizeAnnouncement(fields)
  const problems = announcementProblems(next)
  if (Object.keys(problems).length) throw badRequest(problems as Record<string, string>, "Fix the highlighted fields first.")
  return withTx(async (tx) => {
    const out = await saveVersion(tx as unknown as Exec, { fields: next, expectedId, id: newId("ann"), by: { id: actor.userId, name: actor.name } })
    if (out.kind === "stale") throw conflict("Another admin changed the offer strip since you opened it. Reload to see their version, then make your change again.")
    if (out.kind === "same") return { announcement: adminDto(out.version), changed: false }
    const { prev, version: v } = out
    await writeAudit({
      actor: auditActor(actor),
      action: actionOf(prev, next),
      target: v.message,
      subjectType: SUBJECT,
      subjectId: v.id,
      ipHash,
      meta: { from: prev ? snapshot(prev) : null, to: snapshot(v), replaced: prev?.id ?? null },
    })
    afterCommit(() => invalidateMemo("announcement:"))
    return { announcement: adminDto(v), changed: true }
  })
}
