import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { askDue, type Asking } from "./settle-core"

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 29, 12)

/** The minutes after `since` at which a job that runs every minute asks. */
function minutes(kind: Asking["kind"], upTo: number, from = 0): number[] {
  let asked: number | null = null
  const out: number[] = []
  for (let m = from; m <= upTo; m++) {
    const now = T0 + m * MIN
    if (askDue({ kind, since: T0 }, asked, now)) {
      asked = now
      out.push(m)
    }
  }
  return out
}

describe("when Yard asks about a payment nobody confirmed", () => {
  it("an open page: from a minute on, every minute for 15 minutes, then every 5", () => {
    assert.deepEqual(minutes("open", 35), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 19, 24, 29, 34])
    assert.equal(askDue({ kind: "open", since: T0 }, null, T0 + 59_000), false)
    assert.equal(askDue({ kind: "open", since: T0 }, null, T0 + 60_000), true)
  })
  it("a run a few seconds early still counts, a second run at once doesn't", () => {
    assert.equal(askDue({ kind: "open", since: T0 }, T0 + 60_000, T0 + 115_000), true)
    assert.equal(askDue({ kind: "open", since: T0 }, T0 + 60_000, T0 + 61_000), false)
  })
  it("after a restart it asks at once", () => {
    assert.equal(askDue({ kind: "open", since: T0 }, null, T0 + 22 * MIN), true)
  })
  it("a checkout that ended unpaid: once an hour, for a day", () => {
    const at = minutes("closed", 3 * 24 * 60)
    assert.equal(at.length, 23)
    assert.deepEqual(at.slice(0, 2), [60, 120])
    assert.ok(at[at.length - 1] < 24 * 60)
  })
  it("held for review: once an hour, for three days", () => {
    assert.equal(minutes("review", 5 * 24 * 60).length, 71)
  })
})
