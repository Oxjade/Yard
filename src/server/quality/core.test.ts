import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { qualityBody } from "../../lib/api/contracts/quality"
import { QUALITY_KINDS, QUALITY_MAX_MS } from "../../lib/quality"
import { alertLevel, compareVersions, firstDayOf, groupKey, isBack, newestVersions, noWaits, readReport, typicalWait, waitStep, withRelease, withVersion, WAIT_STEPS, type ProblemFacts, type Versions } from "./core"

const read = (body: unknown, device: Parameters<typeof readReport>[1] = "phone") => readReport(qualityBody.parse(body), device)
const visit = (over: object = {}) => ({ path: "/products/boxy-tee", ms: 1200, seconds: 20, bad: [], ...over })
const problem = (over: object = {}) => ({ kind: "failed", path: "/products/boxy-tee", code: "http_500", api: "GET /api/cart", message: null, where: null, killed: false, ...over })

describe("what a report may hold", () => {
  it("rubbish is skipped, and what fits still counts", () => {
    for (const body of [null, 7, "x", [], {}, { visits: "x", problems: 7 }, { visits: null }]) assert.deepEqual(read(body), { app: null, visits: [], problems: [] }, JSON.stringify(body))
    const r = read({ visits: [null, 7, "x", [], {}, visit({ path: 7 }), visit({ path: "https://evil.example/" }), visit({ path: "//evil.example" }), visit()], problems: [null, {}, problem({ kind: "rant" }), problem({ kind: "server" }), problem({ path: null }), problem()] })
    assert.equal(r.visits.length, 1)
    assert.equal(r.problems.length, 1)
    const many = read({ visits: Array(50).fill(visit()), problems: Array(50).fill(problem()) })
    assert.deepEqual([many.visits.length, many.problems.length], [20, 20])
  })

  it("a visit went well when nothing went wrong and nobody waited over 4 seconds", () => {
    const well = (over: object, device?: "iphone_app") => read({ visits: [visit(over)] }, device).visits[0]
    assert.deepEqual(well({}), { screen: "product", well: true, leftEarly: false, bad: [], ms: 1200 })
    assert.equal(well({ ms: 4000 }).well, true)
    assert.deepEqual(well({ ms: 4001 }), { screen: "product", well: false, leftEarly: false, bad: ["slow"], ms: 4001 })
    assert.equal(well({ ms: null }).well, true)
    assert.deepEqual(well({ bad: ["failed", "failed", "slow"], ms: 9000 }).bad, ["failed", "slow"])
    assert.equal(well({ bad: ["something_new"] }).well, false, "a kind from a newer app still means it didn't go well")
    assert.deepEqual([well({ ms: -5 }).ms, well({ ms: "900" }).ms, well({ ms: 1e12 }).ms, well({ ms: NaN }).ms], [null, null, QUALITY_MAX_MS, null])
    assert.deepEqual([well({ seconds: 5 }).leftEarly, well({ seconds: 6 }).leftEarly, well({ seconds: undefined }).leftEarly], [true, false, false])
  })

  it("the Control Center's visits aren't counted, its problems are", () => {
    const r = read({ visits: [visit({ path: "/admin/likes" })], problems: [problem({ path: "/admin/likes" })] })
    assert.deepEqual([r.visits.length, r.problems[0].screen], [0, "admin_likes"])
  })

  it("only what belongs to a kind is kept with it", () => {
    const one = (over: object, device?: "iphone_app") => read({ problems: [problem(over)] }, device).problems[0]
    assert.deepEqual(one({ message: "secret", where: "a.ts:1" }), { kind: "failed", screen: "product", code: "http_500", api: "GET /api/cart", message: null, where: null, died: false })
    for (const code of ["http_404", "http_401", "offline", null, 500]) assert.equal(one({ code }), undefined, `failed ${code}`)
    for (const code of ["http_408", "http_429", "timeout", "network"]) assert.equal(one({ code }).code, code)
    for (const api of ["POST /api/quality", "POST /api/activity", "POST /api/funnel", "POST /api/signals", "GET /api/realtime/market"]) assert.equal(one({ api }), undefined, api)
    assert.equal(one({ api: "GET /api/orders/ord_9x2?as=shopper" }).api, "GET /api/orders/[id]")
    assert.equal(one({ kind: "slow", code: "very" }), undefined)
    assert.deepEqual([one({ kind: "slow", code: "screen" }).api, one({ kind: "slow", code: "request" }).api], [null, "GET /api/cart"])
    assert.deepEqual([one({ kind: "stuck", code: "x" }).code, one({ kind: "photo", code: "x" }).code], [null, null])
    const crash = one({ kind: "crash", code: "type_error", message: "No user ada@example.test at 08031234567", where: "src/lib/cart.ts:41\n/Users/ada/x y" })
    assert.deepEqual(crash, { kind: "crash", screen: "product", code: "type_error", api: null, message: "No user … at …", where: "src/lib/cart.ts:41", died: false })
    assert.equal(one({ kind: "crash", code: "0803_1234567" }).code, null)
  })

  it("some kinds, `app` and `killed` are the apps' or the website's alone", () => {
    const kinds = (device: "phone" | "android_app") => read({ app: "1.4.0 (12)", problems: ["error", "frozen", "crash"].map((kind) => problem({ kind, code: null, killed: true })) }, device)
    assert.deepEqual(kinds("phone").problems.map((p) => [p.kind, p.died]), [["error", false], ["crash", false]])
    assert.deepEqual(kinds("android_app").problems.map((p) => [p.kind, p.died]), [["frozen", true], ["crash", true]])
    assert.deepEqual([kinds("phone").app, kinds("android_app").app], [null, "1.4.0 (12)"])
    for (const app of ["1.4.0 (12) and a lot more", "<b>", "", " ", 7]) assert.equal(read({ app }, "iphone_app").app, null, String(app))
  })
})

