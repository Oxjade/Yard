/**
 * The offer strip: one thin line at the very top of the marketplace (and the apps' Home) that tells
 * people about a current special offer, e.g. "Your first 3 months on us. Start selling now". Admins
 * edit it in Admin › Push campaigns › Offer strip. The rules and words shared by the editor, the
 * server and `tsx --test`. Pure: no "server-only", no database.
 *
 * Every save is a new version (a new row, so a new id): a strip someone dismissed comes back after an
 * edit. Only the newest version counts: when it is off, or its end time has passed, no strip shows
 * (an older version never comes back on its own). It only displays words an admin typed: nothing
 * here changes prices, fees or commission.
 */
import type { ANNOUNCEMENT_AUDIENCES } from "./api/contracts/enums"
import { CONTROL_CHARS } from "./api/contracts/common"
import { SAME_ORIGIN_PATH } from "./api/contracts/notifications"

export type AnnouncementAudience = (typeof ANNOUNCEMENT_AUDIENCES)[number]

/* ---------- Limits ---------- */

export const ANNOUNCEMENT_LIMITS = { message: 120, linkLabel: 24, linkPath: 500 } as const

/* ---------- Shapes ---------- */

/** What an admin edits. */
export type AnnouncementFields = {
  enabled: boolean
  message: string
  linkLabel: string | null
  linkPath: string | null
  audience: AnnouncementAudience
  /** ISO 8601, or null for no end. */
  endsAt: string | null
}

/** One saved version (a row of `announcements`). `seq` orders versions: the highest is the newest. */
export type AnnouncementVersion = AnnouncementFields & { id: string; seq: number; createdAt: string; createdByName: string | null }

/** What GET /api/announcement returns for a live strip (contracts/announcement.ts › announcementDto). */
export type PublicAnnouncement = { id: string; message: string; linkLabel: string | null; linkPath: string | null; audience: AnnouncementAudience; endsAt: string | null }

/** What shoppers see of a version right now. */
export type AnnouncementState = "live" | "off" | "ended"

/* ---------- Words ---------- */

export const announcementAudienceMeta: Record<AnnouncementAudience, { label: string; body: string }> = {
  everyone: { label: "Everyone", body: "Shoppers and sellers, signed in or not." },
  non_sellers: { label: "People who don't sell yet", body: "Hidden for anyone signed in who owns or runs a brand on Yard." },
}

export const announcementStateMeta: Record<AnnouncementState, { label: string; tone: "success" | "muted" | "attention" }> = {
  live: { label: "Live", tone: "success" },
  off: { label: "Off", tone: "muted" },
  ended: { label: "Ended", tone: "attention" },
}

/** Placeholders in the editor: Yard's voice. The admin writes the real words. */
export const announcementHints = { message: "Your first 3 months on us.", linkLabel: "Start selling now", linkPath: "/sell" } as const

/**
 * The first strip, live once the migration that creates the table has run (drizzle/0053_offer_strip.sql
 * inserts the same row; announcement.test.ts checks the two agree).
 */
export const ANNOUNCEMENT_SEED: AnnouncementFields & { id: string } = {
  id: "ann_seed_first_3_months",
  enabled: true,
  message: "Your first 3 months on us.",
  linkLabel: "Start selling now",
  linkPath: "/sell",
  audience: "non_sellers",
  endsAt: null,
}

/* ---------- Rules ---------- */

const LINE_BREAKS = /[\r\n\t]/
const blankToNull = (s: string | null | undefined) => {
  const t = (s ?? "").trim()
  return t ? t : null
}

/** Trimmed; empty link words or path become null; a readable end time becomes ISO (an unreadable one is kept for announcementProblems to refuse). */
export function normalizeAnnouncement(f: AnnouncementFields): AnnouncementFields {
  const ends = f.endsAt ? Date.parse(f.endsAt) : NaN
  return {
    enabled: !!f.enabled,
    message: (f.message ?? "").trim(),
    linkLabel: blankToNull(f.linkLabel),
    linkPath: blankToNull(f.linkPath),
    audience: f.audience,
    endsAt: !f.endsAt ? null : Number.isFinite(ends) ? new Date(ends).toISOString() : f.endsAt,
  }
}

