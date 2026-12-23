import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * What people do, end to end on the real "server-only" modules and routes: a child process under
 * the react-server condition with a throwaway database (every migration applied), real session and
 * yard_anon cookies, and the routes called as the website and the apps call them. The child runs the
 * checks below and reports each by name; this file turns them into tests.
 */
const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.ACTIVITY_CHILD

/** Every check the child runs, so one that never ran fails rather than going missing. */
const CHECKS = [
  "a signed-out browser gets an id, and its next batch is stored under it",
  "one bad event doesn't lose the batch, and junk is still a 204",
  "an app's request is stored as that app",
  "an app's checkout steps are counted as that app's",
  "views merge, seen adds up, the same search counts once",
  "a search is kept with what it found and what it names",
  "bots, admins, demo accounts and a member's own brand are not stored",
  "saving, following and bag adds are recorded once, where they happen",
  "a purchase is recorded with the checkout's device",
  "likes are worked out in the background and lead For You",
  "someone Yard knows nothing about gets exactly today's order",
  "pages stay put while likes change, with no gaps or repeats",
  "not for me: never again, undo brings it back",
  "signing in joins what the browser did, once",
  "Personal picks off: nothing new kept, today's order, and back on again",
  "the settings are the signed-in shopper's own",
  "Clear my activity deletes everything about that person and no one else",
  "limits: over them nothing is stored and the answer is still 204",
  "a person's and an address's rows are capped by the day, and Not for me still counts",
  "a piece seen is one row a person and day, whenever the batch is sent",
  "a batch keeps its last five searches and five shares",
  "a flood from one address stops nobody else",
  "you might also like: five accounts share a piece, or three and two of them bought it",
  "you might also like: throwaway, restricted and opted-out accounts don't count, nor do taps",
  "you might also like never waits, and has the answer the next time",
  "a bag add from Studio, the Control Center or a bot is not stored",
  "weekly picks use the likes, and never a hidden piece",
  "cleared means cleared: weekly picks count nothing they looked at before",
  "old rows go after 180 days, and a deleted account's at once",
  "a payment that comes in after an account is deleted stores nothing",
  "charts are untouched",
  "a day's room is counted in rows, so sending the same thing again uses up nobody's",
  "Not for me works signed out, however much others on the address browsed",
  "an IPv6 line is one address, whichever of its own it uses",
  "two batches at a time: the rest wait, and a flood is turned away",
  "saving, unsaving and bagging one piece all day is one row each",
  "signed-out bag adds share the day's room",
  "likes are worked out one person at a time",
  "what a deletion by an older release left is gone within the hour",
  "signing in still joins while another device of theirs stores the same piece",
] as const
type Check = (typeof CHECKS)[number]

