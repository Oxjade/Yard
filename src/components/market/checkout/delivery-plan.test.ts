import { test } from "node:test"
import assert from "node:assert/strict"
import {
  arrivesWords,
  betweenWords,
  currentTotals,
  expressDiffers,
  expressWords,
  orderChoice,
  orderOption,
  parcelRows,
  pickFor,
  standardDefaults,
  standardOnly,
  standardOnlyLine,
  type PlanBrand,
  type PlanOption,
} from "./delivery-plan"

const opt = (key: string, amount: number, from?: string, to?: string, over: Partial<PlanOption> = {}): PlanOption => ({
  key,
  service: key.includes("exp") ? "express" : "standard",
  available: true,
  price: { amount, currency: "NGN" },
  free: false,
  transit: [2, 4],
  estimate: from && to ? { arrivalFrom: from, arrivalTo: to } : undefined,
  ...over,
})
const pickup = (from?: string): PlanOption => ({ key: "pickup", service: "pickup", available: true, price: { amount: 0, currency: "NGN" }, free: true, transit: [0, 0], estimate: from ? { arrivalFrom: from, arrivalTo: from } : undefined })
const brand = (id: string, options: PlanOption[] | null, chosen: PlanOption | null, from: string | null = null): PlanBrand => ({ id, name: id, from, options, chosen })

// Three brands: A and B have a faster option, Kente House ships Standard only.
const aStd = opt("standard", 200000, "2026-12-10", "2026-12-12")
const aExp = opt("express", 450000, "2026-12-09", "2026-12-09")
const bStd = opt("c:gig:std", 180000, "2026-12-11", "2026-12-15", { courier: { name: "GIG Logistics" } })
const bExp = opt("c:gig:exp", 280000, "2026-12-10", "2026-12-11", { courier: { name: "GIG Logistics" } })
const kStd = opt("standard", 150000, "2026-12-10", "2026-12-14")
const three = (a: PlanOption | null, b: PlanOption | null, k: PlanOption | null) => [brand("A", [aStd, aExp, pickup()], a, "Lagos"), brand("B", [bStd, bExp], b, "Abuja"), brand("Kente House", [kStd, pickup()], k, "Accra")]

test("pick: cheapest ties go to the faster, fastest ties to the cheaper", () => {
  const x = opt("c:x:std", 300000, "2026-12-10", "2026-12-12")
  const y = opt("c:y:std", 300000, "2026-12-09", "2026-12-11")
  const z1 = opt("c:z:exp", 700000, "2026-12-09", "2026-12-09")
  const z2 = opt("c:w:exp", 600000, "2026-12-09", "2026-12-09")
  assert.equal(pickFor([x, y, z1], "cheapest")?.key, "c:y:std")
  assert.equal(pickFor([x, z1, z2], "fastest")?.key, "c:w:exp")
})

test("pick: never store pickup or an unavailable option; transit when undated; free is zero", () => {
  const off = opt("c:cheap:std", 100, "2026-12-09", "2026-12-09", { available: false })
  const free = opt("standard", 250000, undefined, undefined, { free: true, transit: [3, 5] })
  const exp = opt("express", 400000, undefined, undefined, { transit: [1, 2] })
  assert.equal(pickFor([pickup("2026-12-08"), off, free, exp], "cheapest")?.key, "standard")
  assert.equal(pickFor([pickup("2026-12-08"), off, free, exp], "fastest")?.key, "express")
  assert.equal(pickFor([pickup()], "cheapest"), null)
  assert.equal(pickFor(null, "fastest"), null)
})

test("order-level Standard and Express: totals, arrival, keys", () => {
  const brands = three(aStd, bStd, kStd)
  const s = orderOption(brands, "cheapest")
  assert.deepEqual(s.picks, { A: "standard", B: "c:gig:std", "Kente House": "standard" })
  assert.equal(s.total, 200000 + 180000 + 150000)
  assert.deepEqual(s.arrival, { from: "2026-12-10", to: "2026-12-15" })
  assert.equal(arrivesWords(s), "Everything arrives by Tue 15 Dec")
  const e = orderOption(brands, "fastest")
  assert.deepEqual(e.picks, { A: "express", B: "c:gig:exp", "Kente House": "standard" })
  assert.equal(e.total, 450000 + 280000 + 150000)
  assert.equal(arrivesWords(e), "Everything arrives by Mon 14 Dec")
  assert.equal(expressDiffers(brands), true)
  assert.deepEqual(standardOnly(brands), ["Kente House"])
  assert.equal(standardOnlyLine(["Kente House"]), "Kente House ships Standard only")
  assert.equal(standardOnlyLine(["A", "B"]), "2 brands ship Standard only")
  assert.equal(standardOnlyLine([]), null)
})