/**
 * What stops a (normalised) strip from being saved, by field. The server refuses with the same
 * messages (400), so the editor can show them under the fields before anything is sent. The end time
 * must be in the future only while the strip is on: turning off a strip that has ended is fine.
 */
export function announcementProblems(f: AnnouncementFields, now = Date.now()): Partial<Record<keyof AnnouncementFields, string>> {
  const L = ANNOUNCEMENT_LIMITS
  const p: Partial<Record<keyof AnnouncementFields, string>> = {}
  if (!f.message) p.message = "Write the offer."
  else if (f.message.length > L.message) p.message = `Keep it to ${L.message} characters.`
  else if (LINE_BREAKS.test(f.message) || CONTROL_CHARS.test(f.message)) p.message = "Keep it to one line."
  if (f.linkLabel != null) {
    if (f.linkLabel.length > L.linkLabel) p.linkLabel = `Keep the link words to ${L.linkLabel} characters.`
    else if (LINE_BREAKS.test(f.linkLabel) || CONTROL_CHARS.test(f.linkLabel)) p.linkLabel = "Keep it to one line."
  }
  if (f.linkPath != null && (f.linkPath.length > L.linkPath || !SAME_ORIGIN_PATH.test(f.linkPath))) p.linkPath = "Use a path on Yard that starts with /, like /sell."
  if (f.linkLabel && !f.linkPath && !p.linkPath) p.linkPath = "Add where the link goes, or clear the link words."
  if (f.linkPath && !f.linkLabel && !p.linkLabel) p.linkLabel = "Add the link words, or clear where it goes."
  if (f.endsAt) {
    const t = Date.parse(f.endsAt)
    if (!Number.isFinite(t)) p.endsAt = "Choose a real date and time."
    else if (f.enabled && t <= now) p.endsAt = "Choose a time in the future, or leave it empty."
  }
  return p
}

/** Whether two strips say and do the same (a save that changes nothing keeps the id, so nobody sees a dismissed strip again). */
export function sameAnnouncement(a: AnnouncementFields, b: AnnouncementFields): boolean {
  const at = (s: string | null) => (s ? Date.parse(s) : null)
  return a.enabled === b.enabled && a.message === b.message && a.linkLabel === b.linkLabel && a.linkPath === b.linkPath && a.audience === b.audience && at(a.endsAt) === at(b.endsAt)
}

/** "live" (on, no end or not ended yet), "ended" (on, its end time has passed) or "off". */
export function announcementState(v: Pick<AnnouncementFields, "enabled" | "endsAt">, now = Date.now()): AnnouncementState {
  if (!v.enabled) return "off"
  if (v.endsAt && !(Date.parse(v.endsAt) > now)) return "ended"
  return "live"
}

/** The newest version (highest seq), or null. */
export function newestVersion<T extends { seq: number }>(rows: readonly T[]): T | null {
  let best: T | null = null
  for (const r of rows) if (!best || r.seq > best.seq) best = r
  return best
}

/** The strip to show now: the newest version when it is live, else none (never an older one). */
export function pickActive<T extends AnnouncementVersion>(rows: readonly T[], now = Date.now()): T | null {
  const v = newestVersion(rows)
  return v && announcementState(v, now) === "live" ? v : null
}

export function toPublicAnnouncement(v: AnnouncementVersion): PublicAnnouncement {
  return { id: v.id, message: v.message, linkLabel: v.linkLabel, linkPath: v.linkPath, audience: v.audience, endsAt: v.endsAt }
}

/* ---------- Who sees it ---------- */

type SessionLike = {
  brand?: { role: string } | null
  shopper?: { brands?: readonly { role: string }[] } | null
}

const RUNS = new Set(["owner", "admin"])

/**
 * Whether the signed-in person already sells on Yard: a Studio session, or an account that owns or
 * runs a brand (an active membership as owner or admin, GET /api/session › shopper.brands). Yard
 * staff setting up a founding brand (role yard_setup) don't count.
 */
export function sellsOnYard(s: SessionLike): boolean {
  if (s.brand && RUNS.has(s.brand.role)) return true
  return !!s.shopper?.brands?.some((b) => RUNS.has(b.role))
}

/** Whether a strip for `audience` shows to someone (`seller` null while unknown: shown). */
export const showsTo = (audience: AnnouncementAudience, seller: boolean | null) => audience === "everyone" || seller !== true
