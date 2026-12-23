import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * Feedback and "What shoppers like", end to end on the real "server-only" modules and routes: a
 * child process under the react-server condition with a throwaway database, as
 * activity/activity.test.ts does. The child runs the checks and reports each by name.
 */
const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.FEEDBACK_CHILD

const CHECKS = [
  "an order's answers are its shopper's own",
  "nothing to answer until the order is delivered",
  "an answer is saved whole, once per piece, and can be changed",
  "an answer closes after 30 days, and the question 90 days after delivery",
  "bodies that don't fit are refused",
  "love it and not for me count towards what they see, and a change replaces the last",
  "Personal picks off: the answer is kept, and nothing is learned from it",
  "feedback sent by a shopper, a brand and somebody signed out",
  "signed out: a bot gets the same answer and nothing is kept",
  "limits on feedback",
  "the Control Center list: newest first, by kind, read and unread, page by page",
  "names and emails only for the roles that see them in Support",
  "the brand can't read any of it",
  "the CSV is safe to open and holds the same rows",
  "what shoppers like: counts of people, by period and place",
  "rarely bought, not for me, and searches at least three people made",
  "production leaves the sample brands out, and people with Personal picks off always are",
  "a deleted account's feedback goes, and old rows after two years",
] as const
type Check = (typeof CHECKS)[number]