describe("which reports are the same problem", () => {
  const facts: ProblemFacts = { kind: "crash", screen: "product", code: "type_error", api: null, message: "Cannot read …", where: "src/a.ts:1, src/b.ts:2" }
  it("the same kind, screen, code, api, message and first frame", () => {
    assert.equal(groupKey(facts), groupKey({ ...facts, where: "src/a.ts:1, src/other.ts:9" }))
    const others: Partial<ProblemFacts>[] = [{ kind: "error" }, { screen: "bag" }, { code: null }, { api: "GET /api/cart" }, { message: null }, { where: "src/b.ts:2" }]
    assert.equal(new Set([facts, ...others.map((o) => ({ ...facts, ...o }))].map(groupKey)).size, others.length + 1)
  })
  it("the same fault in the next release, and another fault in the same file", () => {
    const built = (where: string, message = "Cannot read properties of undefined (reading price)") => groupKey({ ...facts, where, message })
    assert.equal(built("0-gkyjtqxe_9r.js:1:2345"), built("1mnyjtqxe_9r2.js:3:99"))
    assert.notEqual(built("0-gkyjtqxe_9r.js:1:2345"), built("0-gkyjtqxe_9r.js:1:2345", "Cannot read properties of undefined (reading storeName)"))
  })
})

describe("fixed, and back again", () => {
  it("versions in order: the version first, then the build", () => {
    const order = ["2.0", "1.10.0 (3)", "1.9.9 (400)", "1.4.0 (12)", "1.4 (9)", "1.4.0", ""]
    assert.deepEqual([...order].reverse().sort((a, b) => compareVersions(b, a)), order)
    assert.equal(compareVersions("1.4 (12)", "1.4.0 (12)"), 0)
  })

  it("remembers the newest five of each app, and an app that didn't say", () => {
    let all = withVersion({}, "phone", null)
    assert.deepEqual(all, {})
    for (const v of ["1.0", "1.2", "1.1", "1.2", "1.3", "1.4", "1.5"]) all = withVersion(all, "iphone_app", v)
    all = withVersion(all, "android_app", null)
    assert.deepEqual(all, { iphone_app: ["1.5", "1.4", "1.3", "1.2", "1.1"], android_app: [] })
    assert.deepEqual(newestVersions(all), { iphone_app: "1.5", android_app: "" })
  })

  it("remembers the website's newest releases beside them", () => {
    let all: Versions = { iphone_app: ["1.4"] }
    for (const r of ["a", "b", "b", "a", "c"]) all = withRelease(all, r)
    assert.deepEqual(all, { iphone_app: ["1.4"], website: ["c", "a", "b"] })
  })

  it("the website after ten minutes, an app only in a newer version", () => {
    const at = new Date("2026-12-24T10:00:00Z")
    const fixed = { at, versions: { iphone_app: "1.4.0 (12)", android_app: "" } }
    const seen = (device: "phone" | "other" | "iphone_app" | "android_app", version: string | null, minutes: number) => isBack(fixed, [{ device, version, at: at.getTime() + minutes * 60_000 }])
    assert.deepEqual([seen("phone", null, 9), seen("phone", null, 10), seen("phone", null, 11), seen("other", null, 11)], [false, false, true, true])
    assert.deepEqual([seen("iphone_app", "1.4.0 (12)", 60), seen("iphone_app", "1.3", 60), seen("iphone_app", null, 60)], [false, false, false])
    assert.deepEqual([seen("iphone_app", "1.4.0 (13)", 60), seen("iphone_app", "1.5", 60), seen("iphone_app", "1.5", 5)], [true, true, false])
    assert.deepEqual([seen("android_app", "1.0", 60), seen("android_app", null, 60)], [true, false])
    assert.equal(isBack({ at, versions: {} }, [{ device: "iphone_app", version: "1.0", at: at.getTime() + 3_600_000 }]), true, "an app that never had it before")
  })
})

it("a period is whole days: yesterday and today, or 7 or 30 with today", () => {
  const at = Date.parse("2026-12-24T03:15:00Z")
  assert.deepEqual([1, 7, 30].map((days) => firstDayOf(days, at)), ["2026-12-23", "2026-12-18", "2026-11-25"])
})

describe("waits and alerts", () => {
  it("the typical wait is the one half of the visits stay under", () => {
    const counted = (...waits: number[]) => waits.reduce((all, ms) => ((all[waitStep(ms)]++), all), noWaits())
    assert.equal(typicalWait(noWaits()), null)
    assert.equal(typicalWait([]), null)
    const typical = typicalWait(counted(900, 950, 980, 990, 30_000))!
    assert.ok(typical > 750 && typical <= 1000, String(typical))
    assert.equal(waitStep(0), 0)
    assert.equal(waitStep(QUALITY_MAX_MS), WAIT_STEPS.length - 1)
    assert.ok(typicalWait(counted(QUALITY_MAX_MS))! <= QUALITY_MAX_MS)
  })

  it("a crash needs two people, slow screens and photos twenty, the rest five", () => {
    assert.deepEqual(QUALITY_KINDS.map((k) => [k, alertLevel(k)]), [["crash", 2], ["error", 5], ["failed", 5], ["slow", 20], ["frozen", 5], ["stuck", 5], ["photo", 20], ["server", 5]])
  })
})