test("Express subtitle: whole order sooner, else the parcels it speeds up", () => {
  // Kente House (Standard only) arrives Mon 14, B's Standard Tue 15: Express gets everything there sooner.
  assert.equal(expressWords(three(aStd, bStd, kStd)), "Everything arrives by Mon 14 Dec")
  // A Standard-only brand arriving last: Express doesn't move the latest day.
  const slow = opt("standard", 150000, "2026-12-12", "2026-12-18")
  const brands = [brand("A", [aStd, aExp], aStd), brand("B", [bStd, bExp], bStd), brand("K", [slow], slow)]
  assert.equal(expressWords(brands), "2 parcels arrive sooner, by Fri 11 Dec")
  assert.equal(expressWords([brand("A", [aStd, aExp], aStd), brand("K", [slow], slow)]), "1 parcel arrives sooner, by Wed 9 Dec")
})

test("Express is not offered when no brand has a faster option", () => {
  const brands = [brand("A", [aStd, pickup()], aStd), brand("K", [kStd], kStd)]
  assert.equal(expressDiffers(brands), false)
  assert.equal(orderChoice(brands), "standard")
})

test("custom detection", () => {
  assert.equal(orderChoice(three(aStd, bStd, kStd)), "standard")
  assert.equal(orderChoice(three(aExp, bExp, kStd)), "express")
  assert.equal(orderChoice(three(aExp, bStd, kStd)), "custom")
  // Store pickup for one brand is a per-brand choice: Custom, with pickup left out of the arrival.
  const withPickup = three(aStd, bStd, pickup("2026-12-09"))
  assert.equal(orderChoice(withPickup), "custom")
  const c = currentTotals(withPickup)
  assert.equal(c.total, 380000)
  assert.equal(arrivesWords(c), "Deliveries arrive by Tue 15 Dec")
})

test("an unpriced brand makes totals a floor and the arrival partial", () => {
  const brands = [brand("A", [aStd, aExp], aStd), brand("B", [bStd, bExp], bStd), brand("C", null, null)]
  const s = orderOption(brands, "cheapest")
  assert.equal(s.partial, true)
  assert.equal(s.total, 380000)
  assert.equal(arrivesWords(s), "Priced parcels arrive by Tue 15 Dec")
  assert.equal(orderChoice(brands), "standard")
  assert.equal(arrivesWords(currentTotals([brand("C", null, null), brand("D", null, null)])), null)
})

test("Standard by default, never over the shopper's own choice", () => {
  // Today's default (the service "standard") is not the cheapest for A here: Standard sets it.
  const cheapExp = opt("express", 100000, "2026-12-09", "2026-12-10")
  const brands = [brand("A", [aStd, cheapExp], aStd), brand("B", [bStd, bExp], bStd)]
  assert.deepEqual(standardDefaults(brands, {}), { A: "express" })
  assert.deepEqual(standardDefaults(brands, { A: "standard" }), {})
  // A stored choice the quote no longer offers counts as none.
  assert.deepEqual(standardDefaults(brands, { A: "c:gone:std" }), { A: "express" })
  // Already on Standard: nothing to set; pickup-only brands are left alone.
  assert.deepEqual(standardDefaults([brand("A", [aStd, aExp], aStd), brand("P", [pickup()], pickup())], {}), {})
})

test("parcels: by arrival with ships-from, price, courier and first/last", () => {
  const rows = parcelRows(three(aStd, bStd, pickup("2026-12-09")).concat(brand("C", null, null)))
  assert.deepEqual(
    rows.map((r) => [r.id, r.from, r.words, r.price, r.via, r.mark]),
    [
      ["A", "Lagos", "arrives Thu 10 – Sat 12 Dec", 200000, null, null],
      ["B", "Abuja", "arrives Fri 11 – Tue 15 Dec", 180000, "GIG Logistics", null],
      ["Kente House", "Accra", "ready for pickup Wed 9 Dec", 0, null, null],
      ["C", null, "arrival shown once priced", null, null, null],
    ].map(([id, from, words, price, via]) => [id, from, words, price, via, id === "A" ? "first" : id === "B" ? "last" : null]),
  )
  // The same window twice marks nobody.
  const same = parcelRows([brand("x", null, opt("standard", 1, "2026-12-10", "2026-12-10")), brand("y", null, opt("express", 1, "2026-12-10", "2026-12-10"))])
  assert.deepEqual(same.map((r) => r.mark), [null, null])
})

test("between words follow formatRange's month and year split", () => {
  assert.equal(betweenWords("2026-12-09", "2026-12-12"), "Wed 9 and Sat 12 Dec")
  assert.equal(betweenWords("2026-11-30", "2026-12-02"), "Mon 30 Nov and Wed 2 Dec")
  assert.equal(betweenWords("2026-12-30", "2027-01-04"), "Wed 30 Dec 2026 and Mon 4 Jan 2027")
})
