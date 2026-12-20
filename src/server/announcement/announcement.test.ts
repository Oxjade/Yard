import assert from "node:assert/strict"
import { after, before, describe, it } from "node:test"
import { sql } from "drizzle-orm"
import { announcementDto, announcementResponse, announcementSaveBody } from "../../lib/api/contracts/announcement"
import {
  ANNOUNCEMENT_SEED,
  announcementProblems,
  announcementState,
  normalizeAnnouncement,
  pickActive,
  sameAnnouncement,
  sellsOnYard,
  showsTo,
  toPublicAnnouncement,
  type AnnouncementFields,
  type AnnouncementVersion,
} from "../../lib/announcement"
import { testDb } from "../newsletter/test-db"
import { newestAnnouncement, saveVersion } from "./store"

/*
 * The offer strip. The rules (src/lib/announcement.ts) and the contract (contracts/announcement.ts)
 * are checked directly; the store runs on a throwaway PGlite database with every migration applied,
 * so the seed row the migration inserts and the table's checks are the real ones.
 */

const NOW = Date.parse("2027-01-10T12:00:00.000Z")
const HOUR = 3_600_000

const fields = (over: Partial<AnnouncementFields> = {}): AnnouncementFields => ({
  enabled: true,
  message: "Your first 3 months on us.",
  linkLabel: "Start selling now",
  linkPath: "/sell",
  audience: "non_sellers",
  endsAt: null,
  ...over,
})
const version = (seq: number, over: Partial<AnnouncementFields> = {}): AnnouncementVersion => ({ ...fields(over), id: `ann_${seq}`, seq, createdAt: new Date(NOW - (10 - seq) * HOUR).toISOString(), createdByName: "Kemi" })

describe("Offer strip: validation", () => {
  it("accepts the seed and a strip with no link", () => {
    assert.deepEqual(announcementProblems(normalizeAnnouncement(fields()), NOW), {})
    assert.deepEqual(announcementProblems(normalizeAnnouncement(fields({ linkLabel: "", linkPath: "  " })), NOW), {})
  })

  it("trims, and empty link words or path become null", () => {
    const n = normalizeAnnouncement(fields({ message: "  Free returns week.  ", linkLabel: " ", linkPath: "", endsAt: "2027-02-01T09:00:00+01:00" }))
    assert.equal(n.message, "Free returns week.")
    assert.equal(n.linkLabel, null)
    assert.equal(n.linkPath, null)
    assert.equal(n.endsAt, "2027-02-01T08:00:00.000Z")
  })

  it("the message is 1–120 characters on one line", () => {
    assert.equal(announcementProblems(normalizeAnnouncement(fields({ message: "   " })), NOW).message, "Write the offer.")
    assert.equal(announcementProblems(normalizeAnnouncement(fields({ message: "x".repeat(120) })), NOW).message, undefined)
    assert.equal(announcementProblems(normalizeAnnouncement(fields({ message: "x".repeat(121) })), NOW).message, "Keep it to 120 characters.")
    assert.equal(announcementProblems(normalizeAnnouncement(fields({ message: "Two\nlines" })), NOW).message, "Keep it to one line.")
  })

  it("link words are at most 24 characters", () => {
    assert.equal(announcementProblems(normalizeAnnouncement(fields({ linkLabel: "x".repeat(24) })), NOW).linkLabel, undefined)
    assert.match(announcementProblems(normalizeAnnouncement(fields({ linkLabel: "x".repeat(25) })), NOW).linkLabel ?? "", /24 characters/)
  })

  it("the link is a path on Yard: starts with /, never //, no scheme, no spaces", () => {
    for (const ok of ["/sell", "/sell?ref=strip", "/brands/lagos-static", "/"]) assert.equal(announcementProblems(normalizeAnnouncement(fields({ linkPath: ok })), NOW).linkPath, undefined, ok)
    for (const bad of ["sell", "//evil.example", "https://yardstore.space/sell", "/se ll", "/\\evil.example", "javascript:alert(1)"])
      assert.ok(announcementProblems(normalizeAnnouncement(fields({ linkPath: bad })), NOW).linkPath, bad)
  })

  it("link words and path come together or not at all", () => {
    assert.ok(announcementProblems(normalizeAnnouncement(fields({ linkPath: null })), NOW).linkPath)
    assert.ok(announcementProblems(normalizeAnnouncement(fields({ linkLabel: null })), NOW).linkLabel)
  })

  it("an end time is in the future while it's on, and any time once it's off", () => {
    const past = new Date(NOW - HOUR).toISOString()
    assert.equal(announcementProblems(normalizeAnnouncement(fields({ endsAt: new Date(NOW + HOUR).toISOString() })), NOW).endsAt, undefined)
    assert.ok(announcementProblems(normalizeAnnouncement(fields({ endsAt: past })), NOW).endsAt)
    assert.equal(announcementProblems(normalizeAnnouncement(fields({ enabled: false, endsAt: past })), NOW).endsAt, undefined)
    assert.equal(announcementProblems(normalizeAnnouncement(fields({ endsAt: "not a date" })), NOW).endsAt, "Choose a real date and time.")
  })

  it("a save that matches the newest version is the same strip", () => {
    assert.ok(sameAnnouncement(fields({ endsAt: "2027-02-01T08:00:00.000Z" }), fields({ endsAt: "2027-02-01T09:00:00+01:00" })))
    assert.ok(!sameAnnouncement(fields(), fields({ audience: "everyone" })))
    assert.ok(!sameAnnouncement(fields(), fields({ enabled: false })))
  })
})

