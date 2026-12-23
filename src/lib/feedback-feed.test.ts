import assert from "node:assert/strict"
import { test } from "node:test"
import { byNewest, refreshedFeed, withOlderPage, type HeldFeed } from "./feedback-feed"

type Row = { id: string; at: string; note?: string }
/** Row n: the higher the number, the newer. */
const row = (n: number, note?: string): Row => ({ id: `fb_${String(n).padStart(3, "0")}`, at: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(), ...(note ? { note } : {}) })
const rows = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => row(from - i))
const cursor = (n: number) => `${row(n).at}|${row(n).id}`
const page = (from: number, to: number, more = true) => ({ items: rows(from, to), nextCursor: more ? cursor(to) : null })
const ids = (h: HeldFeed<Row>) => h.items.map((r) => Number(r.id.slice(3)))
const span = (from: number, to: number) => rows(from, to).map((r) => Number(r.id.slice(3)))

test("new feedback pushes rows off the first page, and the list keeps them", () => {
  const first = refreshedFeed<Row>(null, page(80, 51))
  const two = withOlderPage(first, first.next!, page(50, 21))
  assert.deepEqual(ids(two), span(80, 21))
  const fresh = refreshedFeed(two, page(84, 55))
  assert.deepEqual(ids(fresh), span(84, 21), "none missing, none twice, in order")
  assert.equal(fresh.next, cursor(21), "Load more goes on from the last row")
})

test("without Load more, the rows pushed off the first page stay too", () => {
  const fresh = refreshedFeed(refreshedFeed<Row>(null, page(80, 51)), page(82, 53))
  assert.deepEqual(ids(fresh), span(82, 51))
  assert.equal(fresh.next, cursor(51))
})

test("the fresh page is right about its own stretch", () => {
  const held = refreshedFeed<Row>(null, page(80, 51))
  const items = rows(80, 50).filter((r) => r.id !== "fb_070").map((r) => (r.id === "fb_060" ? { ...r, note: "changed" } : r))
  const fresh = refreshedFeed(held, { items, nextCursor: cursor(50) })
  assert.ok(!ids(fresh).includes(70), "read elsewhere: gone")
  assert.equal(fresh.items.find((r) => r.id === "fb_060")!.note, "changed")
  assert.equal(fresh.next, cursor(50))
})

test("a gap can't be hidden: more new rows than a page starts the list again", () => {
  const held = withOlderPage(refreshedFeed<Row>(null, page(80, 51)), cursor(51), page(50, 21))
  const fresh = refreshedFeed(held, page(140, 111))
  assert.deepEqual(ids(fresh), span(140, 111))
  assert.equal(fresh.next, cursor(111))
})

test("a first page that is everything is the whole list", () => {
  const held = refreshedFeed<Row>(null, page(40, 11))
  assert.deepEqual(refreshedFeed(held, { items: rows(12, 11), nextCursor: null }), { items: rows(12, 11), next: null })
  assert.deepEqual(refreshedFeed(held, { items: [], nextCursor: null }), { items: [], next: null })
})

test("an older page that comes back after the list started again is dropped", () => {
  const held = refreshedFeed<Row>(null, page(140, 111))
  assert.equal(withOlderPage(held, cursor(51), page(50, 21)), held)
})

test("two rows at the same moment have one order, by id as the server sorts them", () => {
  const at = row(1).at
  assert.deepEqual([{ id: "a", at }, { id: "c", at }, { id: "b", at }].sort(byNewest).map((r) => r.id), ["c", "b", "a"])
})
