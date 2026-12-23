/*
 * The list on Control Center › Feedback: a first page that refreshes on its own, with older pages
 * under it. Newest first, by `at` then `id`, the order the server's cursor follows.
 */

export type FeedRow = { id: string; at: string }
/** What the list holds, and the cursor for the page after it (null: that was everything). */
export type HeldFeed<T extends FeedRow> = { items: T[]; next: string | null }

/** Sort order: newest first. */
export const byNewest = (a: FeedRow, b: FeedRow) => (a.at === b.at ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.at < b.at ? 1 : -1)

/**
 * The list after its first page came again. The fresh page is right about the stretch it covers
 * (a row changed or gone since is changed or gone here); rows held from before that are older than
 * its last one stay, so what new feedback pushed off the first page isn't lost. When everything
 * fresh is newer than everything held there may be rows between the two, so the list starts again
 * from the fresh page and "Load more" brings the rest.
 */
export function refreshedFeed<T extends FeedRow>(held: HeldFeed<T> | null, page: { items: T[]; nextCursor: string | null }): HeldFeed<T> {
  const last = page.items.at(-1)
  if (!held || !last || !page.nextCursor || !held.items.length || byNewest(last, held.items[0]) < 0) return { items: page.items, next: page.nextCursor }
  const older = held.items.filter((r) => byNewest(last, r) < 0)
  return { items: [...page.items, ...older], next: older.length ? held.next : page.nextCursor }
}

/** The list with the page after it, or as it was when it changed while that page was on its way. */
export function withOlderPage<T extends FeedRow>(held: HeldFeed<T>, asked: string, page: { items: T[]; nextCursor: string | null }): HeldFeed<T> {
  return held.next === asked ? { items: [...held.items, ...page.items], next: page.nextCursor } : held
}
