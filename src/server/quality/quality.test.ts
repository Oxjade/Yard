import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * Faults and experience, end to end on the real "server-only" modules and routes: a child process
 * under the react-server condition with a throwaway database, as feedback/feedback.test.ts does.
 * The child runs the checks and reports each by name.
 */
const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.QUALITY_CHILD

const CHECKS = [
  "a report is counted in memory and written as sums, with nothing that names a person or a piece",
  "always 204, whatever was sent; too big or from another site is refused",
  "bots count nowhere; admins' and demo accounts' visits don't, their problems do",
  "a visit the app died in counts once, as one that broke",
  "the same problem is one problem on any device, and a person counts once",
  "limits: a person, an address, everyone, and what waits in memory",
  "new problems a day, with room kept for the server's own",
  "what couldn't be written is written later, once; two flushes at a time are one after the other",
  "an unexpected 500 and a page that didn't render join in, and never throw",
  "a failed request shows what the server said about it",
  "marked fixed, open again, and who may",
  "back again after ten minutes, in an app only in a newer version",
  "alerts at two, five and twenty people, once each, and not to everyone",
  "five alerts a day, then one that says how many more",
  "the badge counts open problems admins were told about",
  "the report: figures, order, periods and places",
  "a score per screen, its main reason and the typical wait",
  "the CSV is safe to open and holds both lists",
  "old sums and problems go, and at most 1,000 people are kept per problem",
  "a browser that has no cookie yet is nobody, so a first visit is never two people",
  "a problem that waits long for the database is asked about the day's limits once",
] as const
type Check = (typeof CHECKS)[number]

