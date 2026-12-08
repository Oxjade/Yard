import { test } from "node:test"
import assert from "node:assert/strict"
import { betweenWords, matchesMode, parcelSummary, pickFor, setAllDelta, setAllOffered, setAllPicks, type PlanBrand, type PlanOption } from "./delivery-plan"

const opt = (key: string, amount: number, from?: string, to?: string, over: Partial<PlanOption> = {}): PlanOption => ({
  key,
  service: key.includes("express") ? "express" : "standard",
  available: true,
  price: { amount, currency: "NGN" },
  free: false,
  transit: [2, 4],
  estimate: from && to ? { arrivalFrom: from, arrivalTo: to } : undefined,
  ...over,
})
const pickup = (from?: string): PlanOption => ({ key: "pickup", service: "pickup", available: true, price: { amount: 0, currency: "NGN" }, free: true, transit: [0, 0], estimate: from ? { arrivalFrom: from, arrivalTo: from } : undefined })

const brand = (id: string, options: PlanOption[] | null, chosen: PlanOption | null, from: string | null = null): PlanBrand => ({ id, name: id.toUpperCase(), from, options, chosen })

test("cheapest picks the lowest price, a tie going to the faster", () => {
  const a = opt("c:gig:std", 300000, "2026-12-10", "2026-12-12")
  const b = opt("c:dhl:std", 300000, "2026-12-09", "2026-12-11")
  const c = opt("c:fez:express", 520000, "2026-12-09", "2026-12-09")
  assert.equal(pickFor([a, b, c], "cheapest")?.key, "c:dhl:std")
})

test("fastest picks the earliest arrival, a tie going to the cheaper", () => {
  const a = opt("standard", 200000, "2026-12-10", "2026-12-12")
  const b = opt("c:x:express", 700000, "2026-12-09", "2026-12-09")
  const c = opt("c:y:express", 600000, "2026-12-09", "2026-12-09")
  assert.equal(pickFor([a, b, c], "fastest")?.key, "c:y:express")
})

test("fastest falls back to transit days when an option has no estimate", () => {
  const a = opt("standard", 200000, undefined, undefined, { transit: [3, 5] })
  const b = opt("express", 500000, "2026-12-09", "2026-12-10", { transit: [1, 2] })
  assert.equal(pickFor([a, b], "fastest")?.key, "express")
})

test("never picks store pickup or an unavailable option; free counts as zero", () => {
  const off = opt("c:cheap:std", 100, "2026-12-09", "2026-12-09", { available: false })
  const free = opt("standard", 250000, "2026-12-11", "2026-12-14", { free: true })
  const exp = opt("express", 400000, "2026-12-09", "2026-12-10")
  assert.equal(pickFor([pickup("2026-12-08"), off, free, exp], "cheapest")?.key, "standard")
  assert.equal(pickFor([pickup("2026-12-08"), off, free, exp], "fastest")?.key, "express")
  assert.equal(pickFor([pickup()], "cheapest"), null)
  assert.equal(pickFor(null, "fastest"), null)
})

test("set-all is offered only when two brands have two parcel options each", () => {
  const two = [opt("standard", 1, "2026-12-10", "2026-12-12"), opt("express", 2, "2026-12-09", "2026-12-10")]
  assert.equal(setAllOffered([brand("a", two, two[0]), brand("b", two, two[0])]), true)
  assert.equal(setAllOffered([brand("a", two, two[0]), brand("b", [two[0], pickup()], two[0])]), false)
  assert.equal(setAllOffered([brand("a", two, two[0])]), false)
})