describe("Offer strip: which strip shows", () => {
  it("the newest version wins, and an older one never comes back", () => {
    const rows = [version(1, { message: "Old offer" }), version(3, { message: "Newest" }), version(2, { message: "Middle" })]
    assert.equal(pickActive(rows, NOW)?.message, "Newest")
    // The newest is off: no strip, even though older versions are on.
    assert.equal(pickActive([...rows, version(4, { enabled: false })], NOW), null)
  })

  it("an ended strip doesn't show; a strip ending later does", () => {
    assert.equal(pickActive([version(1, { endsAt: new Date(NOW - 1).toISOString() })], NOW), null)
    assert.equal(pickActive([version(1, { endsAt: new Date(NOW).toISOString() })], NOW), null)
    assert.equal(pickActive([version(1, { endsAt: new Date(NOW + 60_000).toISOString() })], NOW)?.id, "ann_1")
    assert.equal(announcementState({ enabled: true, endsAt: new Date(NOW - 1).toISOString() }, NOW), "ended")
    assert.equal(announcementState({ enabled: false, endsAt: null }, NOW), "off")
    assert.equal(pickActive([], NOW), null)
  })

  it("non_sellers hides it for people who own or run a brand, never while it's unknown", () => {
    assert.equal(sellsOnYard({ shopper: { brands: [{ role: "owner" }] } }), true)
    assert.equal(sellsOnYard({ shopper: { brands: [{ role: "admin" }] } }), true)
    assert.equal(sellsOnYard({ shopper: { brands: [{ role: "viewer" }] } }), false)
    assert.equal(sellsOnYard({ shopper: { brands: [] } }), false)
    assert.equal(sellsOnYard({ brand: { role: "owner" }, shopper: null }), true)
    assert.equal(sellsOnYard({ brand: { role: "yard_setup" }, shopper: null }), false)
    assert.equal(showsTo("non_sellers", true), false)
    assert.equal(showsTo("non_sellers", false), true)
    assert.equal(showsTo("non_sellers", null), true)
    assert.equal(showsTo("everyone", true), true)
  })
})

describe("Offer strip: the contract", () => {
  it("the public shape is exactly the contract's", () => {
    const dto = toPublicAnnouncement(version(7, { endsAt: "2027-02-01T08:00:00.000Z" }))
    assert.deepEqual(Object.keys(dto).sort(), ["audience", "endsAt", "id", "linkLabel", "linkPath", "message"])
    assert.deepEqual(announcementDto.parse(dto), dto)
    assert.deepEqual(announcementResponse.parse({ announcement: null }), { announcement: null })
    assert.deepEqual(announcementResponse.parse({ announcement: dto }), { announcement: dto })
  })

  it("clients ignore fields they don't know", () => {
    const dto = toPublicAnnouncement(version(1))
    assert.deepEqual(announcementDto.parse({ ...dto, colour: "acid" }), dto)
  })

  it("refuses a link without words, a link off Yard and an audience it doesn't know", () => {
    const dto = toPublicAnnouncement(version(1))
    assert.equal(announcementDto.safeParse({ ...dto, linkLabel: null }).success, false)
    assert.equal(announcementDto.safeParse({ ...dto, linkPath: "//evil.example" }).success, false)
    assert.equal(announcementDto.safeParse({ ...dto, audience: "sellers" }).success, false)
  })

  it("the save body is strict", () => {
    const body = { ...fields(), expectedId: "ann_1" }
    assert.equal(announcementSaveBody.safeParse(body).success, true)
    assert.equal(announcementSaveBody.safeParse({ ...body, id: "ann_mine" }).success, false)
    assert.equal(announcementSaveBody.safeParse({ ...body, endsAt: "tomorrow" }).success, false)
  })
})

