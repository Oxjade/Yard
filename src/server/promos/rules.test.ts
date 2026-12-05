import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { cartReminderCopy, chartsCopy, comeBackCopy, dropAnnouncedCopy, dropWhen, newFromFollowsCopy, savedLowStockCopy, weeklyPicksCopy } from "./copy"
import { byPriority, CAP_24H, CAP_7D, decide, inLocalWindow, inQuietHours, localDate, localIsoWeek, localParts, schedule, sendableAt, STALE_AFTER_MS, TRANSACTIONAL_GAP_MS, type DueRow, type UserState } from "./rules"

/*
 * The Offers & picks delivery rules (rules.ts) and copy (copy.ts), with no database: quiet hours on
 * the Lagos clock (UTC+1 all year) and the 08:00 rollover, scheduling, the stale skip, opt-in and
 * account checks, the 1-a-day and 3-a-week caps, the gap after another notification, priority, and
 * the copy builders. promos.test.ts covers the same rules end to end on a real database.
 */

const at = (iso: string) => new Date(iso)
const HOUR = 3_600_000

describe("promo clock (Africa/Lagos, UTC+1)", () => {
  it("reads Lagos wall-clock time", () => {
    const p = localParts(at("2026-12-04T17:30:00Z"))
    assert.deepEqual(p, { year: 2026, month: 12, day: 4, hour: 18, minute: 30, weekday: 5 })
    // 23:30 UTC on the 5th is already the 6th (a Sunday) in Lagos.
    assert.equal(localDate(at("2026-12-05T23:30:00Z")), "2026-12-06")
    assert.equal(localParts(at("2026-12-05T23:30:00Z")).weekday, 0)
  })

  it("keeps quiet hours from 22:00 to 08:00 Lagos, edges included and excluded exactly", () => {
    assert.equal(inQuietHours(at("2026-12-04T20:59:59Z")), false, "21:59:59 Lagos")
    assert.equal(inQuietHours(at("2026-12-04T21:00:00Z")), true, "22:00 Lagos")
    assert.equal(inQuietHours(at("2026-12-04T23:00:00Z")), true, "midnight Lagos")
    assert.equal(inQuietHours(at("2026-12-05T06:59:59Z")), true, "07:59:59 Lagos")
    assert.equal(inQuietHours(at("2026-12-05T07:00:00Z")), false, "08:00 Lagos")
    assert.equal(inQuietHours(at("2026-12-05T12:00:00Z")), false, "13:00 Lagos")
  })

  it("moves a night-time promo to 08:00 Lagos: the next morning before midnight, the same morning after", () => {
    // 21:59 Lagos: sendable now.
    assert.equal(sendableAt(at("2026-12-04T20:59:00Z")).toISOString(), "2026-12-04T20:59:00.000Z")
    // 22:00 and 23:30 Lagos: 08:00 the next day (07:00 UTC).
    assert.equal(sendableAt(at("2026-12-04T21:00:00Z")).toISOString(), "2026-12-05T07:00:00.000Z")
    assert.equal(sendableAt(at("2026-12-04T22:30:00Z")).toISOString(), "2026-12-05T07:00:00.000Z")
    // 00:30 Lagos (still the 4th in UTC): 08:00 that same Lagos morning, not a day later.
    assert.equal(sendableAt(at("2026-12-04T23:30:00Z")).toISOString(), "2026-12-05T07:00:00.000Z")
    // 07:59 Lagos: 08:00 a minute later. 08:00 Lagos: now.
    assert.equal(sendableAt(at("2026-12-05T06:59:00Z")).toISOString(), "2026-12-05T07:00:00.000Z")
    assert.equal(sendableAt(at("2026-12-05T07:00:00Z")).toISOString(), "2026-12-05T07:00:00.000Z")
    // Month and year rollover: 23:00 Lagos on 31 December waits for 08:00 on 1 January.
    assert.equal(sendableAt(at("2026-12-31T22:00:00Z")).toISOString(), "2027-01-01T07:00:00.000Z")
  })

  it("dates weekly keys by the Lagos ISO week", () => {
    assert.equal(localIsoWeek(at("2026-12-06T12:00:00Z")), "2026-W49", "Sunday")
    assert.equal(localIsoWeek(at("2026-12-06T22:59:59Z")), "2026-W49", "23:59 Sunday Lagos")
    assert.equal(localIsoWeek(at("2026-12-06T23:00:00Z")), "2026-W50", "00:00 Monday Lagos")
    assert.equal(localIsoWeek(at("2027-01-01T12:00:00Z")), "2026-W53", "1 Jan 2027 is in 2026's week 53")
    assert.equal(localIsoWeek(at("2027-01-04T12:00:00Z")), "2027-W01")
  })

  it("opens the daily jobs' windows on the Lagos clock", () => {
    // Friday 18:05 Lagos.
    assert.equal(inLocalWindow(at("2026-12-04T17:05:00Z"), 18, 21, 5), true)
    assert.equal(inLocalWindow(at("2026-12-04T17:05:00Z"), 18, 21), true)
    // 17:59 Lagos, and a Saturday.
    assert.equal(inLocalWindow(at("2026-12-04T16:59:00Z"), 18, 21), false)
    assert.equal(inLocalWindow(at("2026-12-05T17:05:00Z"), 18, 21, 5), false)
    // 21:00 Lagos is outside [18, 21).
    assert.equal(inLocalWindow(at("2026-12-04T20:00:00Z"), 18, 21), false)
  })
})