test("picks, match and the delivery difference", () => {
  const aStd = opt("standard", 200000, "2026-12-10", "2026-12-12")
  const aExp = opt("express", 450000, "2026-12-09", "2026-12-09")
  const bStd = opt("c:gig:std", 180000, "2026-12-11", "2026-12-15")
  const bExp = opt("c:gig:exp", 280000, "2026-12-10", "2026-12-11")
  const brands = [brand("a", [aStd, aExp, pickup()], aStd), brand("b", [bStd, bExp], bStd), brand("c", [pickup()], pickup())]
  assert.deepEqual(setAllPicks(brands, "fastest"), { a: "express", b: "c:gig:exp" })
  assert.equal(matchesMode(brands, "cheapest"), true)
  assert.equal(matchesMode(brands, "fastest"), false)
  assert.equal(setAllDelta(brands, "fastest"), 250000 + 100000)
  assert.equal(setAllDelta(brands, "cheapest"), 0)
  // One brand changed by hand: neither mode matches.
  const mixed = [brand("a", [aStd, aExp], aExp), brand("b", [bStd, bExp], bStd)]
  assert.equal(matchesMode(mixed, "cheapest"), false)
  assert.equal(matchesMode(mixed, "fastest"), false)
  // A brand on store pickup is not "cheapest" until set-all moves it to a parcel option.
  const onPickup = [brand("a", [aStd, aExp, pickup()], pickup()), brand("b", [bStd, bExp], bStd)]
  assert.equal(matchesMode(onPickup, "cheapest"), false)
  assert.equal(setAllDelta(onPickup, "cheapest"), 200000)
})

test("summary: range, order, first/last and ships-from", () => {
  const s = parcelSummary([
    brand("late", null, opt("standard", 1, "2026-12-10", "2026-12-12"), "Abuja"),
    brand("early", null, opt("express", 1, "2026-12-09", "2026-12-10"), "Lagos"),
    brand("mid", null, opt("standard", 1, "2026-12-09", "2026-12-11"), null),
  ])
  assert.equal(s.headline, "Everything arrives between Wed 9 and Sat 12 Dec")
  assert.deepEqual(
    s.rows.map((r) => [r.id, r.mark, r.from, r.words]),
    [
      ["early", "first", "Lagos", "arrives Wed 9 – Thu 10 Dec"],
      ["mid", null, null, "arrives Wed 9 – Fri 11 Dec"],
      ["late", "last", "Abuja", "arrives Thu 10 – Sat 12 Dec"],
    ],
  )
})

test("summary: unpriced brands, pickups and same-day arrivals", () => {
  const s = parcelSummary([brand("courier", null, null), brand("a", null, opt("standard", 1, "2026-12-10", "2026-12-12")), brand("shop", null, pickup("2026-12-09"))])
  assert.equal(s.headline, "Everything else arrives by Sat 12 Dec")
  assert.deepEqual(
    s.rows.map((r) => [r.id, r.kind, r.words, r.mark]),
    [
      ["a", "delivery", "arrives Thu 10 – Sat 12 Dec", null],
      ["shop", "pickup", "ready for pickup Wed 9 Dec", null],
      ["courier", "unpriced", "arrival shown once priced", null],
    ],
  )
  // Pickup is left out of the range; the same window twice marks nobody.
  const same = parcelSummary([brand("a", null, opt("standard", 1, "2026-12-10", "2026-12-10")), brand("b", null, opt("express", 1, "2026-12-10", "2026-12-10")), brand("p", null, pickup())])
  assert.equal(same.headline, "Deliveries arrive on Thu 10 Dec")
  assert.deepEqual(same.rows.map((r) => r.mark), [null, null, null])
  assert.equal(same.rows[2].words, "ready for pickup once packed")
  // Nothing known: no headline.
  assert.equal(parcelSummary([brand("x", null, null), brand("y", null, opt("standard", 1))]).headline, null)
})

test("between words follow formatRange's month and year split", () => {
  assert.equal(betweenWords("2026-12-09", "2026-12-12"), "Wed 9 and Sat 12 Dec")
  assert.equal(betweenWords("2026-11-30", "2026-12-02"), "Mon 30 Nov and Wed 2 Dec")
  assert.equal(betweenWords("2026-12-30", "2027-01-04"), "Wed 30 Dec 2026 and Mon 4 Jan 2027")
})