if (!CHILD) {
  describe("feedback on the real modules", () => {
    let dir: string
    let out: Record<string, string | null> = {}
    before(() => {
      dir = mkdtempSync(path.join(tmpdir(), "yard-feedback-"))
      const text = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
        env: { ...process.env, FEEDBACK_CHILD: "run", YARD_TRUSTED_PROXY_HOPS: "1", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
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
  const DAY = 86_400_000
  const ORIGIN = "http://localhost:3000"
  const WEB = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"

  async function run() {
    const { db, withTx } = await import("../db")
    const { and, asc, eq, inArray, sql } = await import("drizzle-orm")
    const { activityEvents: A, adminMembers, brandMembers, brands: B, feedback: F, orderGroups, orderRefs, personLikes, users } = await import("../db/schema")
    const { orderLines, orderStates } = await import("../db/schema/orders-v3")
    const { catalogCategories: C, catalogProducts: P, catalogVariants: V } = await import("../db/schema/catalog")
    const { createSession } = await import("../auth/session")
    const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external")
    const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external")
    const { createRequestStoreForAPI } = await import("next/dist/server/async-storage/request-store")
    const orderRoute = await import("../../app/api/orders/[id]/feedback/route")
    const sendRoute = await import("../../app/api/feedback/route")
    const listRoute = await import("../../app/api/admin/feedback/route")
    const readRoute = await import("../../app/api/admin/feedback/read/route")
    const likesRoute = await import("../../app/api/admin/likes/route")
    const feedback = await import("./index")
    const activity = await import("../activity")
    const { activityHooksIdle } = await import("../activity/hooks")
    const { likesReportDb, likesCsv } = await import("../activity/report")
    const { likesReportResult } = await import("../../lib/api/contracts/likes-report")
    const contracts = await import("../../lib/api/contracts/feedback")
    const { invalidateMemo } = await import("../cache")
    const { resetWindows } = await import("../security/rate-limit")
    const d = await db()
    const now = Date.now()

    /* ---------- The world ---------- */
    for (const slug of ["bags", "shoes"]) await d.insert(C).values({ slug, name: slug === "bags" ? "Bags" : "Shoes" }).onConflictDoNothing()
    for (const [id, name] of [["fb1", "Kora"], ["fb2", "=Sable, Lagos"]] as const) await d.insert(B).values({ id, handle: id, name, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["fashion"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    for (const [id, brandId, categorySlug] of [["p1", "fb1", "bags"], ["p2", "fb1", "shoes"], ["p3", "fb2", "bags"]] as const) {
      await d.insert(P).values({ id, brandId, slug: `${id}-slug`, title: `Piece ${id}`, categorySlug, tags: [], priceMinor: 2_000_000, currency: "NGN", status: "published", publishedAt: new Date(now - 40 * DAY) })
      await d.insert(V).values({ id: `${id}_m`, productId: id, brandId, sku: `${id}-m`, options: { Size: "M" }, onHand: 5 })
    }
    const person = (id: string, over: object = {}) => d.insert(users).values({ id, kind: "shopper", name: `Name ${id}`, email: `${id}@example.test`, status: "active", demo: false, ...over } as never)
    for (const id of ["ada", "bola", "chi", "quiet", "maker", "rival", "owner", "helper", "money"]) await person(id)
    await d.update(users).set({ personalPicks: false }).where(eq(users.id, "quiet"))
    await d.insert(brandMembers).values([{ id: "mm1", brandId: "fb1", userId: "maker", role: "owner" }, { id: "mm2", brandId: "fb2", userId: "rival", role: "owner" }] as never)
    await d.insert(adminMembers).values([{ userId: "owner", role: "owner" }, { userId: "helper", role: "support" }, { userId: "money", role: "finance" }] as never)
    const order = async (id: string, customerId: string, pieces: string[], deliveredDaysAgo: number | null, brandId = "fb1") => {
      const placedAt = new Date(now - ((deliveredDaysAgo ?? 0) + 5) * DAY)
      const status = deliveredDaysAgo === null ? "shipped" : "delivered"
      await d.insert(orderGroups).values({ id: `g_${id}`, customerId, reference: `G-${id}`, createdAt: placedAt } as never)
      await d.insert(orderRefs).values({ id, groupId: `g_${id}`, reference: `YD-${id}`, brandId, customerId, placedAt, status, currency: "NGN", subtotalMinor: 100, shippingMinor: 0, totalMinor: 100, items: pieces.map((p) => ({ productId: p, variantId: `${p}_m`, name: `Piece ${p}`, qty: 1, unitMinor: 100 })), shipToCountry: "NG", source: "seed", paid: true } as never)
      await d.insert(orderStates).values({ orderRefId: id, brandId, customerId, currency: "NGN", totalMinor: 100, paymentStatus: "paid", fulfilmentStatus: status, deliveredAt: deliveredDaysAgo === null ? null : new Date(now - deliveredDaysAgo * DAY) } as never)
      await d.insert(orderLines).values(pieces.map((p, position) => ({ id: `${id}_${p}`, orderRefId: id, variantId: `${p}_m`, productId: p, title: `Piece ${p}`, qty: 1, unitMinor: 100, currency: "NGN", position })))
    }

    /* ---------- Requests ---------- */
    type Jar = Map<string, string>
    const inRequest = <T,>(req: Request, fn: () => Promise<T>, onCookies?: (c: string[]) => void) =>
      workAsyncStorage.run({ route: "/api" } as never, () => workUnitAsyncStorage.run(createRequestStoreForAPI(req as never, new URL(req.url) as never, undefined as never, onCookies as never, undefined as never, undefined) as never, fn))
    const signIn = async (kind: "shopper" | "brand" | "admin", userId: string, brandId: string | null = null, j: Jar = new Map()) => {
      await inRequest(new Request(`${ORIGIN}/x`, { method: "POST", headers: { origin: ORIGIN } }), () => createSession(kind as never, userId, brandId as never, {}), (cs) => {
        for (const c of cs) {
          const [pair] = c.split(";")
          j.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1))
        }
      })
      return j
    }
    let ipN = 0
    type Handler = (req: never, ctx: never) => Promise<Response>
    async function call(j: Jar | null, method: string, url: string, handler: Handler, body?: unknown, o: { params?: Record<string, string>; ip?: string; headers?: Record<string, string> } = {}) {
      const headers: Record<string, string> = { origin: ORIGIN, "user-agent": WEB, "x-forwarded-for": o.ip ?? `198.51.100.${1 + (ipN++ % 250)}`, "x-yard-client": "2", ...(body === undefined ? {} : { "content-type": "application/json" }), ...o.headers }
      if (j?.size) headers.cookie = [...j].map(([k, v]) => `${k}=${v}`).join("; ")
      const req = new Request(`${ORIGIN}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }) as Request & { nextUrl?: URL }
      return inRequest(req, () => handler(req as never, { params: Promise.resolve(o.params ?? {}) } as never))
    }
    const read = async (j: Jar | null, id: string) => call(j, "GET", `/api/orders/${id}/feedback`, orderRoute.GET as never, undefined, { params: { id } })
    const answer = async (j: Jar | null, id: string, body: unknown) => call(j, "PUT", `/api/orders/${id}/feedback`, orderRoute.PUT as never, body, { params: { id } })
    const send = (j: Jar | null, body: unknown, o: { as?: string; ip?: string; headers?: Record<string, string> } = {}) => call(j, "POST", `/api/feedback${o.as ? `?as=${o.as}` : ""}`, sendRoute.POST as never, body, o)
    const list = (j: Jar | null, q = "") => call(j, "GET", `/api/admin/feedback${q}`, listRoute.GET as never)
    const idle = async () => {
      await activityHooksIdle()
      await activity.activityIdle()
    }
    const learned = async (userId: string) => (await d.select().from(A).where(and(eq(A.personId, userId), inArray(A.kind, ["loved", "disliked"]))).orderBy(asc(A.seq))).map((r) => `${r.kind}:${r.productId}`)

    const ada = await signIn("shopper", "ada")
    const bola = await signIn("shopper", "bola")
    const owner = await signIn("admin", "owner")
    const helper = await signIn("admin", "helper")
    const money = await signIn("admin", "money")
    const maker = await signIn("brand", "maker", "fb1")
    await order("o1", "ada", ["p1", "p2"], 2)
    await order("o2", "ada", ["p1"], null)
    await order("o3", "ada", ["p1"], 91)
    await order("o4", "bola", ["p1"], 1)
    await order("o5", "quiet", ["p1"], 1)

    const out: Record<string, string | null> = {}
    const check = async (name: Check, fn: () => Promise<void>) => {
      try {
        await fn()
        out[name] = null
      } catch (e) {
        out[name] = String((e as Error)?.stack ?? e).slice(0, 1500)
      }
    }

    await check(CHECKS[0], async () => {
      assert.equal((await read(null, "o1")).status, 401)
      assert.equal((await read(bola, "o1")).status, 404)
      assert.equal((await answer(bola, "o1", { lineId: "o1_p1", answer: "love" })).status, 404)
      assert.equal((await answer(ada, "o1", { lineId: "o4_p1", answer: "love" })).status, 404, "another order's line")
      assert.equal((await read(ada, "nope'--")).status, 404)
      assert.equal((await d.select().from(F)).length, 0)
    })

    await check(CHECKS[1], async () => {
      assert.deepEqual(await (await read(ada, "o2")).json(), { items: [] })
      const r = await answer(ada, "o2", { lineId: "o2_p1", answer: "love" })
      assert.equal(r.status, 422)
      assert.match((await r.json()).error.message, /delivered/)
    })

    await check(CHECKS[2], async () => {
      const first = contracts.orderFeedbackResult.parse(await (await read(ada, "o1")).json())
      assert.deepEqual(first.items.map((i) => [i.lineId, i.answer, i.canAnswer]), [["o1_p1", null, true], ["o1_p2", null, true]])
      const saved = await answer(ada, "o1", { lineId: "o1_p1", answer: "love", about: ["quality", "photos", "quality"], note: "  <b>Lovely</b>\nstitching  " })
      assert.equal(saved.status, 200)
      const { item } = contracts.orderFeedbackSaved.parse(await saved.json())
      assert.deepEqual({ ...item.answer, answeredAt: "" }, { answer: "love", about: ["quality", "photos"], note: "<b>Lovely</b>\nstitching", answeredAt: "" })
      assert.ok(Date.parse(item.until) > now + 29 * DAY && Date.parse(item.until) < now + 31 * DAY)
      // Whole each time: what is left out is emptied, and there is still one row.
      assert.deepEqual((await (await answer(ada, "o1", { lineId: "o1_p1", answer: "okay" })).json()).item.answer.about, [])
      const rows = await d.select().from(F)
      assert.deepEqual(rows.map((r) => [r.userId, r.brandId, r.orderRefId, r.productId, r.answer, r.message]), [["ada", "fb1", "o1", "p1", "okay", ""]])
      assert.deepEqual((await (await read(ada, "o1")).json()).items.map((i: { answer: { answer: string } | null }) => i.answer?.answer ?? null), ["okay", null])
      // Two taps at once are one row.
      await Promise.all([answer(ada, "o1", { lineId: "o1_p2", answer: "love" }), answer(ada, "o1", { lineId: "o1_p2", answer: "not_for_me" })])
      assert.equal((await d.select().from(F).where(eq(F.productId, "p2"))).length, 1)
    })

    await check(CHECKS[3], async () => {
      assert.deepEqual(await (await read(ada, "o3")).json(), { items: [] }, "too late to ask")
      assert.equal((await answer(ada, "o3", { lineId: "o3_p1", answer: "love" })).status, 422)
      await d.update(F).set({ createdAt: new Date(now - 31 * DAY) }).where(eq(F.productId, "p1"))
      const [old] = (await (await read(ada, "o1")).json()).items
      assert.deepEqual([old.answer.answer, old.canAnswer], ["okay", false], "still shown, no longer open")
      const r = await answer(ada, "o1", { lineId: "o1_p1", answer: "love" })
      assert.equal(r.status, 422)
      assert.match((await r.json()).error.message, /30 days/)
      await d.update(F).set({ createdAt: new Date(now - 29 * DAY) }).where(eq(F.productId, "p1"))
      assert.equal((await answer(ada, "o1", { lineId: "o1_p1", answer: "love" })).status, 200)
      assert.ok((await d.select().from(F).where(eq(F.productId, "p1")))[0].createdAt.getTime() < now - 28 * DAY, "changing it doesn't start the 30 days again")
    })

    await check(CHECKS[4], async () => {
      for (const body of [{}, { lineId: "o1_p1" }, { lineId: "o1_p1", answer: "hate" }, { lineId: "o1_p1", answer: "love", about: ["price"] }, { lineId: "o1_p1", answer: "love", note: "x".repeat(301) }, { lineId: "o1_p1", answer: "love", brandId: "fb2" }, { lineId: "o1_p1", answer: "love", note: "a\u0000b" }]) assert.equal((await answer(ada, "o1", body)).status, 400, JSON.stringify(body))
      for (const body of [{}, { kind: "idea" }, { kind: "idea", message: "  " }, { kind: "rant", message: "x" }, { kind: "idea", message: "x".repeat(1001) }, { kind: "idea", message: "x", email: "nope" }, { kind: "idea", message: "x", userId: "bola" }]) assert.equal((await send(ada, body)).status, 400, JSON.stringify(body))
      resetWindows("")
    })

    await check(CHECKS[5], async () => {
      await idle()
      await answer(ada, "o1", { lineId: "o1_p2", answer: "love" })
      await idle()
      assert.deepEqual((await learned("ada")).sort(), ["loved:p1", "loved:p2"])
      const likes = async () => (await d.select().from(personLikes).where(eq(personLikes.personId, "ada")))[0].likes as { categories: Record<string, number> }
      assert.ok((await likes()).categories.shoes > 7)
      await answer(ada, "o1", { lineId: "o1_p2", answer: "not_for_me", note: "Too small, sadly" })
      await idle()
      assert.deepEqual((await learned("ada")).sort(), ["disliked:p2", "loved:p1"])
      assert.ok((await likes()).categories.shoes < 0)
      await answer(ada, "o1", { lineId: "o1_p2", answer: "okay" })
      await idle()
      assert.deepEqual(await learned("ada"), ["loved:p1"])
      assert.equal((await likes()).categories.shoes, undefined)
      const words = await d.execute(sql`select count(*)::int as n from activity_events where activity_events::text ilike '%sadly%'`)
      assert.equal(Number((words as unknown as { rows: { n: number }[] }).rows[0].n), 0, "a note never leaves the feedback table")
    })

    await check(CHECKS[6], async () => {
      const quiet = await signIn("shopper", "quiet")
      assert.equal((await answer(quiet, "o5", { lineId: "o5_p1", answer: "love" })).status, 200)
      await idle()
      assert.deepEqual(await learned("quiet"), [])
      assert.equal((await d.select().from(F).where(eq(F.userId, "quiet"))).length, 1)
    })

    await check(CHECKS[7], async () => {
      const a = await send(ada, { kind: "idea", message: "Show my size first", email: "someone.else@example.test" })
      assert.deepEqual([a.status, await a.json()], [201, { ok: true }])
      assert.equal((await send(maker, { kind: "problem", message: "The orders page is slow" }, { as: "brand" })).status, 201)
      assert.equal((await send(null, { kind: "praise", message: "=HYPERLINK(\"http://x\")", email: " Guest@Example.test " })).status, 201)
      assert.equal((await send(null, { kind: "praise", message: "No address", email: "" }, { headers: { "x-yard-app": "ios", "user-agent": "Yard" } })).status, 201)
      assert.equal((await send(ada, { kind: "idea", message: "x" }, { as: "brand" })).status, 401)
      assert.equal((await send(null, { kind: "idea", message: "x" }, { as: "shopper" })).status, 401)
      assert.equal((await send(null, { kind: "idea", message: "x" }, { headers: { origin: "https://evil.example" } })).status, 403)
      const rows = (await d.select().from(F).where(inArray(F.kind, ["idea", "problem", "praise"])).orderBy(asc(F.createdAt))).map((r) => [r.kind, r.fromKind, r.userId, r.brandId, r.email, r.device])
      assert.deepEqual(rows, [
        ["idea", "shopper", "ada", null, null, "desktop"],
        ["problem", "brand", "maker", "fb1", null, "desktop"],
        ["praise", "anon", null, null, "guest@example.test", "desktop"],
        ["praise", "anon", null, null, null, "iphone_app"],
      ])
    })

    await check(CHECKS[8], async () => {
      const before = (await d.select().from(F)).length
      assert.deepEqual(await (await send(null, { kind: "idea", message: "Buy now", hp: "555" })).json(), { ok: true })
      assert.equal((await send(null, { kind: "idea", message: "Buy now", formStartedAt: Date.now() })).status, 201)
      assert.equal((await d.select().from(F)).length, before)
    })

    await check(CHECKS[9], async () => {
      const ip = "203.0.113.77"
      const codes: number[] = []
      for (let i = 0; i < 7; i++) codes.push((await send(null, { kind: "idea", message: `n${i}` }, { ip })).status)
      assert.deepEqual(codes, [201, 201, 201, 201, 201, 429, 429])
      let last = 0
      for (let i = 0; i < 12; i++) {
        resetWindows("")
        last = (await send(bola, { kind: "idea", message: `b${i}` })).status
      }
      assert.equal(last, 429)
      assert.equal((await d.select().from(F).where(eq(F.userId, "bola"))).length, 10)
      await d.delete(F).where(sql`${F.message} ~ '^[nb][0-9]+$'`)
      resetWindows("")
    })

    await check(CHECKS[10], async () => {
      const all = contracts.adminFeedbackResult.parse(await (await list(owner)).json())
      assert.equal(all.items.length, 7)
      assert.deepEqual(all.items.map((i) => i.at), all.items.map((i) => i.at).sort().reverse())
      assert.deepEqual(all.unread, { all: 7, order: 3, idea: 1, problem: 1, praise: 2 })
      const orders = (await (await list(owner, "?kind=order")).json()).items
      assert.ok(orders.length === 3 && orders.every((i: { kind: string; piece: string; orderReference: string }) => i.kind === "order" && i.piece.startsWith("Piece p") && i.orderReference.startsWith("YD-")))
      const [one, two] = orders
      const r = await call(owner, "POST", "/api/admin/feedback/read", readRoute.POST as never, { ids: [one.id, two.id, "fb_nope"] })
      assert.deepEqual((await r.json()).unread, { all: 5, order: 1, idea: 1, problem: 1, praise: 2 })
      assert.equal((await (await list(owner, "?kind=order&unread=1")).json()).items.length, 1)
      assert.equal((await d.select().from(F).where(eq(F.id, one.id)))[0].readBy, "owner")
      await call(owner, "POST", "/api/admin/feedback/read", readRoute.POST as never, { ids: [two.id], read: false })
      assert.equal((await (await list(owner, "?kind=order&unread=1")).json()).items.length, 2)
      // A changed answer is unread again; the same answer sent twice is not.
      await call(owner, "POST", "/api/admin/feedback/read", readRoute.POST as never, { ids: orders.map((o: { id: string }) => o.id) })
      await answer(ada, "o1", { lineId: "o1_p1", answer: "love" })
      assert.equal((await (await list(owner, "?kind=order&unread=1")).json()).items.length, 0)
      await answer(ada, "o1", { lineId: "o1_p1", answer: "love", about: ["fit"] })
      assert.equal((await (await list(owner, "?kind=order&unread=1")).json()).items.length, 1)
      // Seventy more, the same instant: pages of thirty with no gap or repeat.
      const at = new Date(now - DAY)
      await d.insert(F).values(Array.from({ length: 70 }, (_, i) => ({ id: `fb_page${String(i).padStart(2, "0")}`, kind: "idea", fromKind: "anon", message: "page", createdAt: at, updatedAt: at })))
      const seen: string[] = []
      let cursor: string | null = null
      do {
        const page: { items: { id: string }[]; nextCursor: string | null } = await (await list(owner, `?kind=idea${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).json()
        seen.push(...page.items.map((i) => i.id))
        cursor = page.nextCursor
      } while (cursor)
      assert.deepEqual([seen.length, new Set(seen).size], [71, 71])
      assert.equal((await list(owner, "?cursor=x")).status, 400)
      await d.delete(F).where(eq(F.message, "page"))
    })

    await check(CHECKS[11], async () => {
      const items = contracts.adminFeedbackResult.parse(await (await list(helper)).json()).items
      const from = (kind: string, who: string) => items.find((i) => i.kind === kind && i.from.kind === who)!.from
      assert.deepEqual(from("idea", "shopper"), { kind: "shopper", id: "ada", name: "Name ada", email: "ada@example.test" })
      assert.deepEqual(from("problem", "brand"), { kind: "brand", id: "fb1", name: "Kora", email: null }, "a member's name and email stay out")
      assert.deepEqual(from("praise", "anon"), { kind: "anon", id: null, name: null, email: null })
      assert.equal((await list(money)).status, 403)
      assert.equal((await list(money, "?format=csv")).status, 403)
      assert.equal((await call(money, "POST", "/api/admin/feedback/read", readRoute.POST as never, { ids: ["x"] })).status, 403)
      assert.equal((await call(helper, "GET", "/api/admin/likes", likesRoute.GET as never)).status, 403)
      assert.equal((await call(money, "GET", "/api/admin/likes", likesRoute.GET as never)).status, 200)
    })

    await check(CHECKS[12], async () => {
      for (const j of [null, ada, maker]) {
        assert.equal((await list(j)).status, 401)
        assert.equal((await call(j, "GET", "/api/admin/likes", likesRoute.GET as never)).status, 401)
      }
      assert.equal((await read(maker, "o1")).status, 401)
      // What the brand reads about the order says nothing about the answer.
      const { orderDetail } = await import("../orders")
      assert.ok(!/stitching|not_for_me|"love"/.test(JSON.stringify(await orderDetail("brand", "o1", { brandId: "fb1" }))))
    })

    await check(CHECKS[13], async () => {
      await d.update(users).set({ name: "@SUM(1+1)*cmd" }).where(eq(users.id, "bola"))
      await answer(bola, "o4", { lineId: "o4_p1", answer: "not_for_me", about: ["photos"], note: "+44 \"wrong\" colour,\nsent back" })
      const r = await list(owner, "?format=csv")
      assert.equal(r.headers.get("content-type"), "text/csv; charset=utf-8")
      assert.match(r.headers.get("content-disposition") ?? "", /^attachment; filename="yard-feedback-\d{4}-\d{2}-\d{2}\.csv"$/)
      const text = await r.text()
      assert.ok(text.includes(`Order answer,Not for me,Looks like the photos,"'+44 ""wrong"" colour,\nsent back",Piece p1,Kora,YD-o4,shopper,'@SUM(1+1)*cmd,bola@example.test,Desktop,no`), text)
      assert.ok(text.includes(`"'=HYPERLINK(""http://x"")"`))
      assert.ok(!/(^|,|\n)"?[=+@-]/.test(text), "no cell starts a formula")
    })

    await check(CHECKS[14], async () => {
      await d.delete(A)
      invalidateMemo("likes:report")
      const ev = (personId: string, kind: string, productId: string | null, daysAgo: number, device: string | null = "phone", over: object = {}) => ({ personId, kind, productId, brandId: productId === "p3" ? "fb2" : "fb1", categorySlug: productId === "p2" ? "shoes" : "bags", at: new Date(now - daysAgo * DAY), device, ...over })
      await d.insert(A).values([
        ev("ada", "product_view", "p1", 1), ev("ada", "product_view", "p1", 2), ev("anon_x", "product_view", "p1", 3, "iphone_app"), ev("chi", "product_view", "p1", 20),
        ev("ada", "save", "p1", 1), ev("ada", "bag_add", "p1", 1), ev("ada", "purchase", "p1", 1, null),
        ev("ada", "product_view", "p2", 1), ev("chi", "save", "p2", 8), ev("ada", "seen", "p3", 1),
        ev("chi", "product_view", "p3", 60, "android_app"),
      ] as never)
      const report = async (q: string) => likesReportResult.parse(await (await call(owner, "GET", `/api/admin/likes${q}`, likesRoute.GET as never)).json())
      const brief = (rows: { name: string; looked: number; saved: number; bag: number; bought: number }[]) => rows.map((x) => [x.name, x.looked, x.saved, x.bag, x.bought])
      const week = await report("?days=7")
      assert.deepEqual(brief(week.pieces), [["Piece p1", 2, 1, 1, 1], ["Piece p2", 1, 0, 0, 0]], "people, not taps")
      assert.deepEqual([week.pieces[0].brand, week.pieces[0].href], ["Kora", "/products/p1-slug"])
      assert.deepEqual(brief(week.brands), [["Kora", 2, 1, 1, 1]])
      assert.deepEqual(brief(week.categories), [["Bags", 2, 1, 1, 1], ["Shoes", 1, 0, 0, 0]])
      assert.equal(week.people, 2)
      assert.deepEqual(brief((await report("?days=30")).pieces), [["Piece p1", 3, 1, 1, 1], ["Piece p2", 1, 1, 0, 0]])
      assert.deepEqual(brief((await report("?days=90&from=apps")).pieces), [["Piece p1", 1, 0, 0, 0], ["Piece p3", 1, 0, 0, 0]])
      assert.deepEqual(brief((await report("?days=7&from=web")).pieces), [["Piece p1", 1, 1, 1, 0], ["Piece p2", 1, 0, 0, 0]])
      assert.ok(!JSON.stringify(week).includes("ada"), "never who")
      assert.equal((await call(owner, "GET", "/api/admin/likes?days=8", likesRoute.GET as never)).status, 400)
    })

    await check(CHECKS[15], async () => {
      await d.delete(A)
      const at = new Date(now - DAY)
      const many = (n: number, kind: string, productId: string, brandId = "fb1") => Array.from({ length: n }, (_, i) => ({ personId: `v${i}`, kind, productId, brandId, categorySlug: "bags", at, device: "phone" }))
      const search = (personId: string, query: string, results: number | null, daysAgo = 1) => ({ personId, kind: "search", query, results, at: new Date(now - daysAgo * DAY), device: "phone" })
      await d.insert(A).values([
        ...many(60, "product_view", "p1"), ...many(1, "purchase", "p1"),
        ...many(60, "product_view", "p2"), ...many(2, "purchase", "p2"),
        ...many(9, "product_view", "p3", "fb2"),
        ...many(3, "not_for_me", "p3", "fb2"), ...many(4, "disliked", "p3", "fb2"), ...many(1, "not_for_me", "p1"),
        search("v1", "silver ring", 0, 3), search("v2", "silver ring", 0, 2), search("v3", "silver ring", 4),
        ...["v1", "v2", "v3", "v4"].map((v) => search(v, "kaftan", 0)), ...["v1", "v2", "v3"].map((v) => search(v, "=kaftan", 0)),
        ...["v1", "v2", "v3"].flatMap((v) => [search(v, "me@example.test", 0), search(v, "call 0803 555 0101", 0), search(v, "501 jeans", null)]),
        search("v1", "chidinma okafor 14 admiralty way", 0), search("v1", "chidinma okafor 14 admiralty way", 0, 2), search("v2", "chidinma okafor 14 admiralty way", 0), search("v5", "blue socks", 2),
      ] as never)
      const r = await likesReportDb(d as never, { days: 7, from: "all" }, {}, 20, new Date(now))
      assert.deepEqual(r.rarelyBought.map((x) => x.id), ["p1"], "one in sixty; two in sixty and nine looks are not on it")
      assert.deepEqual(r.notForMe.map((x) => [x.id, x.notForMe]), [["p3", 4], ["p1", 1]], "a person counts once, on the page or after delivery")
      assert.deepEqual(r.searches.map((x) => [x.query, x.people, x.results]), [["kaftan", 4, 0], ["501 jeans", 3, null], ["=kaftan", 3, 0], ["silver ring", 3, 4]], "three people at least, no emails, no phone numbers")
      assert.deepEqual(r.searchesEmpty.map((x) => x.query), ["kaftan", "=kaftan"], "found by now is off the list")
      assert.deepEqual([r.fewSearches, r.fewSearchesEmpty], [2, 1], "what one or two people searched for is a number")
      const csv = likesCsv(r)
      assert.ok(csv.includes("7,all,searches,'=kaftan,,,,,,,3,0"), csv)
      assert.ok(csv.includes("\r\n7,all,searches (made by one or two people),2 in all,,,,,,,,"), csv)
      assert.ok(csv.includes("\r\n7,all,searches that found nothing (made by one or two people),1 in all,,,,,,,,"), csv)
      assert.ok(!`${JSON.stringify(r)}${csv}`.includes("chidinma"), "never what they said")
      assert.ok(csv.startsWith("days,from,list,name,brand,looked,saved,in_bag,bought,not_for_me,searched_by,pieces_found\r\n7,all,pieces,"))
      assert.ok(csv.includes(`,Piece p3,"'=Sable, Lagos",`))
      const http = await call(owner, "GET", "/api/admin/likes?days=90&from=web&format=csv", likesRoute.GET as never)
      assert.match(http.headers.get("content-disposition") ?? "", /yard-likes-90-days-web\.csv/)
    })

    await check(CHECKS[16], async () => {
      const r = await likesReportDb(d as never, { days: 7, from: "all" }, { sampleBrandIds: ["fb2"] }, 20, new Date(now))
      assert.ok([...r.pieces, ...r.notForMe].every((x) => x.id !== "p3") && r.brands.every((b) => b.id !== "fb2"))
      assert.equal(r.searches.length, 4, "searches that name no brand stay")

      await d.delete(A)
      await d.update(users).set({ personalPicks: false }).where(eq(users.id, "chi"))
      const did = (personId: string, kind: string, extra: object) => ({ personId, kind, at: new Date(now - DAY), device: "phone", ...extra })
      const piece = { productId: "p1", brandId: "fb1", categorySlug: "bags" }
      await d.insert(A).values(["ada", "chi", "anon_x"].flatMap((v) => [did(v, "product_view", piece), did(v, "search", { query: "tote", results: 1 })]) as never)
      const off = await likesReportDb(d as never, { days: 7, from: "all" }, {}, 20, new Date(now))
      assert.deepEqual([off.people, off.pieces[0].looked, off.brands[0].looked, off.categories[0].looked, off.searches.length, off.fewSearches], [2, 2, 2, 2, 0, 1], "someone who switched Personal picks off isn't counted")
      await d.update(users).set({ personalPicks: true }).where(eq(users.id, "chi"))
    })

    await check(CHECKS[17], async () => {
      const erased = await withTx((tx) => feedback.eraseCustomerData(tx, "ada"))
      assert.equal(erased.erased, 3)
      assert.equal((await d.select().from(F).where(eq(F.userId, "ada"))).length, 0)
      const left = (await d.select().from(F)).length
      await d.insert(F).values({ id: "fb_old", kind: "idea", fromKind: "anon", message: "old", createdAt: new Date(now - 731 * DAY), updatedAt: new Date(now - 731 * DAY) })
      assert.equal(await feedback.purgeFeedback(), 1)
      assert.equal((await d.select().from(F)).length, left)
      const { eraseBrandRows } = await import("../catalog/brand-removal-db")
      await d.insert(B).values({ id: "fb3", handle: "fb3", name: "Gone", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["fashion"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
      await feedback.sendFeedback({ kind: "brand", userId: "rival", brandId: "fb3" }, { kind: "idea", message: "x" }, "desktop")
      await withTx((tx) => eraseBrandRows(tx as never, "fb3"))
      assert.equal((await d.select().from(F).where(eq(F.brandId, "fb3"))).length, 0)
      // The release before this one doesn't know the table: the database takes the rows with the brand.
      await d.insert(B).values({ id: "fb4", handle: "fb4", name: "Gone too", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["fashion"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
      await feedback.sendFeedback({ kind: "brand", userId: "rival", brandId: "fb4" }, { kind: "idea", message: "x" }, "desktop")
      await d.delete(B).where(eq(B.id, "fb4"))
      assert.equal((await d.select().from(F).where(eq(F.brandId, "fb4"))).length, 0)
    })
    return out
  }

  ;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage
  import("next/dist/server/app-render/work-async-storage.external")
    .then(({ workAsyncStorage }) => workAsyncStorage.run({ route: "/api/feedback", forceStatic: true } as never, run))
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
