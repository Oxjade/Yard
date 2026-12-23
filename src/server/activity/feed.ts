import "server-only"
import { and, eq, inArray } from "drizzle-orm"
import { db } from "../db"
import { hiddenPieces, personLikes, users } from "../db/schema"
import { yard } from "../state"
import { likesAt, type Likes } from "./likes"

/**
 * What one person's For You feed is ordered by, held still while they page through it. Likes change
 * with every piece they open, and the order of page 2 must be the one page 1 came from, so the
 * first time a person's seed is asked for, what is known about them then is kept (in memory, for an
 * hour after its last use) and every page of that seed uses it. A refresh sends a new seed and so
 * picks up what is new. Pieces hidden meanwhile are left out of the page itself, which moves nothing.
 */
export type FeedState = {
  likes: Likes | null
  /** Hidden when the feed began: left out of the order. */
  hidden: string[]
  /** The brands they follow. */
  follows: string[]
  /** They switched Personal picks off: the plain order, with their interests and follows as before. */
  off?: boolean
}

const TTL_MS = 3600_000
const MAX_FEEDS = 2000
type Held = { at: number; state: Promise<FeedState> }
const feeds = () => ((yard.slots ??= {}).activityFeeds ??= new Map<string, Held>()) as Map<string, Held>
const keyOf = (personId: string, seed: number | undefined) => `${personId}|${seed ?? "day"}`

/** Drops the feeds held for a person: they cleared their activity, or switched Personal picks. */
export function forgetFeeds(personId: string) {
  for (const k of feeds().keys()) if (k.startsWith(`${personId}|`)) feeds().delete(k)
}

export type FeedPerson = {
  /** The account's id, or the browser's anonymous id. */
  id: string
  account: boolean
  /** Signed out: when Yard gave the browser its id (ms). */
  since?: number
  /** One page and no more (the website's home): nothing is held. */
  once?: boolean
}

/**
 * The state behind one page of `person`'s feed. Without a seed (one order all day) a first page
 * always starts afresh; with one, the seed's own state is used from its first page to its last.
 */
export async function feedState(person: FeedPerson, seed: number | undefined, offset: number, loadFollows: () => Promise<string[]>, now = new Date()): Promise<FeedState> {
  if (person.once) return readState(person, loadFollows, now)
  const held = feeds()
  const key = keyOf(person.id, seed)
  const t = Date.now()
  const cur = held.get(key)
  if (cur && t - cur.at < TTL_MS && !(seed === undefined && offset === 0)) {
    // Re-inserted: the Map's order is oldest use first.
    held.delete(key)
    held.set(key, { at: t, state: cur.state })
    return cur.state
  }
  // A browser Yard has known for under an hour asking for a later page: its first page may have
  // come before it had an id at all, so that feed carries on in the plain order.
  const fresh = offset > 0 && person.since !== undefined && t - person.since < TTL_MS
  const state = fresh ? Promise.resolve({ likes: null, hidden: [], follows: [] }) : readState(person, loadFollows, now)
  held.set(key, { at: t, state })
  state.catch(() => held.delete(key))
  while (held.size > MAX_FEEDS) held.delete(held.keys().next().value as string)
  return state
}

async function readState(person: FeedPerson, loadFollows: () => Promise<string[]>, now: Date): Promise<FeedState> {
  const [saved, hidden, follows] = await Promise.all([likesOf([person.id], now), hiddenBy(person.id), loadFollows()])
  const s = saved.get(person.id)
  if (person.account && s?.off) return { likes: null, hidden: [], follows, off: true }
  return { likes: s?.likes ?? null, hidden, follows }
}

/** The stored likes of several people as they are worth now; `off` for an account that switched Personal picks off. */
export async function likesOf(personIds: string[], now = new Date()): Promise<Map<string, { likes: Likes | null; off: boolean }>> {
  if (!personIds.length) return new Map()
  const d = await db()
  const [rows, off] = await Promise.all([
    d.select({ id: personLikes.personId, likes: personLikes.likes }).from(personLikes).where(inArray(personLikes.personId, personIds)),
    d.select({ id: users.id }).from(users).where(and(inArray(users.id, personIds), eq(users.personalPicks, false))),
  ])
  const likes = new Map(rows.map((r) => [r.id, likesAt(r.likes, now)]))
  const offIds = new Set(off.map((r) => r.id))
  return new Map(personIds.map((id) => [id, { likes: offIds.has(id) ? null : (likes.get(id) ?? null), off: offIds.has(id) }]))
}

/** The pieces a person marked "Not for me". */
export async function hiddenBy(personId: string): Promise<string[]> {
  return (await (await db()).select({ id: hiddenPieces.productId }).from(hiddenPieces).where(eq(hiddenPieces.personId, personId))).map((r) => r.id)
}