describe("scheduling a promo", () => {
  const now = at("2026-12-04T10:00:00Z") // 11:00 Lagos

  it("is due at once by day and stale 24 hours later", () => {
    const s = schedule(now)
    assert.equal(s.sendAfter.toISOString(), now.toISOString())
    assert.equal(s.expiresAt.getTime() - now.getTime(), STALE_AFTER_MS)
    assert.equal(STALE_AFTER_MS, 24 * HOUR)
  })

  it("keeps a later requested time (moved out of quiet hours) and counts staleness from it", () => {
    const s = schedule(now, at("2026-12-04T21:30:00Z")) // 22:30 Lagos
    assert.equal(s.sendAfter.toISOString(), "2026-12-05T07:00:00.000Z")
    assert.equal(s.expiresAt.toISOString(), "2026-12-05T21:30:00.000Z")
  })

  it("treats a requested time in the past as now", () => {
    assert.equal(schedule(now, at("2026-12-01T10:00:00Z")).sendAfter.toISOString(), now.toISOString())
  })
})

describe("deciding a due promo", () => {
  const now = at("2026-12-04T17:10:00Z") // Friday 18:10 Lagos
  const row: DueRow = { kind: "weekly_picks", createdAt: at("2026-12-04T17:05:00Z"), sendAfter: at("2026-12-04T17:05:00Z"), expiresAt: at("2026-12-05T17:05:00Z") }
  const user: UserState = { eligible: true, offersOn: true, sent24h: 0, sent7d: 0, lastNotificationAt: null }

  it("sends when every rule passes", () => {
    assert.deepEqual(decide(row, user, now), { do: "send" })
  })

  it("requires offers on (opt-in), checked again at send time", () => {
    assert.deepEqual(decide(row, { ...user, offersOn: false }, now), { do: "skip", reason: "opted_out" })
  })

  it("skips an account that may not get promos (suspended, erased)", () => {
    assert.deepEqual(decide(row, { ...user, eligible: false }, now), { do: "skip", reason: "account" })
  })

  it("caps at 1 per rolling 24 hours and 3 per rolling 7 days, skipping (never delaying) the one over", () => {
    assert.equal(CAP_24H, 1)
    assert.equal(CAP_7D, 3)
    assert.deepEqual(decide(row, { ...user, sent24h: 1, sent7d: 1 }, now), { do: "skip", reason: "cap_24h" })
    assert.deepEqual(decide(row, { ...user, sent24h: 0, sent7d: 3 }, now), { do: "skip", reason: "cap_7d" })
    assert.deepEqual(decide(row, { ...user, sent24h: 0, sent7d: 2 }, now), { do: "send" })
  })

  it("skips a promo still unsent 24 hours on, before anything else", () => {
    const stale = { ...row, expiresAt: now }
    assert.deepEqual(decide(stale, user, now), { do: "skip", reason: "stale" })
    assert.deepEqual(decide(stale, { ...user, offersOn: false, sent24h: 5 }, now), { do: "skip", reason: "stale" })
  })

  it("waits until sendAfter, and through quiet hours even when due", () => {
    assert.deepEqual(decide({ ...row, sendAfter: at("2026-12-04T17:20:00Z") }, user, now), { do: "wait" })
    const night = at("2026-12-04T21:30:00Z") // 22:30 Lagos
    assert.deepEqual(decide(row, user, night), { do: "wait" })
    assert.deepEqual(decide(row, user, at("2026-12-05T06:59:00Z")), { do: "wait" }, "07:59 Lagos")
    assert.deepEqual(decide(row, user, at("2026-12-05T07:00:00Z")), { do: "send" }, "08:00 Lagos")
  })

  it("never stacks on another notification from the last minute: waits, then sends", () => {
    assert.equal(TRANSACTIONAL_GAP_MS, 60_000)
    assert.deepEqual(decide(row, { ...user, lastNotificationAt: new Date(now.getTime() - 59_000) }, now), { do: "wait" })
    assert.deepEqual(decide(row, { ...user, lastNotificationAt: new Date(now.getTime() - 60_000) }, now), { do: "send" })
  })

  it("checks the caps before the gap, so an over-cap promo is skipped rather than kept waiting", () => {
    assert.deepEqual(decide(row, { ...user, sent24h: 1, lastNotificationAt: now }, now), { do: "skip", reason: "cap_24h" })
  })

  it("tries a shopper's due promos in priority order, oldest first within a kind", () => {
    const r = (kind: DueRow["kind"], minute: number) => ({ kind, createdAt: new Date(Date.UTC(2026, 11, 4, 17, minute)) })
    const sorted = byPriority([r("campaign", 0), r("come_back", 1), r("weekly_picks", 3), r("saved_low_stock", 4), r("weekly_picks", 2), r("drop_announced", 5)])
    assert.deepEqual(
      sorted.map((x) => `${x.kind}@${x.createdAt.getUTCMinutes()}`),
      ["saved_low_stock@4", "drop_announced@5", "weekly_picks@2", "weekly_picks@3", "come_back@1", "campaign@0"],
    )
  })
})

