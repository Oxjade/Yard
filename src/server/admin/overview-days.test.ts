import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { dayKeys, salesByDay } from "./overview-days"

/* The Control Center overview's day helpers (overview-days.ts): the 30 UTC days its series cover,
 * and paid sales per day and currency (salesDaily). */

describe("dayKeys", () => {
  it("lists consecutive UTC days from the start, oldest first", () => {
    const keys = dayKeys(new Date("2026-11-04T00:00:00Z"), 30)
    assert.equal(keys.length, 30)
    assert.equal(keys[0], "2026-11-04")
    assert.equal(keys[29], "2026-12-03")
    assert.equal(new Set(keys).size, 30)
    assert.deepEqual(keys.slice(25, 29), ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"])
  })

  it("crosses a year end and a leap day without skipping or repeating a day", () => {
    assert.deepEqual(dayKeys(new Date("2027-12-30T00:00:00Z"), 4), ["2027-12-30", "2027-12-31", "2028-01-01", "2028-01-02"])
    assert.deepEqual(dayKeys(new Date("2028-02-27T00:00:00Z"), 4), ["2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01"])
  })
})

describe("salesByDay", () => {
  const days = dayKeys(new Date("2026-11-04T00:00:00Z"), 30)

  it("keeps one entry per day and currency, oldest day first, then by currency, as numbers", () => {
    const out = salesByDay(
      [
        { day: "2026-12-03", currency: "NGN", minor: "1250" },
        { day: "2026-11-04", currency: "NGN", minor: 300 },
        { day: "2026-12-03", currency: "GHS", minor: BigInt(700) },
        { day: "2026-12-02", currency: "NGN", minor: 400 },
      ],
      days,
    )
    assert.deepEqual(out, [
      { day: "2026-11-04", currency: "NGN", minor: 300 },
      { day: "2026-12-02", currency: "NGN", minor: 400 },
      { day: "2026-12-03", currency: "GHS", minor: 700 },
      { day: "2026-12-03", currency: "NGN", minor: 1250 },
    ])
    for (const e of out) assert.equal(typeof e.minor, "number")
  })

  it("leaves out days outside the window and has no entry for a day without sales", () => {
    const out = salesByDay(
      [
        { day: "2026-11-03", currency: "NGN", minor: 5000 },
        { day: "2026-12-04", currency: "NGN", minor: 9000 },
        { day: "2026-11-20", currency: "NGN", minor: 100 },
      ],
      days,
    )
    assert.deepEqual(out, [{ day: "2026-11-20", currency: "NGN", minor: 100 }])
    assert.deepEqual(salesByDay([], days), [])
  })

  it("sums a repeated day and currency into one entry", () => {
    assert.deepEqual(
      salesByDay(
        [
          { day: "2026-11-20", currency: "NGN", minor: 100 },
          { day: "2026-11-20", currency: "NGN", minor: "250" },
        ],
        days,
      ),
      [{ day: "2026-11-20", currency: "NGN", minor: 350 }],
    )
  })
})