if (!CHILD) {
  describe("activity on the real modules", () => {
    let dir: string
    let out: Record<string, string | null> = {}
    before(() => {
      dir = mkdtempSync(path.join(tmpdir(), "yard-activity-"))
      const text = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
        env: { ...process.env, ACTIVITY_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "", YARD_TRUSTED_PROXY_HOPS: "1" },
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
  const WEB = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
  const ORIGIN = "http://localhost:3000"

  async function run() {
    const { db, withTx } = await import("../db")
    const { and, asc, eq, sql } = await import("drizzle-orm")
    const s = await import("../db/schema")
    const { activityEvents: A, personLikes, hiddenPieces, users, brands: B, brandMembers, adminMembers } = s
    const { catalogCategories: C, catalogProducts: P, catalogVariants: V } = await import("../db/schema/catalog")
    const { createSession } = await import("../auth/session")
    const { openSession } = await import("../auth/identity")
    const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external")
    const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external")
    const { createRequestStoreForAPI } = await import("next/dist/server/async-storage/request-store")
    const { POST, DELETE } = await import("../../app/api/activity/route")
    const settings = await import("../../app/api/activity/settings/route")
    const { GET: productsGET } = await import("../../app/api/catalog/products/route")
    const activity = await import("./index")
    const hooks = await import("./hooks")
    const { listPublicProducts } = await import("../catalog/public")
    const { picksFor } = await import("../promos/picks")
    const d = await db()

    /* ---------- The world ---------- */
    const cats = ["bags", "shoes", "jewelry", "streetwear"]
    for (const slug of cats) await d.insert(C).values({ slug, name: slug[0].toUpperCase() + slug.slice(1) }).onConflictDoNothing()
    for (let b = 0; b < 8; b++) await d.insert(B).values({ id: `ab${b}`, handle: `actbrand${b}`, name: b === 0 ? "Lagos Loom" : `Act Brand ${b}`, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["fashion"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    const cat: Record<string, string> = {}
    const brandOf: Record<string, string> = {}
    const now = Date.now()
    const piece = async (id: string, brandId: string, category: string, ageDays: number, status = "published") => {
      await d.insert(P).values({ id, brandId, slug: id, title: id, categorySlug: category, tags: ["act"], priceMinor: 2_000_000, currency: "NGN", status, publishedAt: status === "published" ? new Date(now - ageDays * DAY) : null })
      await d.insert(V).values({ id: `${id}_v`, productId: id, brandId, sku: `${id}-v`, options: { Size: "M" }, onHand: 5 })
      cat[id] = category
      brandOf[id] = brandId
    }
    // 80 pieces: eight brands and four categories, spread so every brand sells every category.
    for (let i = 0; i < 80; i++) await piece(`a${String(i).padStart(2, "0")}`, `ab${i % 8}`, cats[(i + Math.floor(i / 8)) % 4], 5 + ((i * 7) % 60))
    await piece("a_draft", "ab1", "bags", 1, "draft")
    const person = (id: string, over: object = {}) => d.insert(users).values({ id, kind: "shopper", name: id, email: `${id}@example.test`, status: "active", demo: false, createdAt: new Date(now - 30 * DAY), ...over } as never)
    for (const id of ["ada", "bola", "chi", "dayo", "efe", "femi", "gbe", "hana", "ike", "maker", "boss"]) await person(id)
    await person("demo", { demo: true })
    await d.insert(brandMembers).values({ id: "mm1", brandId: "ab1", userId: "maker", role: "owner" } as never)
    await d.insert(adminMembers).values({ userId: "boss", role: "owner" } as never)

    /* ---------- Browsers and apps ---------- */
    type Jar = Map<string, string>
    const jar = (): Jar => new Map()
    let ipN = 0
    const inRequest = <T,>(req: Request, fn: () => Promise<T>, onCookies?: (c: string[]) => void) =>
      workAsyncStorage.run({ route: "/api" } as never, () => workUnitAsyncStorage.run(createRequestStoreForAPI(req as never, new URL(req.url) as never, undefined as never, onCookies as never, undefined as never, undefined) as never, fn))
    type Opts = { ua?: string; headers?: Record<string, string>; ip?: string; json?: boolean }
    async function call(j: Jar, method: string, url: string, handler: (req: never, ctx: never) => Promise<Response>, body?: unknown, o: Opts = {}) {
      const headers: Record<string, string> = { origin: ORIGIN, "user-agent": o.ua ?? WEB, "x-forwarded-for": o.ip ?? "203.0.113.5", "content-type": o.json ? "application/json" : "text/plain", ...(o.json ? { "x-yard-client": "2" } : {}), ...o.headers }
      if (j.size) headers.cookie = [...j].map(([k, v]) => `${k}=${v}`).join("; ")
      const req = new Request(`${ORIGIN}${url}`, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) })
      return inRequest(req, () => handler(req as never, {} as never), (cs) => {
        for (const c of cs) {
          const [pair] = c.split(";")
          const i = pair.indexOf("=")
          j.set(pair.slice(0, i), pair.slice(i + 1))
        }
      })
    }
    const signIn = (j: Jar, kind: "shopper" | "brand" | "admin", userId: string, brandId: string | null = null) =>
      inRequest(new Request(`${ORIGIN}/x`, { method: "POST", headers: { origin: ORIGIN } }), () => createSession(kind as never, userId, brandId as never, {}), (cs) => {
        for (const c of cs) {
          const [pair] = c.split(";")
          j.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1))
        }
      })
    const send = (j: Jar, events: unknown, o?: Opts) => call(j, "POST", "/api/activity", POST as never, { events }, { ip: `198.51.100.${1 + (ipN++ % 250)}`, ...o })
    const rowsOf = (personId: string) => d.select().from(A).where(eq(A.personId, personId)).orderBy(asc(A.seq))
    const brief = async (personId: string) => (await rowsOf(personId)).map((r) => `${r.kind}:${r.productId ?? r.brandId ?? r.query}`)
    const idle = async () => {
      await hooks.activityHooksIdle()
      await activity.activityIdle()
    }
    const feed = async (j: Jar, seed: number, offset = 0, limit = 24) => {
      const res = await call(j, "GET", `/api/catalog/products?sort=fresh&tag=act&seed=${seed}&limit=${limit}&offset=${offset}`, productsGET as never)
      const body = (await res.json()) as { products: { id: string }[]; total: number; nextOffset: number | null }
      return { ids: body.products.map((p) => p.id), total: body.total, next: body.nextOffset, cache: res.headers.get("cache-control"), vary: res.headers.get("vary") }
    }
    const wholeFeed = async (j: Jar, seed: number) => {
      const ids: string[] = []
      for (let at: number | null = 0; at !== null; ) {
        const page = await feed(j, seed, at, 9)
        ids.push(...page.ids)
        at = page.next
      }
      return ids
    }
    const all = Object.keys(cat).filter((id) => id !== "a_draft").sort()
    const likesBags = (over = {}) => all.filter((id) => cat[id] === "bags").slice(0, 3).map((productId) => ({ kind: "more_like_this", productId, ...over }))

    const out: Record<string, string | null> = {}
    const { resetWindows } = await import("../security/rate-limit")
    const check = async (name: Check, fn: () => Promise<void>) => {
      // Each check has the minute's limits to itself.
      resetWindows("")
      try {
        await fn()
        out[name] = null
      } catch (e) {
        out[name] = String((e as Error)?.stack ?? e).slice(0, 1500)
      }
    }
    const chartRows = async () => (await d.execute(sql`select count(*)::int as n from chart_events`)).rows[0] as { n: number }

    /* ---------- The checks ---------- */
    const web = jar()
    let webId = ""
    await check(CHECKS[0], async () => {
      const first = await send(web, [{ kind: "product_view", productId: "a00", seconds: 3, source: "home" }])
      assert.equal(first.status, 204)
      const key = [...web.keys()].find((k) => k.includes("yard_anon"))
      assert.ok(key, "the id is issued by the server")
      const ids = await d.selectDistinct({ id: A.personId }).from(A)
      assert.equal(ids.length, 1)
      webId = ids[0].id
      assert.match(webId, /^anon_[0-9a-f]{20}$/)
      assert.ok(!web.get(key!)!.includes(webId.slice(5)), "stored as an HMAC of the cookie, never the cookie")
      await send(web, [{ kind: "share", brandId: "ab2" }])
      assert.deepEqual(await brief(webId), ["product_view:a00", "share:ab2"])
      const [row] = await rowsOf(webId)
      assert.deepEqual([row.brandId, row.categorySlug, row.seconds, row.source, row.device], ["ab0", cat.a00, 3, "home", "desktop"])
    })

    await check(CHECKS[1], async () => {
      const j = jar()
      await signIn(j, "shopper", "chi")
      const mixed = [{ kind: "teleport", productId: "a01" }, { kind: "product_view", productId: "nope" }, { kind: "product_view", productId: "a_draft" }, { kind: "purchase", productId: "a01" }, "x", null, { kind: "product_view", productId: "a01", newField: 1, source: "vr" }]
      assert.equal((await send(j, mixed)).status, 204)
      assert.deepEqual(await brief("chi"), ["product_view:a01"], "not the unpublished or the unknown piece, nor a purchase a client claims")
      for (const body of [{}, { events: "all" }, { events: [] }, { other: 1 }]) assert.equal((await call(j, "POST", "/api/activity", POST as never, body)).status, 204)
      // Another site can't write someone's activity.
      assert.equal((await send(j, [{ kind: "product_view", productId: "a02" }], { headers: { origin: "https://elsewhere.example" } })).status, 403)
      assert.ok((await call(j, "POST", "/api/activity", POST as never, { events: [{ kind: "search", query: "x".repeat(20_000) }] })).status >= 400, "over 16 KB is refused")
      assert.equal((await rowsOf("chi")).length, 1)
    })

    await check(CHECKS[2], async () => {
      const j = jar()
      await send(j, [{ kind: "product_view", productId: "a03", seconds: 12, source: "for_you" }], { ua: "Yard/42 CFNetwork/1568.100.1 Darwin/24.0.0", json: true })
      await send(j, [{ kind: "seen", productId: "a04", source: "for_you" }], { ua: "okhttp/4.12.0", json: true })
      const rows = await d.select().from(A).where(eq(A.source, "for_you")).orderBy(asc(A.seq))
      assert.deepEqual(rows.map((r) => r.device), ["iphone_app", "android_app"])
      assert.equal(new Set(rows.map((r) => r.personId)).size, 1, "the app keeps the id it was given")
    })

    await check(CHECKS[3], async () => {
      const { POST: funnelPOST } = await import("../../app/api/funnel/route")
      const { funnelEvents } = await import("../db/schema/funnel")
      const j = jar()
      const step = (name: string, ua: string) => call(j, "POST", "/api/funnel", funnelPOST as never, { flow: "checkout", kind: "step", name }, { ua, json: true })
      assert.equal((await step("bag", "okhttp/4.12.0")).status, 204)
      await step("payment", "okhttp/4.12.0")
      await step("bag", "Yard/42 CFNetwork/1568.100.1 Darwin/24.0.0")
      const rows = await d.select().from(funnelEvents).orderBy(asc(funnelEvents.at))
      assert.deepEqual(rows.map((r) => `${r.device}:${r.name}`).sort(), ["android_app:bag", "android_app:payment", "iphone_app:bag"])
      assert.equal(new Set(rows.map((r) => r.visitorId)).size, 1)
    })

    await check(CHECKS[4], async () => {
      const j = jar()
      await signIn(j, "shopper", "dayo")
      await send(j, [{ kind: "product_view", productId: "a05", seconds: 4 }, { kind: "seen", productId: "a06" }, { kind: "search", query: "Red bags", results: 3 }])
      await send(j, [{ kind: "product_view", productId: "a05", seconds: 31 }, { kind: "seen", productId: "a06" }, { kind: "search", query: "red  bags ", results: 3 }])
      await send(j, [{ kind: "product_view", productId: "a05", seconds: 2 }])
      const rows = await rowsOf("dayo")
      assert.equal(rows.length, 3)
      assert.equal(rows.find((r) => r.kind === "product_view")!.seconds, 31)
      assert.equal(rows.find((r) => r.kind === "seen")!.count, 2)
    })

    await check(CHECKS[5], async () => {
      const j = jar()
      await signIn(j, "shopper", "dayo")
      await send(j, [{ kind: "search", query: "lagos loom shoes", results: 0 }, { kind: "search", query: "zzz", results: 0, categorySlug: "bags" }])
      const rows = (await rowsOf("dayo")).filter((r) => r.kind === "search" && r.query !== "red bags")
      assert.deepEqual(rows.map((r) => [r.query, r.results, r.categorySlug, r.brandId]), [["lagos loom shoes", 0, "shoes", "ab0"], ["zzz", 0, "bags", null]])
    })

    await check(CHECKS[6], async () => {
      const before = (await d.select({ n: sql<number>`count(*)::int` }).from(A))[0].n
      const view = [{ kind: "product_view", productId: "a01" }, { kind: "share", brandId: "ab1" }]
      await send(jar(), view, { ua: "Mozilla/5.0 (compatible; Googlebot/2.1)" })
      for (const who of ["demo", "boss"]) {
        const j = jar()
        await signIn(j, "shopper", who)
        await send(j, view)
      }
      // a01 is ab1's, the brand maker works for: as a shopper, and signed out there but in to Studio.
      const own = jar()
      await signIn(own, "shopper", "maker")
      await send(own, view)
      const studio = jar()
      await signIn(studio, "brand", "maker", "ab1")
      await send(studio, view)
      assert.equal((await d.select({ n: sql<number>`count(*)::int` }).from(A))[0].n, before)
      // Someone else's piece counts for them like for anyone.
      await send(own, [{ kind: "product_view", productId: "a02" }])
      assert.deepEqual(await brief("maker"), ["product_view:a02"])
    })

    await check(CHECKS[7], async () => {
      const { addToWishlist, removeFromWishlist } = await import("../follows")
      const { ingestSignalDetailed } = await import("../signals")
      const { addLine } = await import("../cart")
      const j = jar()
      await signIn(j, "shopper", "efe")
      const as = <T,>(fn: () => Promise<T>) => call(j, "POST", "/x", (async () => (await fn(), new Response(null))) as never, "{}")
      const { getShopper } = await import("../auth/dal")
      await as(async () => {
        const me = (await getShopper())!
        const meta = { ipHash: null, userAgent: WEB }
        for (let i = 0; i < 2; i++) await addToWishlist(me, "a07", meta)
        for (let i = 0; i < 2; i++) await removeFromWishlist(me, "a07", meta)
      })
      await as(async () => ingestSignalDetailed({ kind: "follow", brandId: "ab3" }, { actorKind: "shopper", actorId: "efe" } as never))
      await as(async () => ingestSignalDetailed({ kind: "follow", brandId: "ab3" }, { actorKind: "shopper", actorId: "efe" } as never))
      await as(async () => addLine({ kind: "customer", customerId: "efe" }, "a08_v", 1))
      await as(async () => addLine({ kind: "customer", customerId: "efe" }, "a08_v", 1))
      await idle()
      assert.deepEqual((await brief("efe")).sort(), ["bag_add:a08", "follow:ab3", "save:a07", "unsave:a07"])
      // Signed out, a bag add belongs to the browser.
      await call(web, "POST", "/x", (async () => (await addLine({ kind: "anon", anonKey: "k".repeat(22) }, "a10_v", 1), new Response(null))) as never, "{}")
      await idle()
      assert.ok((await brief(webId)).includes("bag_add:a10"))
    })

    await check(CHECKS[8], async () => {
      await activity.recordOwn("efe", "checkout", { variantIds: ["a08_v"] }, "iphone_app")
      hooks.notePurchase("efe", ["a08_v"])
      await idle()
      const bought = (await rowsOf("efe")).filter((r) => r.kind === "purchase")
      assert.deepEqual(bought.map((r) => [r.productId, r.device]), [["a08", "iphone_app"]])
      const [l] = await d.select().from(personLikes).where(eq(personLikes.personId, "efe"))
      assert.deepEqual((l.likes as { bought: string[] }).bought, ["a08"])
      const page = await wholeFeed(await (async () => { const j = jar(); await signIn(j, "shopper", "efe"); return j })(), 5)
      assert.equal(page.at(-1), "a08", "what they bought comes after the rest")
    })

    const plain = (seed: number) => listPublicProducts({ sort: "fresh", tag: "act", seed, limit: 100, offset: 0 } as never).then((r) => r.products.map((p) => p.id))
    const fan = jar()
    await check(CHECKS[9], async () => {
      await signIn(fan, "shopper", "femi")
      await send(fan, likesBags())
      const [dirty] = await d.select().from(personLikes).where(eq(personLikes.personId, "femi"))
      assert.ok(dirty.dirtyAt && !dirty.likes, "marked first, worked out after")
      await idle()
      const [done] = await d.select().from(personLikes).where(eq(personLikes.personId, "femi"))
      assert.equal(done.dirtyAt, null)
      const page = await feed(fan, 11, 0, 12)
      assert.equal(page.ids.filter((id) => cat[id] === "bags").length, 9, "three places in four")
      for (const b of new Set(page.ids.map((id) => brandOf[id]))) assert.ok(page.ids.filter((id) => brandOf[id] === b).length <= 3, "at most three of a brand")
      assert.equal(page.cache, "private, no-store", "asked for again, it is made again")
      assert.equal(page.vary, "Cookie")
      // The minute job does what the quick run missed.
      await d.update(personLikes).set({ likes: null, dirtyAt: new Date(Date.now() - 60_000) }).where(eq(personLikes.personId, "femi"))
      assert.deepEqual(await activity.jobs.refreshDueLikes(), { refreshed: 1 })
      assert.deepEqual(await activity.jobs.refreshDueLikes(), { refreshed: 0 })
    })

    await check(CHECKS[10], async () => {
      const j = jar()
      await signIn(j, "shopper", "gbe")
      for (const seed of [1, 2, 3]) {
        assert.deepEqual(await wholeFeed(j, seed), await plain(seed), "signed in, nothing done yet")
        assert.deepEqual(await wholeFeed(jar(), seed), await plain(seed), "no cookie at all")
      }
      // Seen a few pieces, opened none: still today's order.
      await send(j, [{ kind: "seen", productId: "a10" }, { kind: "seen", productId: "a11" }])
      await idle()
      assert.deepEqual(await wholeFeed(j, 4), await plain(4))
      assert.doesNotMatch((await feed(jar(), 1)).cache ?? "", /private/, "a request with no cookie can be cached as before")
    })

    await check(CHECKS[11], async () => {
      const seed = 21
      const ids: string[] = []
      const first = await feed(fan, seed, 0, 9)
      ids.push(...first.ids)
      // While they page on, they fall for shoes.
      await send(fan, all.filter((id) => cat[id] === "shoes").slice(0, 5).map((productId) => ({ kind: "more_like_this", productId })))
      await idle()
      for (let at = first.next; at !== null; ) {
        const page = await feed(fan, seed, at, 9)
        ids.push(...page.ids)
        at = page.next
      }
      assert.deepEqual([...ids].sort(), all)
      assert.deepEqual(await wholeFeed(fan, seed), ids, "the same seed is the same feed")
      const next = await feed(fan, 22, 0, 12)
      assert.ok(next.ids.filter((id) => cat[id] === "shoes").length >= 3, "a refresh picks up what is new")
    })

    await check(CHECKS[12], async () => {
      const first = await feed(fan, 31, 0, 9)
      const second = await feed(fan, 31, 9, 9)
      const no = second.ids[4]
      await send(fan, [{ kind: "not_for_me", productId: no }])
      const again = await feed(fan, 31, 9, 9)
      assert.deepEqual(again.ids, second.ids.filter((id) => id !== no), "gone from its page at once, the others where they were")
      assert.equal(again.next, second.next)
      assert.deepEqual((await feed(fan, 31, 0, 9)).ids, first.ids)
      await idle()
      assert.ok(!(await wholeFeed(fan, 32)).includes(no))
      assert.equal((await feed(fan, 33)).total, all.length - 1)
      await send(fan, [{ kind: "undo_not_for_me", productId: no }])
      await idle()
      assert.ok((await wholeFeed(fan, 34)).includes(no))
      assert.ok(!(await brief("femi")).includes(`not_for_me:${no}`))
      // Both in one batch: the last word.
      await send(fan, [{ kind: "not_for_me", productId: no }, { kind: "undo_not_for_me", productId: no }])
      assert.equal((await d.select().from(hiddenPieces).where(eq(hiddenPieces.personId, "femi"))).length, 0)
      assert.ok(!(await brief("femi")).includes(`not_for_me:${no}`))
      // Without a seed the plain page is shared by everyone: one person's hidden piece stays on it for the rest.
      const daily = async (j: Jar, offset: number) => ((await (await call(j, "GET", `/api/catalog/products?sort=fresh&tag=act&limit=9&offset=${offset}`, productsGET as never)).json()) as { products: { id: string }[] }).products.map((p) => p.id)
      const j = jar()
      await signIn(j, "shopper", "hana")
      await daily(j, 0)
      const shared = (await listPublicProducts({ sort: "fresh", tag: "act", seed: Math.floor(Date.now() / DAY), limit: 9, offset: 9 } as never)).products.map((p) => p.id)
      await send(j, [{ kind: "not_for_me", productId: shared[2] }])
      assert.deepEqual(await daily(j, 9), shared.filter((id) => id !== shared[2]))
      assert.deepEqual(await daily(jar(), 9), shared)
      await activity.clearActivity(["hana"])
      await idle()
    })

    await check(CHECKS[13], async () => {
      await send(web, [...likesBags(), { kind: "not_for_me", productId: "a12" }, { kind: "product_view", productId: "a01" }])
      const was = await brief(webId)
      assert.ok(was.length >= 7)
      const joinAs = async (userId: string) => {
        // The one place every sign-in goes through: password, link, Google, Apple, on the web and in the apps.
        const [user] = await d.select().from(users).where(eq(users.id, userId))
        const j: Jar = new Map([...web].filter(([k]) => k.includes("yard_anon")))
        await call(j, "POST", "/x", (async () => (await openSession({ actor: "shopper", user, brandId: null, method: "password", meta: { ipHash: null, userAgent: WEB } } as never), new Response(null))) as never, "{}")
        await idle()
      }
      // maker works for ab1: a01, its piece, doesn't come along.
      await joinAs("maker")
      assert.deepEqual((await brief("maker")).sort(), [...was.filter((x) => x !== "product_view:a01"), "product_view:a02"].sort())
      assert.deepEqual(await brief(webId), [])
      assert.deepEqual((await d.select().from(hiddenPieces).where(eq(hiddenPieces.personId, "maker"))).map((h) => h.productId), ["a12"])
      assert.equal((await d.select().from(personLikes).where(eq(personLikes.personId, webId))).length, 0)
      const n = (await rowsOf("maker")).length
      await joinAs("maker")
      await joinAs("hana")
      assert.equal((await rowsOf("maker")).length, n, "joined once")
      assert.deepEqual(await brief("hana"), [], "the next person on that browser gets none of it")
    })

    const patch = (j: Jar, body: unknown) => call(j, "PATCH", "/api/activity/settings", settings.PATCH as never, body, { json: true })
    const read = (j: Jar) => call(j, "GET", "/api/activity/settings", settings.GET as never)
    await check(CHECKS[14], async () => {
      assert.deepEqual(await (await read(fan)).json(), { personalPicks: true })
      const n = (await rowsOf("femi")).length
      const res = await patch(fan, { personalPicks: false })
      assert.deepEqual([res.status, await res.json()], [200, { personalPicks: false }])
      await send(fan, [{ kind: "product_view", productId: "a20" }, { kind: "not_for_me", productId: "a21" }])
      hooks.noteSaved("femi", "a22", true)
      await idle()
      assert.equal((await rowsOf("femi")).length, n)
      assert.deepEqual(await wholeFeed(fan, 41), await plain(41))
      await patch(fan, { personalPicks: true })
      assert.notDeepEqual(await wholeFeed(fan, 41), await plain(41), "back on: their own order again")
      // Off when someone signs in on a browser with a history: it is deleted, not joined.
      const j = jar()
      await send(j, [{ kind: "product_view", productId: "a23" }])
      const [anon] = await d.select({ id: A.personId }).from(A).where(and(eq(A.kind, "product_view"), eq(A.productId, "a23")))
      await activity.setPersonalPicks("hana", false)
      await activity.joinActivity(anon.id, "hana")
      assert.deepEqual([await brief("hana"), await brief(anon.id)], [[], []])
      await activity.setPersonalPicks("hana", true)
    })

    await check(CHECKS[15], async () => {
      assert.equal((await read(jar())).status, 401)
      assert.equal((await patch(jar(), { personalPicks: false })).status, 401)
      for (const bad of [{}, { personalPicks: "no" }, { personalPicks: true, userId: "ada" }]) assert.equal((await patch(fan, bad)).status, 400)
      const studio = jar()
      await signIn(studio, "brand", "maker", "ab1")
      assert.equal((await read(studio)).status, 401, "a Studio session isn't a shopper's")
      assert.deepEqual(await activity.personalPicks("ada"), { personalPicks: true })
    })

    await check(CHECKS[16], async () => {
      const other = (await rowsOf("maker")).length
      await send(fan, [{ kind: "not_for_me", productId: "a24" }])
      const res = await call(fan, "DELETE", "/api/activity", DELETE as never, undefined, { json: true })
      assert.deepEqual([res.status, await res.json()], [200, { ok: true }])
      await idle()
      assert.equal((await rowsOf("femi")).length, 0)
      assert.equal((await d.select().from(hiddenPieces).where(eq(hiddenPieces.personId, "femi"))).length, 0)
      assert.equal((await d.select().from(personLikes).where(eq(personLikes.personId, "femi"))).length, 0)
      assert.deepEqual(await wholeFeed(fan, 21), await plain(21), "and the feed they had open forgets it too")
      assert.equal((await rowsOf("maker")).length, other)
      // Signed out: the browser's own.
      const j = jar()
      await send(j, [{ kind: "product_view", productId: "a25" }])
      assert.equal((await d.select().from(A).where(eq(A.productId, "a25"))).length, 1)
      await call(j, "DELETE", "/api/activity", DELETE as never, undefined, { json: true })
      assert.equal((await d.select().from(A).where(eq(A.productId, "a25"))).length, 0)
      assert.equal((await call(j, "DELETE", "/api/activity", DELETE as never, undefined, { headers: { origin: "https://elsewhere.example" }, json: true })).status, 403)
    })

    await check(CHECKS[17], async () => {
      const j = jar()
      await signIn(j, "shopper", "ike")
      for (let i = 0; i < 40; i++) assert.equal((await send(j, [{ kind: "share", productId: all[i] }])).status, 204)
      const n = (await rowsOf("ike")).length
      assert.ok(n >= 30 && n < 40, `${n} of 40 batches in a minute`)
    })

    await check(CHECKS[18], async () => {
      const { rateLimitBuckets: R } = await import("../db/schema")
      const day = new Date(now).toISOString().slice(0, 10)
      const hours = (n: number) => new Date(Date.now() - n * 3600_000).toISOString()
      // Fifty views a batch, each on its own hour: the most rows a script can ask for.
      const flood = (from: number) => Array.from({ length: 50 }, (_, i) => ({ kind: "product_view", productId: all[(from + i) % 80], seconds: 9, at: hours(1 + ((from + i) % 46)) }))
      await person("jo")
      const j = jar()
      await signIn(j, "shopper", "jo")
      for (let i = 0; i < 45; i++) {
        resetWindows("activity:")
        assert.equal((await send(j, flood(i * 37))).status, 204)
      }
      const n = (await rowsOf("jo")).length
      assert.ok(n > 500 && n <= 1500, `${n} rows from one person in a day`)
      // What they say about a piece has room of its own.
      resetWindows("activity:")
      await send(j, [{ kind: "not_for_me", productId: "a44" }])
      assert.ok((await brief("jo")).includes("not_for_me:a44"))
      // One address with a new cookie every time: once its day is used up, nothing more is kept.
      const ip = "192.0.2.77"
      const count = async () => (await d.select({ n: sql<number>`count(*)::int` }).from(A))[0].n
      resetWindows("activity:")
      const before = await count()
      await send(jar(), [{ kind: "product_view", productId: "a45" }], { ip })
      assert.equal(await count(), before + 1)
      const used = await d.update(R).set({ count: 10_000 }).where(and(sql`${R.key} like 'activity:ip:%'`, sql`${R.key} like ${`%${day}`}`)).returning({ key: R.key })
      assert.ok(used.length > 0, "an address has a daily count")
      await send(jar(), [{ kind: "product_view", productId: "a46" }], { ip })
      assert.equal(await count(), before + 1, "a new cookie is no way round it")
      // The signed-in people behind that address have an allowance of their own.
      await person("kay")
      const k = jar()
      await signIn(k, "shopper", "kay")
      await send(k, [{ kind: "product_view", productId: "a46" }], { ip })
      assert.deepEqual(await brief("kay"), ["product_view:a46"])
      // Even once that is used up too, what an account says about a piece counts.
      await d.update(R).set({ count: 10_000 }).where(sql`${R.key} like 'activity:ip:in:%'`)
      await send(k, [{ kind: "product_view", productId: "a47" }, { kind: "not_for_me", productId: "a48" }], { ip })
      assert.deepEqual((await brief("kay")).sort(), ["not_for_me:a48", "product_view:a46"])
      await d.delete(R).where(sql`${R.key} like 'activity:%'`)
      for (const id of ["jo", "kay"]) await activity.clearActivity([id])
    })

    await check(CHECKS[19], async () => {
      await person("lee")
      const j = jar()
      await signIn(j, "shopper", "lee")
      const back = new Date(Date.now() - 40 * 3600_000).toISOString()
      for (let i = 0; i < 3; i++) await send(j, [{ kind: "seen", productId: "a50", at: back }, { kind: "seen", productId: "a51", at: back }])
      await send(j, [{ kind: "seen", productId: "a50" }])
      const rows = (await rowsOf("lee")).map((r) => [r.productId, r.count, r.at.toISOString().slice(0, 10)]).sort()
      const today = new Date().toISOString().slice(0, 10)
      assert.deepEqual(rows, [["a50", 1, today], ["a50", 3, back.slice(0, 10)], ["a51", 3, back.slice(0, 10)]].sort())
      // A view and a search sent late, and sent again, are one each too.
      for (let i = 0; i < 3; i++) await send(j, [{ kind: "product_view", productId: "a52", seconds: 5 + i, at: back }, { kind: "search", query: "late one", at: back }])
      assert.deepEqual((await rowsOf("lee")).filter((r) => r.kind !== "seen").map((r) => [r.kind, r.seconds]).sort(), [["product_view", 7], ["search", null]])
      // Seen signed out and in on the same day: the join adds up, it doesn't clash.
      const b = jar()
      await send(b, [{ kind: "seen", productId: "a50" }, { kind: "seen", productId: "a53" }])
      const [anon] = await d.select({ id: A.personId }).from(A).where(eq(A.productId, "a53"))
      await activity.joinActivity(anon.id, "lee")
      assert.deepEqual((await rowsOf("lee")).filter((r) => r.kind === "seen" && r.at.toISOString().slice(0, 10) === today).map((r) => [r.productId, r.count]).sort(), [["a50", 2], ["a53", 1]])
      assert.deepEqual(await brief(anon.id), [])
      await activity.clearActivity(["lee"])
    })

    await check(CHECKS[20], async () => {
      await person("mo")
      const j = jar()
      await signIn(j, "shopper", "mo")
      await send(j, [...Array.from({ length: 24 }, (_, i) => ({ kind: "search", query: `made up ${i}` })), ...all.slice(0, 24).map((productId) => ({ kind: "share", productId }))])
      assert.deepEqual((await brief("mo")).sort(), [...[19, 20, 21, 22, 23].map((i) => `search:made up ${i}`), ...all.slice(19, 24).map((id) => `share:${id}`)].sort())
      // Asked for more like the same piece ten times: one row.
      for (let i = 0; i < 3; i++) await send(j, [{ kind: "more_like_this", productId: "a60" }])
      assert.equal((await brief("mo")).filter((x) => x === "more_like_this:a60").length, 1)
      await activity.clearActivity(["mo"])
    })

    await check(CHECKS[21], async () => {
      // No cookie, and no room left to be given one: refused before it counts against everyone.
      for (let i = 0; i < 7000; i++) await send(jar(), [{ kind: "share", brandId: "nope" }], { ip: "192.0.2.9" })
      await person("nan")
      const j = jar()
      await signIn(j, "shopper", "nan")
      await send(j, [{ kind: "product_view", productId: "a47", seconds: 20 }], { ip: "192.0.2.10" })
      assert.deepEqual(await brief("nan"), ["product_view:a47"])
    })

    const like = (who: string, productId: string, kind = "save") => activity.recordOwn(who, kind as never, { productIds: [productId] }, null)
    await check(CHECKS[22], async () => {
      await d.delete(A)
      const five = ["ada", "bola", "chi", "dayo", "efe"]
      for (const who of five.slice(0, 4)) for (const id of ["a30", "a31"]) await like(who, id)
      assert.deepEqual(await activity.findAlsoLiked("a30"), [], "four people, none of whom bought it, say nothing")
      await like("efe", "a30")
      await like("efe", "a31")
      await like("efe", "a32")
      assert.deepEqual(await activity.findAlsoLiked("a30"), ["a31"], "a32 is one person's own choice")
      await like("bola", "a31", "unsave")
      assert.deepEqual(await activity.findAlsoLiked("a30"), [], "taken off a list, it is no longer liked")
      // Three are enough when two of them paid for it.
      for (const who of ["ada", "chi", "dayo"]) await like(who, "a34", who === "dayo" ? "bag_add" : "purchase")
      assert.deepEqual(await activity.findAlsoLiked("a30"), ["a34"])
      await activity.recordAnswer("ada", "a34", "disliked", null)
      assert.deepEqual(await activity.findAlsoLiked("a30"), [], "sent back a Not for me after delivery")
    })

    await check(CHECKS[23], async () => {
      await d.delete(A)
      for (const who of ["ada", "bola", "chi", "dayo"]) for (const id of ["a30", "a31"]) await like(who, id)
      const both = async (who: string) => {
        for (const id of ["a30", "a31"]) await like(who, id)
        const r = await activity.findAlsoLiked("a30")
        await d.delete(A).where(eq(A.personId, who))
        return r
      }
      assert.deepEqual(await both("efe"), ["a31"], "a fifth, like anyone")
      await person("fresh1", { createdAt: new Date(Date.now() - DAY) })
      assert.deepEqual(await both("fresh1"), [], "an account made yesterday")
      await person("held1", { status: "restricted" })
      assert.deepEqual(await both("held1"), [], "a restricted account")
      assert.deepEqual(await both("anon_x1"), [], "a signed-out browser")
      for (const id of ["a30", "a31"]) await like("efe", id)
      await activity.setPersonalPicks("efe", false)
      assert.deepEqual(await activity.findAlsoLiked("a30"), [], "someone who switched Personal picks off since")
      await activity.setPersonalPicks("efe", true)
      assert.deepEqual(await activity.findAlsoLiked("a30"), ["a31"])
      // What a page or a script can send costs nothing, so it says nothing here.
      const taps = ["share", "more_like_this"].flatMap((kind) => ["a30", "a33"].map((productId) => ({ kind, productId })))
      for (const who of ["ada", "bola", "chi", "dayo", "efe"]) {
        const j = jar()
        await signIn(j, "shopper", who)
        await send(j, taps)
      }
      assert.deepEqual(await activity.findAlsoLiked("a30"), ["a31"])
      await idle()
    })

    await check(CHECKS[24], async () => {
      assert.deepEqual(activity.alsoLiked("a30"), [], "nothing known yet: the page goes on with today's rule")
      await activity.alsoLikedIdle()
      assert.deepEqual(activity.alsoLiked("a30"), ["a31"])
    })

    await check(CHECKS[25], async () => {
      const { addLine } = await import("../cart")
      const count = async () => (await d.select({ n: sql<number>`count(*)::int` }).from(A).where(eq(A.kind, "bag_add")))[0].n
      const add = async (j: Jar, variantId: string, key: string, o?: Opts) => {
        const was = await count()
        await call(j, "POST", "/x", (async () => (await addLine({ kind: "anon", anonKey: key.repeat(22) }, variantId, 1), new Response(null))) as never, "{}", o)
        await idle()
        return (await count()) - was
      }
      const browser = async () => {
        const j = jar()
        await send(j, [{ kind: "product_view", productId: "a48" }])
        return j
      }
      // a01 is ab1's: signed out of the shop, but in to that brand's Studio.
      const studio = await browser()
      await signIn(studio, "brand", "maker", "ab1")
      assert.equal(await add(studio, "a01_v", "s"), 0, "their own brand's piece")
      assert.equal(await add(studio, "a02_v", "s"), 1, "another brand's counts like anyone's")
      const admin = await browser()
      await signIn(admin, "admin", "boss")
      assert.equal(await add(admin, "a02_v", "t"), 0, "signed in to the Control Center")
      assert.equal(await add(await browser(), "a02_v", "u", { ua: "python-requests/2.32" }), 0, "a script")
      assert.equal(await add(await browser(), "a02_v", "v"), 1)
    })

    await check(CHECKS[26], async () => {
      await piece("a_new1", "ab6", "jewelry", 0)
      await piece("a_new2", "ab6", "jewelry", 0)
      const count = async (id: string) => {
        return (await picksFor([id], new Date(now - 3600_000), new Date())).get(id)!.count
      }
      await activity.clearActivity(["ada"])
      const base = await count("ada")
      const rings = all.filter((id) => cat[id] === "jewelry").slice(0, 3)
      await activity.recordBatch(rings.map((productId) => ({ kind: "more_like_this", at: new Date(), productId, brandId: null, query: null, results: null, categorySlug: null, seconds: null, source: null })), { userId: "ada" }, "desktop")
      await idle()
      assert.equal(await count("ada"), base + 2)
      await activity.recordBatch([{ kind: "not_for_me", at: new Date(), productId: "a_new1", brandId: null, query: null, results: null, categorySlug: null, seconds: null, source: null }], { userId: "ada" }, "desktop")
      await idle()
      assert.equal(await count("ada"), base + 1)
      await activity.setPersonalPicks("ada", false)
      assert.equal(await count("ada"), base)
      await activity.setPersonalPicks("ada", true)
    })

    await check(CHECKS[27], async () => {
      const { ingestSignalDetailed } = await import("../signals")
      const { chartEvents } = await import("../db/schema")
      await person("ola")
      const j = jar()
      await signIn(j, "shopper", "ola")
      const count = async () => (await picksFor(["ola"], new Date(now - 3600_000), new Date())).get("ola")!.count
      const base = await count()
      // As a product page does it: one for Charts, one for what they see.
      await call(j, "POST", "/x", (async () => (await ingestSignalDetailed({ kind: "product_view", productId: "a03" }, { actorKind: "shopper", actorId: "ola" } as never), new Response(null))) as never, "{}")
      await piece("a_new3", "ab7", cat.a03, 0)
      await send(j, [{ kind: "product_view", productId: "a03", seconds: 20 }])
      await idle()
      assert.equal(await count(), base + 1, "a new piece in the category they looked at")
      assert.equal((await call(j, "DELETE", "/api/activity", DELETE as never, undefined, { json: true })).status, 200)
      await idle()
      assert.equal(await count(), base)
      assert.equal((await d.select().from(chartEvents).where(eq(chartEvents.actorId, "ola"))).length, 1, "the charts' own row is left alone")
    })

    await check(CHECKS[28], async () => {
      const old = new Date(Date.now() - 181 * DAY)
      const kept = new Date(Date.now() - 179 * DAY)
      await d.insert(A).values([{ personId: "ada", kind: "share", productId: "a40", at: old }, { personId: "ada", kind: "share", productId: "a41", at: kept }] as never)
      await d.insert(hiddenPieces).values([{ personId: "anon_old", productId: "a40", at: old }, { personId: "bola", productId: "a40", at: old }])
      assert.equal(await activity.purgeActivity(), 1)
      assert.ok((await brief("ada")).includes("share:a41"))
      assert.deepEqual((await d.select({ p: hiddenPieces.personId }).from(hiddenPieces).where(eq(hiddenPieces.productId, "a40"))).map((h) => h.p), ["bola"], "an account's stay hidden")
      const others = (await d.select({ n: sql<number>`count(*)::int` }).from(A).where(sql`${A.personId} <> 'ada'`))[0].n
      assert.ok((await withTx((tx) => activity.eraseCustomerData(tx, "ada"))).erased > 0)
      assert.deepEqual([(await rowsOf("ada")).length, (await d.select().from(personLikes).where(eq(personLikes.personId, "ada"))).length], [0, 0])
      assert.equal((await d.select({ n: sql<number>`count(*)::int` }).from(A))[0].n, others)
      const { hookModules } = (await import("../auth/erasure")) as unknown as { hookModules?: Record<string, unknown> }
      if (hookModules) assert.ok("activity" in hookModules)
    })

    await check(CHECKS[29], async () => {
      const { accountDeletions } = await import("../db/schema/identity")
      // Asked for, then done: the row stays, without a name.
      await person("pat")
      await d.insert(accountDeletions).values({ id: "del_pat", userId: "pat", status: "pending", scheduledFor: new Date() } as never)
      hooks.notePurchase("pat", ["a08_v"])
      await idle()
      assert.deepEqual(await brief("pat"), [])
      await person("quin", { status: "suspended", name: "Deleted shopper" })
      hooks.notePurchase("quin", ["a08_v"])
      await idle()
      assert.deepEqual(await brief("quin"), [])
    })

    await check(CHECKS[30], async () => {
      // Only the follow sent through the charts' own path is there; no batch adds one.
      const before = await chartRows()
      const j = jar()
      await signIn(j, "shopper", "bola")
      await send(j, [{ kind: "product_view", productId: "a50", seconds: 60 }, { kind: "share", productId: "a50" }])
      await idle()
      assert.equal((await chartRows()).n, before.n)
    })

    const { rateLimitBuckets: R } = await import("../db/schema")
    const { yard } = await import("../state")
    const counted = async (prefix: string) => (await d.select({ key: R.key, count: R.count }).from(R).where(sql`${R.key} like ${`${prefix}%`}`)).map((r) => r.count)
    const forgetDay = () => d.delete(R).where(sql`${R.key} like 'activity:%'`)
    const total = async () => (await d.select({ n: sql<number>`count(*)::int` }).from(A))[0].n
    const seenAll = (from: number) => all.slice(from, from + 40).map((productId) => ({ kind: "seen", productId }))

    await check(CHECKS[31], async () => {
      await forgetDay()
      const j = jar()
      const ip = "192.0.2.31"
      const before = await total()
      for (let i = 0; i < 10; i++) await send(j, seenAll(0), { ip })
      assert.equal((await total()) - before, 40)
      assert.deepEqual([await counted("activity:ip:out:"), await counted("activity:signed-out:2")], [[40], [40]], "400 events, 40 rows")
      // A view is one more; the same view sent longer isn't.
      for (const seconds of [3, 9]) await send(j, [{ kind: "product_view", productId: "a60", seconds }], { ip })
      assert.deepEqual(await counted("activity:ip:out:"), [41])
    })

    await check(CHECKS[32], async () => {
      const ip = "192.0.2.31"
      await d.update(R).set({ count: 10_000 }).where(sql`${R.key} like 'activity:ip:out:%'`)
      await d.update(R).set({ count: 400_000 }).where(sql`${R.key} like 'activity:signed-out:2%'`)
      const j = jar()
      await send(j, [{ kind: "product_view", productId: "a61" }, { kind: "not_for_me", productId: "a62" }], { ip })
      assert.deepEqual((await d.select({ kind: A.kind }).from(A).where(sql`${A.productId} in ('a61', 'a62') and ${A.personId} like 'anon_%'`)).map((r) => r.kind), ["not_for_me"])
      assert.ok(!(await wholeFeed(j, 61)).includes("a62"), "and out of her feed")
    })

    await check(CHECKS[33], async () => {
      const { ipBlock } = await import("../http/request")
      for (const [ip, block] of [
        ["102.89.2.77", "102.89.2.77"],
        ["2c0f:f5c0:12:3400::1", "2c0f:f5c0:12:3400::/64"],
        ["2C0F:F5C0:0012:3400:a:b:c:d", "2c0f:f5c0:12:3400::/64"],
        ["2c0f::1", "2c0f:0:0:0::/64"],
        ["2001:db8:1::a:b:c:d", "2001:db8:1:0::/64"],
        ["::1", "0:0:0:0::/64"],
      ])
        assert.equal(ipBlock(ip), block, ip)
      await forgetDay()
      for (const end of ["1", "2", "a:b:c:d"]) await send(jar(), [{ kind: "seen", productId: "a63" }], { ip: end === "a:b:c:d" ? `2c0f:f5c0:12:3400:${end}` : `2c0f:f5c0:12:3400::${end}` })
      assert.deepEqual(await counted("activity:ip:out:"), [3], "three browsers, one line")
      await send(jar(), [{ kind: "seen", productId: "a63" }], { ip: "2c0f:f5c0:12:3401::1" })
      assert.deepEqual((await counted("activity:ip:out:")).sort(), [1, 3], "next door has its own")
    })

    await check(CHECKS[34], async () => {
      const { turns } = await import("./turns")
      const inTurn = turns("test", { atOnce: 2, waiting: 5, each: 2 })
      let running = 0
      let most = 0
      const ran: number[] = []
      const work = (n: number) => async () => {
        most = Math.max(most, ++running)
        await new Promise((r) => setTimeout(r, 5))
        running--
        ran.push(n)
        if (n === 0) throw new Error("this one fails")
      }
      const got = await Promise.allSettled([...Array.from({ length: 6 }, (_, n) => inTurn(work(n), "one address")), inTurn(work(6), "another"), ...[7, 8, 9].map((n) => inTurn(work(n)))])
      assert.equal(most, 2)
      assert.deepEqual(got.map((g) => (g.status === "fulfilled" ? g.value : "failed")), ["failed", true, true, true, false, false, true, true, true, false], "two at once, two of an address waiting, five in all")
      assert.deepEqual(ran.sort(), [0, 1, 2, 3, 6, 7, 8], "a failure hands its turn on")
      assert.equal(await inTurn(work(10)), true, "and the place is free again")

      // The route: while two batches are being stored the next waits, and past a hundred it is dropped.
      const line = (yard.slots as Record<string, { running: number; waiting: { who: string | null; go: () => void }[] }>)["turns:activity:batches"]
      assert.deepEqual([line.running, line.waiting.length], [0, 0])
      await person("ria")
      const j = jar()
      await signIn(j, "shopper", "ria")
      line.running = 2
      const waits = send(j, [{ kind: "product_view", productId: "a64" }])
      while (!line.waiting.length) await new Promise((r) => setTimeout(r, 1))
      const [first] = line.waiting
      try {
        assert.deepEqual(await brief("ria"), [])
        line.waiting.push(...Array.from({ length: 99 }, () => ({ who: null, go: () => {} })))
        assert.equal((await send(j, [{ kind: "product_view", productId: "a65" }])).status, 204)
      } finally {
        line.waiting.length = 0
        first.go()
      }
      assert.equal((await waits).status, 204)
      line.running = 0
      assert.deepEqual(await brief("ria"), ["product_view:a64"])
    })

    await check(CHECKS[35], async () => {
      await person("sam")
      const at = (hour: number) => new Date(Date.UTC(2026, 10, 3, hour))
      for (let hour = 1; hour < 20; hour++) for (const kind of ["save", "unsave", "bag_add"] as const) await activity.recordOwn("sam", kind, { productIds: ["a66"] }, hour < 10 ? "phone" : "desktop", at(hour))
      for (const kind of ["follow", "unfollow", "follow"] as const) await activity.recordOwn("sam", kind, { brandId: "ab2" }, "phone", at(20))
      const rows = await rowsOf("sam")
      assert.deepEqual(rows.map((r) => [r.kind, r.at.getUTCHours(), r.device]), [["save", 19, "desktop"], ["unsave", 19, "desktop"], ["bag_add", 19, "desktop"], ["follow", 20, "phone"], ["unfollow", 20, "phone"]], "with the time of the last")
      // Another piece, another brand, and the next day are rows of their own; so is every purchase.
      await activity.recordOwn("sam", "save", { productIds: ["a66", "a67"] }, "phone", at(23))
      await activity.recordOwn("sam", "follow", { brandId: "ab3" }, "phone", at(23))
      await activity.recordOwn("sam", "save", { productIds: ["a66"] }, "phone", at(25))
      for (const hour of [21, 22]) await activity.recordOwn("sam", "purchase", { productIds: ["a66"] }, null, at(hour))
      assert.equal((await rowsOf("sam")).length, rows.length + 5)
    })

    await check(CHECKS[36], async () => {
      await forgetDay()
      const before = await total()
      await activity.recordOwn("anon_bagger", "bag_add", { productIds: ["a68"] }, "phone")
      await activity.recordOwn("anon_bagger", "bag_add", { productIds: ["a68"] }, "phone")
      assert.deepEqual(await counted("activity:signed-out:2"), [1])
      await d.update(R).set({ count: 400_000 }).where(sql`${R.key} like 'activity:signed-out:2%'`)
      await activity.recordOwn("anon_bagger", "bag_add", { productIds: ["a69"] }, "phone")
      await activity.recordOwn("sam", "bag_add", { productIds: ["a69"] }, "phone")
      assert.equal((await total()) - before, 2, "a shopper's own counts as ever")
      await forgetDay()
    })

    await check(CHECKS[37], async () => {
      await idle()
      const crowd = Array.from({ length: 12 }, (_, i) => `anon_crowd${i}`)
      for (const id of crowd) await activity.recordOwn(id, "bag_add", { productIds: ["a70"] }, "phone")
      const done = async () => (await d.select().from(personLikes).where(sql`${personLikes.personId} like 'anon_crowd%'`)).filter((l) => l.likes && !l.dirtyAt).length
      const line = (yard.slots as Record<string, { running: number; waiting: { go: () => void }[] }>)["turns:activity:likes"]
      // Someone else's are being worked out when all twelve come due.
      line.running = 1
      try {
        for (const end = Date.now() + 5000; line.waiting.length < 12 && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20))
        assert.deepEqual([line.running, line.waiting.length, await done()], [1, 12, 0])
      } finally {
        line.waiting.shift()?.go()
      }
      await activity.activityIdle()
      assert.deepEqual([line.running, line.waiting.length, await done()], [0, 0, 12])
    })

    await check(CHECKS[38], async () => {
      const { accountDeletions } = await import("../db/schema/identity")
      const { feedback } = await import("../db/schema/feedback")
      const { sendFeedback } = await import("../feedback")
      const { purgeExpired } = await import("../schedulers")
      // As a release from before these tables does it: the deletion is done, and they were never asked.
      for (const id of ["tola", "uche"]) {
        await person(id)
        await activity.recordOwn(id, "save", { productIds: ["a71"] }, "phone")
        await d.insert(hiddenPieces).values({ personId: id, productId: "a72" })
        await sendFeedback({ kind: "shopper", userId: id }, { kind: "idea", message: "call me on 0801" }, "phone")
      }
      await idle()
      await d.insert(accountDeletions).values([
        { id: "del_tola", userId: "tola", status: "completed", scheduledFor: new Date(), completedAt: new Date() },
        { id: "del_uche", userId: "uche", status: "failed", scheduledFor: new Date() },
      ] as never)
      const left = async (id: string) => [
        (await rowsOf(id)).length,
        (await d.select().from(personLikes).where(eq(personLikes.personId, id))).length,
        (await d.select().from(hiddenPieces).where(eq(hiddenPieces.personId, id))).length,
        (await d.select().from(feedback).where(eq(feedback.userId, id))).length,
      ]
      assert.deepEqual(await left("tola"), [1, 1, 1, 1])
      await purgeExpired()
      assert.deepEqual([await left("tola"), await left("uche")], [[0, 0, 0, 0], [1, 1, 1, 1]])
    })

    await check(CHECKS[39], async () => {
      await person("vic")
      const j = jar()
      await send(j, [{ kind: "seen", productId: "a73" }, { kind: "product_view", productId: "a74" }, { kind: "not_for_me", productId: "a75" }])
      const [anon] = await d.select({ id: A.personId }).from(A).where(eq(A.productId, "a73"))
      // The test database runs one transaction at a time, so a trigger stands in for the other
      // device's batch, landing right after the join has dealt with what was seen on both.
      const today = new Date(Math.floor(Date.now() / DAY) * DAY).toISOString()
      await d.execute(sql.raw(`create function other_device() returns trigger language plpgsql as $$ begin
        insert into activity_events (person_id, kind, at, product_id, device) values ('vic', 'seen', '${today}', 'a73', 'phone')
        on conflict (person_id, product_id, at) where kind = 'seen' do update set count = activity_events.count + 1;
        return null; end $$`))
      await d.execute(sql.raw("create trigger other_device after delete on activity_events for each statement execute function other_device()"))
      try {
        await activity.joinActivity(anon.id, "vic")
      } finally {
        await d.execute(sql.raw("drop function other_device() cascade"))
      }
      assert.deepEqual((await rowsOf("vic")).map((r) => `${r.kind}:${r.productId}:${r.count}`).sort(), ["not_for_me:a75:1", "product_view:a74:1", "seen:a73:2"])
      assert.deepEqual([await brief(anon.id), (await d.select().from(hiddenPieces).where(eq(hiddenPieces.personId, "vic"))).length], [[], 1])
    })
    return out
  }

  ;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage
  import("next/dist/server/app-render/work-async-storage.external")
    .then(({ workAsyncStorage }) => workAsyncStorage.run({ route: "/api/activity", forceStatic: true } as never, run))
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