describe("promo copy", () => {
  const now = at("2026-12-02T10:00:00Z") // Wednesday

  it("says when a drop starts on the Lagos clock", () => {
    assert.equal(dropWhen(at("2026-12-04T18:00:00Z"), now), "Fri 7pm")
    assert.equal(dropWhen(at("2026-12-04T18:30:00Z"), now), "Fri 7:30pm")
    assert.equal(dropWhen(at("2026-12-03T11:00:00Z"), now), "Thu 12pm")
    assert.equal(dropWhen(at("2026-12-18T18:00:00Z"), now), "Fri 18 Dec, 7pm")
    assert.equal(dropAnnouncedCopy({ brand: "Ẹ̀kọ́ Thread", startsAt: at("2026-12-04T18:00:00Z"), now }).title, "Ẹ̀kọ́ Thread announced a drop: Fri 7pm")
  })

  it("builds each kind's title and body from counts and names", () => {
    assert.deepEqual(newFromFollowsCopy([{ name: "Lagos Loom", count: 3 }]), { title: "Lagos Loom added 3 new pieces", body: "Fresh from a brand you follow." })
    assert.equal(newFromFollowsCopy([{ name: "Lagos Loom", count: 1 }]).title, "Lagos Loom added 1 new piece")
    assert.equal(newFromFollowsCopy([{ name: "A", count: 2 }, { name: "B", count: 3 }]).title, "2 brands you follow added 5 new pieces")
    assert.deepEqual(savedLowStockCopy({ product: "Agbada Tee", brand: "Lagos Loom", available: 2 }), { title: "Only 2 left: Agbada Tee", body: "Lagos Loom. You saved this." })
    assert.deepEqual(cartReminderCopy({ pieces: 1, brands: ["Lagos Loom"] }), { title: "Still thinking? Your cart is waiting", body: "1 piece from Lagos Loom." })
    assert.equal(cartReminderCopy({ pieces: 4, brands: ["A", "B"] }).body, "4 pieces from 2 brands.")
    assert.equal(weeklyPicksCopy({ count: 7, city: "Lagos" }).title, "Fresh this week in Lagos: 7 new pieces for you")
    assert.equal(weeklyPicksCopy({ count: 7, city: null }).title, "Fresh this week: 7 new pieces for you")
    assert.equal(comeBackCopy({ count: 12 }).title, "12 new pieces since your last visit")
    assert.equal(chartsCopy({ brand: "Lagos Loom", rank: 2, city: "Lagos" }).title, "Lagos Loom is #2 on Lagos Charts this week")
  })

  it("cuts names to 80 characters and never prints an empty one", () => {
    const long = "x".repeat(200)
    assert.equal(savedLowStockCopy({ product: long, brand: "B", available: 1 }).title, `Only 1 left: ${"x".repeat(80)}`)
    assert.equal(newFromFollowsCopy([{ name: "  ", count: 2 }]).title, "A brand you follow added 2 new pieces")
  })
})