type Db = Awaited<ReturnType<typeof testDb>>
let t: Db
const by = { id: null, name: "Test admin" }

describe("Offer strip: the database", () => {
  before(async () => {
    t = await testDb()
  })
  after(() => t.close())

  it("the migration inserts the first strip, live", async () => {
    const v = await newestAnnouncement(t.ex)
    assert.ok(v)
    const { id, ...seed } = ANNOUNCEMENT_SEED
    assert.equal(v.id, id)
    assert.deepEqual({ enabled: v.enabled, message: v.message, linkLabel: v.linkLabel, linkPath: v.linkPath, audience: v.audience, endsAt: v.endsAt }, seed)
    assert.deepEqual(toPublicAnnouncement(pickActive([v], NOW)!), { id, message: "Your first 3 months on us.", linkLabel: "Start selling now", linkPath: "/sell", audience: "non_sellers", endsAt: null })
  })

  it("every save that changes something is a new version with a new id; the same save keeps it", async () => {
    const first = (await newestAnnouncement(t.ex))!
    const edited = await saveVersion(t.ex, { fields: normalizeAnnouncement(fields({ message: "Sell on Yard: your first 3 months on us." })), expectedId: first.id, id: "ann_edit_1", by })
    assert.equal(edited.kind, "saved")
    assert.equal(edited.kind === "saved" && edited.prev?.id, first.id)
    const now = (await newestAnnouncement(t.ex))!
    assert.equal(now.id, "ann_edit_1")
    assert.ok(now.seq > first.seq)
    assert.equal(now.createdByName, "Test admin")

    const again = await saveVersion(t.ex, { fields: normalizeAnnouncement(fields({ message: "  Sell on Yard: your first 3 months on us. " })), expectedId: now.id, id: "ann_edit_2", by })
    assert.equal(again.kind, "same")
    assert.equal((await newestAnnouncement(t.ex))!.id, "ann_edit_1")

    const off = await saveVersion(t.ex, { fields: normalizeAnnouncement(fields({ message: "Sell on Yard: your first 3 months on us.", enabled: false })), expectedId: now.id, id: "ann_off", by })
    assert.equal(off.kind, "saved")
    assert.equal(pickActive([(await newestAnnouncement(t.ex))!], NOW), null)
  })

  it("a save on top of an older version is refused and writes nothing", async () => {
    const stale = await saveVersion(t.ex, { fields: normalizeAnnouncement(fields({ message: "Mine" })), expectedId: ANNOUNCEMENT_SEED.id, id: "ann_stale", by })
    assert.equal(stale.kind, "stale")
    assert.equal((await newestAnnouncement(t.ex))!.id, "ann_off")
  })

  it("works inside a transaction (the advisory lock) and keeps the end time", async () => {
    const ends = new Date(Date.now() + 48 * HOUR).toISOString()
    const out = await t.d.transaction((tx) => saveVersion({ execute: (q) => tx.execute(q) }, { fields: normalizeAnnouncement(fields({ audience: "everyone", endsAt: ends, linkLabel: null, linkPath: null })), expectedId: "ann_off", id: "ann_tx", by }))
    assert.equal(out.kind, "saved")
    const v = (await newestAnnouncement(t.ex))!
    assert.equal(v.id, "ann_tx")
    assert.equal(v.endsAt, ends)
    assert.equal(v.linkPath, null)
    assert.equal(pickActive([v])?.id, "ann_tx")
  })

  it("the table refuses a link without words and a link off Yard", async () => {
    await assert.rejects(t.ex.execute(sql`insert into announcements (id, enabled, message, link_label, link_path) values ('ann_bad1', true, 'Hi', null, '/sell')`))
    await assert.rejects(t.ex.execute(sql`insert into announcements (id, enabled, message, link_label, link_path) values ('ann_bad2', true, 'Hi', 'Go', '//evil.example')`))
    await assert.rejects(t.ex.execute(sql`insert into announcements (id, enabled, message) values ('ann_bad3', true, '')`))
    await assert.rejects(t.ex.execute(sql`insert into announcements (id, enabled, message, audience) values ('ann_bad4', true, 'Hi', 'sellers')`))
  })
})