if (!CHILD) {
  describe("faults and experience on the real modules", () => {
    let dir: string
    let out: Record<string, string | null> = {}
    before(() => {
      dir = mkdtempSync(path.join(tmpdir(), "yard-quality-"))
      const text = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
        env: { ...process.env, QUALITY_CHILD: "run", YARD_TRUSTED_PROXY_HOPS: "1", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "", YARD_DEPLOYMENT_ID: "3f2c1ab90d12" },
        encoding: "utf8",
        timeout: 240_000,
        maxBuffer: 16 * 1024 * 1024,
      })
      out = JSON.parse(text.trim().split("\n").at(-1)!)
    })
    after(() => rmSync(dir, { recursive: true, force: true }))
    for (const name of CHECKS) it(name, () => assert.equal(name in out ? out[name] : "the check never ran", null))
  })
} else {
  const MIN = 60_000
  const DAY = 86_400_000
  const ORIGIN = "http://localhost:3000"
  const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
  const PHONE = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36"
  const IPHONE = { "user-agent": "Yard/12 CFNetwork/1568.100.1 Darwin/24.0.0" }

  async function run() {
    // The checks flush when they mean to: the 15-second one would take what they are counting.
    const { yard } = await import("../state")
    yard.schedulers = true
    const { db } = await import("../db")
    const { and, eq, inArray, sql } = await import("drizzle-orm")
    const { adminMembers, auditLog, notifications, qualityProblemDays: PD, qualityProblemPeople: PP, qualityProblems: P, qualityVisits: V, rateLimitBuckets, users } = await import("../db/schema")
    const { createSession } = await import("../auth/session")
    const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external")
    const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external")
    const { createRequestStoreForAPI } = await import("next/dist/server/async-storage/request-store")
    const sendRoute = await import("../../app/api/quality/route")
    const reportRoute = await import("../../app/api/admin/quality/route")
    const statusRoute = await import("../../app/api/admin/quality/problems/[id]/route")
    const countsRoute = await import("../../app/api/admin/queues/counts/route")
    const instrumentation = await import("../../instrumentation")
    const { route } = await import("../http/route")
    const { flushQuality, openProblemCount, purgeQuality, qualityCsv } = await import("./index")
    const { addProblem, addVisit, MAX_PEOPLE, putBack, qualityState, recordServerFault, takeWaiting } = await import("./collect")
    const { NEW_A_DAY } = await import("./store")
    const { qualityReportDb } = await import("./report")
    const { qualityReportResult, qualityStatusResult } = await import("../../lib/api/contracts/quality")
    const { resetWindows } = await import("../security/rate-limit")
    const d = await db()
    const now = Date.now()

    const person = (id: string, over: object = {}) => d.insert(users).values({ id, kind: "shopper", name: `Name ${id}`, email: `${id}@example.test`, status: "active", demo: false, ...over } as never)
    for (const id of ["ada", "owner", "helper", "money"]) await person(id)
    await person("demo", { demo: true })
    await d.delete(adminMembers)
    await d.insert(adminMembers).values([{ userId: "owner", role: "owner" }, { userId: "helper", role: "support" }, { userId: "money", role: "finance" }] as never)

    /* ---------- Requests ---------- */
    type Jar = Map<string, string>
    const inRequest = <T,>(req: Request, fn: () => Promise<T>, onCookies?: (c: string[]) => void) =>
      workAsyncStorage.run({ route: "/api" } as never, () => workUnitAsyncStorage.run(createRequestStoreForAPI(req as never, new URL(req.url) as never, undefined as never, onCookies as never, undefined as never, undefined) as never, fn))
    const keep = (j: Jar) => (cs: string[]) => {
      for (const c of cs) {
        const [pair] = c.split(";")
        j.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1))
      }
    }
    const signIn = async (kind: "shopper" | "admin", userId: string, j: Jar = new Map()) => {
      await inRequest(new Request(`${ORIGIN}/x`, { method: "POST", headers: { origin: ORIGIN } }), () => createSession(kind as never, userId, null as never, {}), keep(j))
      return j
    }
    let ipN = 0
    const newIp = () => `198.51.${Math.floor(++ipN / 250) % 250}.${1 + (ipN % 250)}`
    type Handler = (req: never, ctx: never) => Promise<Response>
    async function call(j: Jar, method: string, url: string, handler: Handler, body?: unknown, o: { params?: Record<string, string>; ip?: string; headers?: Record<string, string> } = {}) {
      const headers: Record<string, string> = { origin: ORIGIN, "user-agent": DESKTOP, "x-forwarded-for": o.ip ?? newIp(), "x-yard-client": "2", ...(body === undefined ? {} : { "content-type": "application/json" }), ...o.headers }
      if (j.size) headers.cookie = [...j].map(([k, v]) => `${k}=${v}`).join("; ")
      const req = new Request(`${ORIGIN}${url}`, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) })
      return inRequest(req, () => handler(req as never, { params: Promise.resolve(o.params ?? {}) } as never), keep(j))
    }
    const send = (body: unknown, o: { j?: Jar; ip?: string; headers?: Record<string, string> } = {}) => call(o.j ?? new Map(), "POST", "/api/quality", sendRoute.POST as never, body, o)
    /** A browser that was here before: it has its cookie. An empty report brings one. */
    const known = async (j: Jar = new Map()) => {
      assert.equal((await send({}, { j })).status, 204)
      return j
    }
    const admin = (j: Jar, q = "") => call(j, "GET", `/api/admin/quality${q}`, reportRoute.GET as never)
    const mark = (j: Jar, id: string, body: unknown) => call(j, "POST", `/api/admin/quality/problems/${id}`, statusRoute.POST as never, body, { params: { id } })
    const badge = async (j: Jar) => (await (await call(j, "GET", "/api/admin/queues/counts", countsRoute.GET as never)).json()).experience

    const visit = (over: object = {}) => ({ path: "/products/boxy-tee", ms: 1200, seconds: 20, bad: [], ...over })
    const problem = (over: object = {}) => ({ kind: "failed", path: "/products/boxy-tee", code: "http_500", api: "GET /api/cart", message: null, where: null, killed: false, ...over })
    /** Straight into memory, for what a clock or a crowd decides. */
    const facts = (over: object = {}) => ({ kind: "failed" as const, screen: "product", code: "http_500", api: "GET /api/cart", message: null, where: null, ...over })
    const hits = (people: number, over: object = {}, from: object = {}, at = Date.now()) => {
      for (let i = 0; i < people; i++) assert.equal(addProblem(facts(over) as never, { device: "phone", version: null, person: `person_${i}`, address: null, ...from } as never, at), true)
    }
    const clear = async () => {
      takeWaiting()
      await d.delete(P)
      await d.delete(V)
      await d.delete(notifications)
      await d.delete(rateLimitBuckets)
      resetWindows("")
      Object.assign(qualityState(), { reports: 0, alertsDue: false })
    }
    const problems = () => d.select().from(P).orderBy(P.firstAt, P.id)
    const only = async () => {
      const all = await problems()
      assert.equal(all.length, 1, JSON.stringify(all.map((p) => [p.kind, p.api, p.message])))
      return all[0]
    }
    const report = (days = 7, from: "all" | "web" | "iphone_app" | "android_app" = "all", at = new Date()) => qualityReportDb(d as never, { days, from }, undefined, at)

    const owner = await signIn("admin", "owner")
    const helper = await signIn("admin", "helper")
    const money = await signIn("admin", "money")

    const out: Record<string, string | null> = {}
    const check = async (name: Check, fn: () => Promise<void>) => {
      try {
        await clear()
        await fn()
        out[name] = null
      } catch (e) {
        out[name] = String((e as Error)?.stack ?? e).slice(0, 1500)
      }
    }

    await check(CHECKS[0], async () => {
      const j: Jar = await known(await signIn("shopper", "ada"))
      const crash = problem({ kind: "crash", code: "type_error", api: null, message: 'No price for "Boxy tee" of ada@example.test, call 0803 123 4567', where: "src/lib/cart.ts:41" })
      const r = await send({ app: "9.9", visits: [visit(), visit({ path: "/brands/lagos-loom", ms: 6000, bad: ["failed"] })], problems: [problem({ api: "GET /api/orders/ord_9x2?as=shopper" }), crash] }, { j, headers: { "user-agent": PHONE } })
      assert.equal(r.status, 204)
      assert.ok([...j.keys()].some((k) => k.includes("yard_anon")), "a cookie of its own, made here")
      assert.equal((await d.select().from(V)).length + (await problems()).length, 0, "nothing written by the request")
      await flushQuality()
      const sums = await d.select().from(V).orderBy(V.screen)
      assert.deepEqual(sums.map((s) => [s.day, s.screen, s.device, s.visits, s.well, s.failed, s.slow]), [[new Date().toISOString().slice(0, 10), "brand", "phone", 1, 0, 1, 1], [new Date().toISOString().slice(0, 10), "product", "phone", 1, 1, 0, 0]])
      // Written again: added to the same rows, step by step.
      await send({ visits: [visit({ ms: 300 })] }, { j, headers: { "user-agent": PHONE } })
      await flushQuality()
      const [again] = await d.select().from(V).where(eq(V.screen, "product"))
      assert.deepEqual([again.visits, again.well, again.waits.reduce((a, b) => a + b, 0), again.waits[1], again.waits[4]], [2, 2, 2, 1, 1])

      const all = await problems()
      assert.deepEqual(all.map((p) => [p.kind, p.screen, p.code, p.api, p.message, p.frames]).sort(), [["crash", "product", "type_error", null, "No price for … of … call …", "src/lib/cart.ts:41"], ["failed", "product", "http_500", "GET /api/orders/[id]", null, null]])
      const people = await d.select().from(PP)
      assert.equal(new Set(people.map((p) => p.person)).size, 1)
      // Only where words could be kept: a time ("…:09.912Z") or a hash can hold any of these by chance.
      const MADE_HERE = { id: /^qp_[\w-]+$/, problemId: /^qp_[\w-]+$/, groupKey: /^[0-9a-f]{32}$/, person: /^[0-9a-f]{20}$/ } as Record<string, RegExp>
      const wordsOf = (row: object) => Object.entries(row).filter(([column, v]) => !(v instanceof Date) && !MADE_HERE[column]?.test(String(v)))
      const stored = JSON.stringify([sums, all, people, await d.select().from(PD)].map((rows) => rows.map(wordsOf)))
      assert.ok(stored.includes("No price for … of … call …") && stored.includes("GET /api/orders/[id]"), "what is kept is in what is searched")
      for (const never of ["ada", "boxy", "loom", "0803", "anon_", "198.51", "ord_9x2", "9.9"]) assert.ok(!stored.includes(never), never)
    })

    await check(CHECKS[1], async () => {
      for (const body of [{}, [], 7, "null", { visits: "x" }, { problems: [{ kind: "x" }] }, { app: { a: 1 }, visits: [visit({ path: 7 })] }]) assert.equal((await send(body)).status, 204, JSON.stringify(body))
      assert.equal((await call(new Map(), "POST", "/api/quality", sendRoute.POST as never, JSON.stringify({ visits: [visit()] }), { headers: { "content-type": "text/plain;charset=UTF-8" } })).status, 204, "a beacon")
      assert.equal((await send({ visits: Array(20).fill(visit({ path: `/${"x".repeat(600)}` })) })).status, 413)
      assert.equal((await send({ visits: [visit()] }, { headers: { origin: "https://evil.example" } })).status, 403)
      await flushQuality()
      assert.deepEqual((await d.select().from(V)).map((v) => v.visits), [1])
    })

    await check(CHECKS[2], async () => {
      const both = { visits: [visit()], problems: [problem()] }
      await send(both, { headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" } })
      await send(both, { headers: { "user-agent": "" } })
      assert.equal(qualityState().problems.size, 0)
      await send(both, { j: await known(await signIn("admin", "owner")) })
      await send(both, { j: await known(await signIn("shopper", "demo")) })
      assert.deepEqual([qualityState().visits.size, [...qualityState().problems.values()][0].people.size], [0, 2])
      await send({ visits: [visit({ path: "/admin/likes" })], problems: [problem({ path: "/admin/likes" })] })
      assert.deepEqual([qualityState().visits.size, qualityState().problems.size], [0, 2])
      await send(both, { j: await signIn("shopper", "ada") })
      assert.equal(qualityState().visits.size, 1)
    })

    await check(CHECKS[3], async () => {
      const died = { app: "1.4.0 (12)", visits: [visit()], problems: [problem({ kind: "crash", code: "sigabrt", where: "BagView.load", killed: true })] }
      await send(died, { headers: IPHONE })
      await send(died, { headers: {} }) // A website can't say so.
      await send({ ...died, visits: [] }, { headers: IPHONE, j: await signIn("shopper", "demo") })
      await flushQuality()
      const sums = await d.select().from(V).orderBy(V.device)
      assert.deepEqual(sums.map((s) => [s.device, s.visits, s.well, s.crash, s.leftEarly]), [["desktop", 1, 1, 0, 0], ["iphone_app", 2, 1, 1, 0]])
      const row = (await report(7, "iphone_app")).screens[0]
      assert.deepEqual([row.visits, row.score, row.reason], [2, 50, "Broke for 1 in 2 visits"])
    })

    await check(CHECKS[4], async () => {
      const j = await known()
      const crash = (where: string, property = "price") => ({ problems: [problem({ kind: "crash", code: null, message: `Cannot read properties of undefined (reading '${property}')`, where })] })
      await send(crash("https://yard.ng/_next/static/chunks/0-gkyjtqxe_9r.js:1:2345"), { j })
      await send(crash("https://yard.ng/_next/static/chunks/1mnyjtqxe_9r2.js:1:99"), { j, headers: { "user-agent": PHONE } })
      await flushQuality()
      await send(crash("https://yard.ng/_next/static/chunks/2-gkyjtqxe_9r.js:1:7"), { j })
      await send(crash("https://yard.ng/_next/static/chunks/2-gkyjtqxe_9r.js:1:7"), { j: await known() })
      await flushQuality()
      const p = await only()
      assert.deepEqual([p.times, p.message, p.frames], [4, "Cannot read properties of undefined (reading price)", "2-gkyjtqxe_9r.js:1:7"], "the newest place, to look there")
      assert.deepEqual((await d.select().from(PD).orderBy(PD.device)).map((x) => [x.device, x.times]), [["desktop", 3], ["phone", 1]])
      assert.equal((await d.select().from(PP)).length, 2)
      const [row] = (await report()).problems
      assert.deepEqual([row.title, row.people, row.times, row.chip, row.devices, row.versions], ["Product page broke on the website", 2, 4, "new", ["Phone", "Desktop"], ["Website 3f2c1ab90d12"]])
      // Another fault in the same file is another problem.
      await send(crash("https://yard.ng/_next/static/chunks/2-gkyjtqxe_9r.js:1:900", "storeName"), { j })
      await flushQuality()
      assert.deepEqual((await problems()).map((x) => x.times), [4, 1])
    })

    await check(CHECKS[5], async () => {
      // One person: 30 reports a minute.
      const j = await known()
      for (let i = 0; i < 35; i++) assert.equal((await send({ visits: [visit()] }, { j })).status, 204)
      const seen = () => [...qualityState().visits.values()].reduce((n, v) => n + v.visits, 0)
      assert.equal(seen(), 30)
      // 100 problems an hour, however few reports they come in.
      const k = await known()
      for (let i = 0; i < 6; i++) await send({ problems: Array(20).fill(problem({ code: "timeout" })) }, { j: k })
      assert.equal([...qualityState().problems.values()][0].days.values().next().value?.times, 100)
      // Without a cookie, one address makes ten new people a minute and no more. A phone company's address is
      // shared by many, so the first visits after that still count.
      const before = seen()
      const jars: Jar[] = Array.from({ length: 14 }, () => new Map())
      for (const jar of jars) await send({ visits: [visit()] }, { j: jar, ip: "203.0.113.9" })
      assert.deepEqual([seen() - before, jars.filter((jar) => jar.size).length], [14, 10])
      // Memory: 5,000 reports a minute in all, 4,500 of them from outside, and 1,000 different problems.
      await clear()
      let n = 0
      for (let i = 0; i < 6000; i++) if (addProblem(facts({ code: `made_up_${i % 950}` }), { device: "phone", version: null, person: `p${i}`, address: null }, now)) n++
      assert.deepEqual([n <= 4500, qualityState().problems.size], [true, 900])
      assert.equal(addProblem(facts({ kind: "server" }) as never, { device: "phone", version: null, person: null, address: null }, now), true, "the server's own still fit")
      assert.equal(addProblem(facts(), { device: "phone", version: null, person: null, address: null }, now + MIN), false, "and there is no room left for more kinds")
      assert.equal(qualityState().people <= 20_000, true)
    })

    await check(CHECKS[6], async () => {
      // One browser may add 20 new ones a day, and everyone outside 150 of the 200.
      for (let i = 0; i < 30; i++) hits(1, { code: `one_${i}` }, { person: "maker" })
      await flushQuality()
      assert.equal((await problems()).length, 20)
      for (let i = 0; i < 300; i++) hits(1, { code: `many_${i}` }, { person: `p${i}` })
      await flushQuality()
      assert.equal((await problems()).length, 150)
      for (let i = 0; i < 80; i++) hits(1, { kind: "server", code: `own_${i}` })
      await flushQuality()
      assert.equal((await problems()).length, NEW_A_DAY)
      // Known ones are still counted.
      const [known] = await problems()
      hits(3, { code: known.code })
      await flushQuality()
      assert.equal((await d.select().from(P).where(eq(P.id, known.id)))[0].times, known.times + 3)
    })

    await check(CHECKS[7], async () => {
      const away = (table: string, back = false) => d.execute(sql.raw(back ? `alter table ${table}_away rename to ${table}` : `alter table ${table} rename to ${table}_away`))
      const add = () => {
        addVisit({ screen: "bag", well: true, leftEarly: false, bad: [], ms: 100 }, "phone")
        hits(2)
      }
      add()
      await away("quality_problem_people")
      await flushQuality()
      assert.equal((await problems()).length, 0, "all of a problem or none of it")
      assert.equal((await d.select().from(V))[0].visits, 1, "the visits were written before that")
      add()
      await flushQuality()
      assert.equal(qualityState().people, 2)
      await away("quality_problem_people", true)
      await flushQuality()
      assert.deepEqual([(await only()).times, (await d.select().from(PP)).length, (await d.select().from(V))[0].visits], [4, 2, 2])
      add()
      const [a, b] = [flushQuality(), flushQuality()]
      add()
      await Promise.all([a, b, flushQuality()])
      assert.deepEqual([(await only()).times, (await d.select().from(V))[0].visits, qualityState().problems.size], [8, 4, 0])
      // Put back on top of what came in meanwhile, nothing is lost.
      add()
      const waiting = takeWaiting()
      add()
      putBack(waiting)
      await flushQuality()
      assert.deepEqual([(await only()).times, (await d.select().from(V))[0].visits], [12, 6])
    })

    await check(CHECKS[8], async () => {
      const boom = route({ auth: "public" }, async () => {
        throw new TypeError('Cannot price "Boxy tee" for ada@example.test')
      })
      const j: Jar = new Map()
      await send({ visits: [visit()] }, { j })
      assert.equal((await call(j, "GET", "/api/orders/ord_9x2?as=shopper", boom as never)).status, 500)
      await call(new Map(), "GET", "/api/orders/ord_7", boom as never, undefined, { headers: { "user-agent": "curl/8.0" } })
      const sent = { method: "GET", path: "/products/boxy-tee?_rsc=1", headers: { "user-agent": PHONE } }
      const old = process.env.NEXT_RUNTIME
      process.env.NEXT_RUNTIME = "nodejs"
      try {
        const context = { routerKind: "App Router", routePath: "/products/[slug]", routeType: "render", renderSource: "react-server-components" } as never
        // What the browser draws again by itself is nobody's fault: a page that was prepared with other switches, or code that needs a browser.
        const again = { ...(context as object), renderSource: "server-rendering" } as never
        await instrumentation.onRequestError(new Error("Couldn't find all resumable slots by key/index during replaying. The tree doesn't match so React will fallback to client rendering."), sent, again)
        await instrumentation.onRequestError(new ReferenceError("window is not defined"), sent, again)
        await instrumentation.onRequestError(new Error("The page broke (reading 'boxy')"), sent, context)
        await instrumentation.onRequestError(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/x" }), sent, context)
        // Next stops preparing a page in advance when something asks for the time.
        const { now } = Date
        Date.now = () => assert.fail("Date.now() while a page is prepared")
        try {
          await instrumentation.onRequestError("just text", { ...sent, path: "/bag" }, context)
        } finally {
          Date.now = now
        }
        // A made-up address with a value Postgres refuses is nobody's fault here either.
        await instrumentation.onRequestError(Object.assign(new Error("Failed query"), { cause: Object.assign(new Error("invalid byte sequence"), { code: "22021" }) }), { ...sent, path: "/brands/%00" }, context)
      } finally {
        process.env.NEXT_RUNTIME = old
      }
      const failed = Object.assign(new Error("Failed query: select * from users where email = $1\nparams: ada@example.test"), { query: "select …", params: ["ada@example.test"], cause: Object.assign(new Error("column does not exist"), { code: "42703" }) })
      recordServerFault(failed, { method: "POST", path: "/api/webhooks/paystack", headers: new Headers() })
      // Itself, odd methods, somebody who left, and rubbish: nothing, and no error either.
      const h = new Headers({ "user-agent": PHONE })
      recordServerFault(new Error("x"), { method: "POST", path: "/api/quality", headers: h })
      recordServerFault(new Error("x"), { method: "BREW", path: "/api/cart", headers: h })
      recordServerFault(Object.assign(new Error("aborted"), { code: "ECONNRESET" }), { method: "GET", path: "/bag", headers: h })
      recordServerFault(null, null as never)
      await flushQuality()
      const all = await problems()
      assert.deepEqual(all.map((p) => [p.kind, p.screen, p.api, p.code]).sort((a, b) => String(a).localeCompare(String(b))), [
        ["server", null, "GET /api/orders/[id]", "type_error"],
        ["server", null, "POST /api/webhooks/paystack", "pg_42703"],
        ["server", "bag", null, null],
        ["server", "product", null, null],
      ])
      assert.equal(all.find((p) => p.screen === "product")?.message, "The page broke (reading …)", "a word of the address goes")
      const order = all.find((p) => p.api === "GET /api/orders/[id]")!
      assert.equal(order.message, "Cannot price … for …")
      assert.match(order.frames ?? "", /^src\/server\/quality\/quality\.test\.ts:\d+$/)
      assert.equal(order.times, 1, "the bot's isn't there")
      assert.ok(!JSON.stringify(all).includes("example.test"))
      assert.deepEqual((await d.select().from(PP)).map((p) => p.problemId), [order.id], "the same person as on the pages")
      assert.deepEqual((await d.select().from(PD).where(eq(PD.device, "other"))).length, 1)
      const titles = (await report()).problems.map((p) => p.title).sort()
      assert.deepEqual(titles, ["Bag page failed on Yard's server", "Loading orders failed on Yard's server", "News from a payment or delivery company failed on Yard's server", "Product page failed on Yard's server"])
    })

    await check(CHECKS[9], async () => {
      hits(3, { api: "GET /api/orders/[id]" })
      hits(1, { api: "GET /api/cart" })
      hits(1, { kind: "server", screen: null, code: "pg_57014", api: "GET /api/orders/[id]", message: "Too slow", where: "src/server/orders/index.ts:9" }, { person: null })
      await flushQuality()
      const r = (await report()).problems
      const { id, ...reason } = r[0].reason!
      assert.equal(r.find((p) => p.kind === "server")?.id, id)
      assert.deepEqual([r[0].title, reason], ["Loading orders failed on the Product page", { code: "pg_57014", message: "Too slow", where: "src/server/orders/index.ts:9" }])
      assert.deepEqual(r.slice(1).map((p) => p.reason), [null, null])
    })

    await check(CHECKS[10], async () => {
      hits(1)
      await flushQuality()
      const { id } = await only()
      assert.equal((await mark(new Map(), id, { status: "fixed" })).status, 401)
      assert.equal((await mark(await signIn("shopper", "ada"), id, { status: "fixed" })).status, 401)
      assert.equal((await mark(helper, id, { status: "fixed" })).status, 403)
      assert.equal((await admin(helper)).status, 403)
      for (const body of [{}, { status: "gone" }, { status: "fixed", id: "x" }]) assert.equal((await mark(owner, id, body)).status, 400, JSON.stringify(body))
      assert.equal((await mark(owner, "qp_nope", { status: "fixed" })).status, 404)
      const audited = async () => (await d.select().from(auditLog).where(eq(auditLog.subjectId, id)).orderBy(auditLog.at, auditLog.id)).map((a) => [a.action, a.actorId, a.target])
      const first = qualityStatusResult.parse(await (await mark(owner, id, { status: "fixed" })).json())
      assert.deepEqual([first.status, first.fixedBy], ["fixed", "Name owner"])
      assert.deepEqual(await (await mark(money, id, { status: "fixed" })).json(), first, "twice is once")
      const [row] = (await report()).problems
      assert.deepEqual([row.status, row.fixedBy, row.fixedAt, row.chip], ["fixed", "Name owner", first.fixedAt, null])
      assert.deepEqual(await (await mark(money, id, { status: "open" })).json(), { id, status: "open", fixedAt: null, fixedBy: null })
      const title = "Opening the bag failed on the Product page"
      assert.deepEqual(await audited(), [["quality.problem_fixed", "owner", title], ["quality.problem_reopened", "money", title]])
    })

    await check(CHECKS[11], async () => {
      const app = { device: "iphone_app", version: "1.4.0 (12)" }
      hits(1, {}, app)
      await flushQuality()
      const { id } = await only()
      const fixed = Date.parse((await (await mark(owner, id, { status: "fixed" })).json()).fixedAt)
      const status = async () => (await only()).status
      hits(1, {}, {}, fixed + 9 * MIN)
      hits(1, {}, app, fixed + 60 * MIN)
      hits(1, {}, { ...app, version: "1.3" }, fixed + 60 * MIN)
      await flushQuality()
      assert.deepEqual([await status(), (await only()).times], ["fixed", 4], "counted, and still fixed")
      hits(1, {}, { ...app, version: "1.5.0 (1)" }, fixed + 61 * MIN)
      await flushQuality(new Date(fixed + 61 * MIN))
      const back = await only()
      assert.deepEqual([back.status, back.backAt?.getTime(), back.versions], ["open", fixed + 61 * MIN, { iphone_app: ["1.5.0 (1)", "1.4.0 (12)", "1.3"], website: ["3f2c1ab90d12"] }])
      const [row] = (await report(7, "all", new Date(fixed + 62 * MIN))).problems
      assert.deepEqual([row.chip, row.fixedBy, row.versions[0]], ["back", "Name owner", "iPhone app 1.5.0 (1)"])
      const told = await d.select().from(notifications).where(eq(notifications.eventKey, `quality:${id}`))
      assert.equal(told.length, 2, "one person is enough when it is back: the owner and finance hear it")
      assert.match(told[0].body, /it is back/)
      // The website: anyone after ten minutes. Fixed twice, back twice, told twice.
      const again = Date.parse((await (await mark(owner, id, { status: "fixed" })).json()).fixedAt)
      hits(1, {}, {}, again + 11 * MIN)
      await flushQuality(new Date(again + 11 * MIN))
      assert.deepEqual([(await only()).status, (await report()).problems[0].chip], ["open", "back"])
    })

    await check(CHECKS[12], async () => {
      const told = async () => (await d.select().from(notifications).orderBy(notifications.createdAt)).map((n) => [n.recipientId, n.title, n.body, n.href, n.category])
      hits(1, { kind: "crash", code: null, api: null })
      hits(4)
      hits(19, { kind: "photo", code: null, api: null })
      hits(19, { kind: "slow", code: "screen", api: null })
      await flushQuality()
      assert.deepEqual(await told(), [])
      hits(2, { kind: "crash", code: null, api: null })
      await flushQuality()
      const crash = (await told()).filter((t) => t[1] === "Product page broke on the website")
      assert.deepEqual(crash.map((t) => t[0]).sort(), ["money", "owner"], "not support: it can't open the page")
      assert.deepEqual(crash[0].slice(2), ["2 people ran into it in the last 24 hours. The details are in Experience.", "/admin/experience", "system_alert"])
      hits(5)
      hits(20, { kind: "photo", code: null, api: null })
      hits(20, { kind: "slow", code: "screen", api: null })
      await flushQuality()
      assert.deepEqual([...new Set((await told()).map((t) => t[1]))].sort(), ["A photo didn't load on the Product page", "Opening the bag failed on the Product page", "Product page broke on the website", "Product page took too long"])
      const n = (await told()).length
      hits(30)
      await flushQuality()
      assert.equal((await told()).length, n, "once")
      // Five people over more than a day are not five within 24 hours.
      const slow = facts({ code: "timeout" })
      for (let i = 0; i < 3; i++) addProblem(slow, { device: "phone", version: null, person: `old_${i}`, address: null }, now - 30 * 60 * MIN)
      for (let i = 0; i < 3; i++) addProblem(slow, { device: "phone", version: null, person: `new_${i}`, address: null })
      await flushQuality()
      assert.equal((await told()).length, n)
    })

    await check(CHECKS[13], async () => {
      const keys = async () => (await d.select().from(notifications).where(eq(notifications.recipientId, "owner"))).map((n) => [n.eventKey.startsWith("quality:more:") ? "more" : "one", n.title])
      for (let i = 0; i < 7; i++) hits(5, { code: `http_50${i}` })
      await flushQuality()
      assert.deepEqual((await keys()).filter(([k]) => k === "one").length, 5)
      assert.deepEqual((await keys()).filter(([k]) => k === "more"), [["more", "2 more problems today"]])
      for (let i = 0; i < 1; i++) hits(5, { code: "timeout" })
      await flushQuality()
      assert.equal((await keys()).filter(([k]) => k === "one").length, 5)
      assert.deepEqual((await keys()).filter(([k]) => k === "more"), [["more", "3 more problems today"]])
    })

    await check(CHECKS[14], async () => {
      hits(4)
      await flushQuality()
      assert.equal(await badge(owner), 0)
      hits(5)
      hits(2, { kind: "crash", code: null, api: null })
      await flushQuality()
      assert.deepEqual([await badge(owner), await badge(helper)], [2, undefined])
      const [first] = await problems()
      await mark(owner, first.id, { status: "fixed" })
      assert.equal(await openProblemCount(), 1)
      await mark(owner, first.id, { status: "open" })
      assert.equal(await openProblemCount(), 2)
      assert.equal(await openProblemCount(new Date(now + 31 * DAY)), 0, "what the page can't show any more isn't counted")
    })

    await check(CHECKS[15], async () => {
      hits(2, { code: "http_501" }, { device: "iphone_app", version: "1.4" })
      hits(9, { code: "http_502" })
      hits(3, { code: "http_503" }, { device: "android_app", version: null })
      hits(6, { code: "timeout" }, {}, now - 20 * DAY)
      addVisit({ screen: "bag", well: true, leftEarly: false, bad: [], ms: 100 }, "phone")
      addVisit({ screen: "bag", well: false, leftEarly: false, bad: ["slow"], ms: 5000 }, "iphone_app")
      addVisit({ screen: "bag", well: true, leftEarly: false, bad: [], ms: 100 }, "phone", now - 20 * DAY)
      await flushQuality()
      const fixed = (await problems()).find((p) => p.code === "http_502")!
      await mark(owner, fixed.id, { status: "fixed" })
      const res = await admin(owner)
      assert.equal(res.status, 200)
      const week = qualityReportResult.parse(await res.json())
      assert.deepEqual([week.days, week.from, week.problems.map((p) => p.code)], [7, "all", ["http_503", "http_501", "http_502"]], "open first, then most people")
      assert.deepEqual(week.figures, { visits: 2, score: 50, open: 2, slow: 1, slowShare: 50 })
      assert.equal(week.moreProblems, 0)
      const codes = async (q: string) => (await (await admin(money, q)).json()).problems.map((p: { code: string }) => p.code)
      assert.deepEqual(await codes("?days=30"), ["timeout", "http_503", "http_501", "http_502"])
      assert.deepEqual(await codes("?days=1&from=iphone_app"), ["http_501"])
      assert.deepEqual(await codes("?from=android_app"), ["http_503"])
      assert.deepEqual(await codes("?from=web"), ["http_502"])
      assert.deepEqual((await report(1, "web")).figures, { visits: 1, score: 100, open: 0, slow: 0, slowShare: 0 })
      for (const q of ["?days=2", "?days=x", "?from=apps", "?format=pdf"]) assert.equal((await admin(owner, q)).status, 400, q)
      const cut = await qualityReportDb(d as never, { days: 30, from: "all" }, 1)
      assert.deepEqual([cut.problems.length, cut.moreProblems, cut.figures.open], [1, 3, 3])
      const none = await report(1, "android_app")
      assert.deepEqual([none.figures, none.screens], [{ visits: 0, score: null, open: 1, slow: 0, slowShare: null }, []])
      // Whole days: yesterday and today, or 7 or 30 of them with today.
      await clear()
      for (const days of [0, 1, 2, 6, 7, 29, 30]) addVisit({ screen: "bag", well: true, leftEarly: false, bad: [], ms: 100 }, "phone", Date.now() - days * DAY)
      await flushQuality()
      const counted = []
      for (const days of [1, 7, 30]) counted.push((await report(days)).figures.visits)
      assert.deepEqual(counted, [2, 4, 6])
    })

    await check(CHECKS[16], async () => {
      const many = (n: number, over: object, device = "phone") => {
        for (let i = 0; i < n; i++) addVisit({ screen: "product", well: true, leftEarly: false, bad: [], ms: 900, ...over } as never, device as never)
      }
      many(74, {})
      many(20, { well: false, bad: ["slow"], ms: 5500 })
      many(6, { well: false, bad: ["failed"], ms: null, leftEarly: true })
      many(3, { screen: "home" }, "desktop")
      many(1, { screen: "gone_page" })
      await flushQuality()
      const { screens, figures } = await report()
      assert.deepEqual(screens.map((s) => [s.key, s.name, s.score]), [["product", "Product page", 74], ["home", "Home", 100]], "an address nobody named is no screen that works well")
      assert.deepEqual([figures.visits, figures.score], [103, 75])
      const { waitMs, ...product } = screens[0]
      assert.deepEqual(product, { key: "product", name: "Product page", visits: 100, score: 74, slow: 20, leftEarly: 6, reason: "Slow for 1 in 5 visits" })
      assert.ok(waitMs! > 750 && waitMs! <= 1000, String(waitMs))
    })

    await check(CHECKS[17], async () => {
      hits(2, { kind: "crash", code: null, api: null, message: "=1+1 <b>, broke", where: "@evil.js:1" }, { device: "iphone_app", version: "1.4 (2)" })
      addVisit({ screen: "bag", well: false, leftEarly: false, bad: ["photo"], ms: null }, "phone")
      await flushQuality()
      const res = await admin(owner, "?days=30&from=all&format=csv")
      assert.match(res.headers.get("content-type") ?? "", /text\/csv/)
      assert.match(res.headers.get("content-disposition") ?? "", /yard-experience-30-days-all\.csv/)
      const lines = (await res.text()).trim().split("\r\n")
      assert.equal(lines.length, 3)
      const width = lines[0].split(",").length
      assert.ok(lines[0].startsWith("section,name,status,people,times,"))
      assert.ok(lines[1].startsWith("problems,Product page broke on the iPhone app,open,2,2,"), lines[1])
      assert.ok(lines[1].includes(`,"'=1+1 <b>, broke",'@evil.js:1,`), lines[1])
      assert.equal(lines[2].split(",").length, width)
      assert.ok(lines[2].startsWith("screens,Bag page,,") && lines[2].endsWith(",1,0,0,0,,A photo didn't load for nearly every visit"), lines[2])
      assert.equal(qualityCsv(await report(1, "android_app")).trim().split("\r\n").length, 1)
    })

    await check(CHECKS[18], async () => {
      hits(1, { code: "http_501" }, {}, now - 91 * DAY)
      hits(1, { code: "http_502" }, { person: "long_ago" }, now - 95 * DAY)
      hits(1, { code: "http_502" }, {}, now - 80 * DAY)
      addVisit({ screen: "bag", well: true, leftEarly: false, bad: [], ms: 1 }, "phone", now - 402 * DAY)
      addVisit({ screen: "bag", well: true, leftEarly: false, bad: [], ms: 1 }, "phone", now - 399 * DAY)
      await flushQuality()
      assert.equal(await purgeQuality(), 2)
      assert.equal((await only()).code, "http_502")
      assert.deepEqual([(await d.select().from(PD)).length, (await d.select().from(PP)).length, (await d.select().from(V)).length], [1, 1, 1], "its old days and people go too")
      await clear()
      for (let i = 0; i < MAX_PEOPLE; i++) addProblem(facts(), { device: "phone", version: null, person: `a${i}`, address: null }, now - 5000 + i)
      await flushQuality()
      for (let i = 0; i < 40; i++) addProblem(facts(), { device: "phone", version: null, person: `b${i}`, address: null }, now + i)
      await flushQuality()
      const { id } = await only()
      const kept = await d.select().from(PP).where(and(eq(PP.problemId, id)))
      assert.equal(kept.length, MAX_PEOPLE)
      assert.equal(kept.filter((p) => p.person.startsWith("b")).length, 40, "the newest stay")
      assert.equal((await d.select().from(PP).where(inArray(PP.person, ["a0", "a39"]))).length, 0)
    })

    await check(CHECKS[19], async () => {
      const crash = { visits: [visit({ bad: ["crash"] })], problems: [problem({ kind: "crash", code: null, api: null, message: "x is not a function" })] }
      // Two reports leave at the same moment; each answer brings another cookie, and the browser keeps the last.
      const [first, last]: Jar[] = [new Map(), new Map()]
      await Promise.all([send(crash, { j: first }), send(crash, { j: last })])
      assert.ok(first.size && last.size && [...first.values()][0] !== [...last.values()][0])
      await send(crash, { j: last })
      await send(crash, { j: last })
      await flushQuality()
      const p = await only()
      assert.deepEqual([p.times, (await d.select().from(PP)).length, p.alertAt], [4, 1, null], "every time counts, one person, and nobody is told")
      assert.equal((await d.select().from(V))[0].visits, 4)
      await send(crash, { j: await known() })
      await flushQuality()
      assert.notEqual((await only()).alertAt, null, "a second person is two")
    })

    await check(CHECKS[20], async () => {
      const from = { person: "maker", address: "their_address" }
      hits(1, { code: "waited" }, from)
      await d.execute(sql.raw("alter table quality_problem_days rename to quality_problem_days_away"))
      for (let i = 0; i < 25; i++) await flushQuality()
      assert.equal(qualityState().problems.size, 1, "still waiting")
      await d.execute(sql.raw("alter table quality_problem_days_away rename to quality_problem_days"))
      await flushQuality()
      assert.equal((await only()).times, 1)
      for (let i = 0; i < 25; i++) hits(1, { code: `after_${i}` }, from)
      await flushQuality()
      assert.equal((await problems()).length, 20, "and it counted as one of their 20")
    })
    return out
  }

  ;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage
  import("next/dist/server/app-render/work-async-storage.external")
    .then(({ workAsyncStorage }) => workAsyncStorage.run({ route: "/api/quality", forceStatic: true } as never, run))
    .then(
      (r) => {
        process.stdout.write(`${JSON.stringify(r)}\n`)
        process.exit(0)
      },
      (e) => {
        process.stderr.write(`${String(e?.stack ?? e)}\n${e?.cause ? String(e.cause) : ""}`)
        process.exit(1)
      },
    )
}
