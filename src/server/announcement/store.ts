import { sql, type SQL } from "drizzle-orm"
import { sameAnnouncement, type AnnouncementAudience, type AnnouncementFields, type AnnouncementVersion } from "../../lib/announcement"

/**
 * The offer strip's reads and writes on `announcements` (schema/announcements.ts). Plain Node (no
 * "server-only"): `tsx --test` runs it against PGlite with the real migrations
 * (announcement.test.ts). index.ts wraps it with the transaction, the audit row and the memo.
 */
export type Exec = { execute: (q: SQL) => Promise<unknown> }

const rows = <T>(r: unknown) => ((r as { rows?: T[] }).rows ?? (r as T[])) as T[]

type Raw = {
  id: string
  seq: number | string
  enabled: boolean
  message: string
  link_label: string | null
  link_path: string | null
  audience: string
  ends_at: Date | string | null
  created_at: Date | string
  created_by_name: string | null
}

const COLUMNS = sql.raw("id, seq, enabled, message, link_label, link_path, audience, ends_at, created_at, created_by_name")
const iso = (v: Date | string) => new Date(v).toISOString()

function fromRow(r: Raw): AnnouncementVersion {
  return {
    id: r.id,
    seq: Number(r.seq),
    enabled: !!r.enabled,
    message: r.message,
    linkLabel: r.link_label,
    linkPath: r.link_path,
    audience: r.audience as AnnouncementAudience,
    endsAt: r.ends_at == null ? null : iso(r.ends_at),
    createdAt: iso(r.created_at),
    createdByName: r.created_by_name,
  }
}

/** The newest version (on or off), or null when there is none. */
export async function newestAnnouncement(ex: Exec): Promise<AnnouncementVersion | null> {
  const [r] = rows<Raw>(await ex.execute(sql`select ${COLUMNS} from announcements order by seq desc limit 1`))
  return r ? fromRow(r) : null
}

/**
 * Holds saves to one at a time until the transaction ends (Postgres runs transactions side by side;
 * PGlite one at a time), so two admins saving from the same version can't both win.
 */
export async function lockAnnouncements(ex: Exec): Promise<void> {
  await ex.execute(sql`select pg_advisory_xact_lock(hashtext('yard:announcements'))`)
}

export type SaveOutcome =
  /** Another save landed since the editor loaded `expectedId`: nothing written. */
  | { kind: "stale"; newest: AnnouncementVersion | null }
  /** The same as the newest version: nothing written, the id stays. */
  | { kind: "same"; version: AnnouncementVersion }
  | { kind: "saved"; prev: AnnouncementVersion | null; version: AnnouncementVersion }

/**
 * One save, inside the caller's transaction: lock, compare with the newest version, then add a new
 * version with `id` (so the id changes on every save that changes something). `f` is already
 * normalised and checked (lib/announcement.ts).
 */
export async function saveVersion(ex: Exec, input: { fields: AnnouncementFields; expectedId: string | null; id: string; by: { id: string | null; name: string | null } }): Promise<SaveOutcome> {
  await lockAnnouncements(ex)
  const prev = await newestAnnouncement(ex)
  if ((prev?.id ?? null) !== input.expectedId) return { kind: "stale", newest: prev }
  if (prev && sameAnnouncement(prev, input.fields)) return { kind: "same", version: prev }
  return { kind: "saved", prev, version: await insertAnnouncement(ex, input.id, input.fields, input.by) }
}

/** Adds a version. `f` is already normalised and checked (lib/announcement.ts). */
export async function insertAnnouncement(ex: Exec, id: string, f: AnnouncementFields, by: { id: string | null; name: string | null }): Promise<AnnouncementVersion> {
  const [r] = rows<Raw>(
    await ex.execute(sql`
      insert into announcements (id, enabled, message, link_label, link_path, audience, ends_at, created_by, created_by_name)
      values (${id}, ${f.enabled}, ${f.message}, ${f.linkLabel}, ${f.linkPath}, ${f.audience}, ${f.endsAt}::timestamptz, ${by.id}, ${by.name})
      returning ${COLUMNS}`),
  )
  return fromRow(r)
}
