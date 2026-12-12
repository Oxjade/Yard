import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * Session renewal (src/server/auth/session.ts), on a real throwaway database in a child under the
 * react-server condition (the auth modules are server-only), through the real route handlers in a
 * real request scope (cookies() reads the request's cookies; the Set-Cookie headers it writes are
 * captured):
 *  - time-based renewal keeps the SAME token: the same cookie value with a fresh Max-Age, the idle
 *    expiry moved forward, never a new token hash and never the in-memory grace map;
 *  - a client that never received the renewal response (a timeout, a cancelled request, an app
 *    killed, a restart that empties the grace map) is still signed in with the cookie it holds;
 *  - a Server Component (cookies are read-only there) leaves the session as it was, and never undoes
 *    a renewal another request made meanwhile (renewal is a compare-and-swap on last seen);
 *  - GET /api/pages/access (the proxy's page gate) reads without renewing;
 *  - idle and absolute limits still end sessions, and renewal never passes the absolute expiry;
 *  - a brand switch still rotates: a new token, the old one honoured for the grace period only.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.SESSION_RENEWAL_CHILD

const HOUR = 3600_000
const DAY = 24 * HOUR

type Cookie = { name: string; value: string; maxAge: number | null }
type Row = { tokenHash: string; lastSeenAt: number; idleExpiresAt: number; absoluteExpiresAt: number; activeBrandId: string | null } | null

type Result = {
  now: number
  cookieName: { shopper: string; brand: string; admin: string }
  policy: { shopper: { idleMs: number; absoluteMs: number; renewMs: number }; brand: { idleMs: number; absoluteMs: number; renewMs: number }; admin: { idleMs: number; absoluteMs: number; renewMs: number } }
  shopper: {
    signIn: Cookie
    hashAtSignIn: string
    beforeRenewal: Row
    renewal: { status: number; shopperId: string | null; set: Cookie[]; at: number }
    afterRenewal: Row
    graceEntriesAfterRenewal: number
    lostResponse: { status: number; shopperId: string | null; set: Cookie[] }
    secondRenewal: { set: Cookie[]; row: Row }
    secondLost: { shopperId: string | null }
    early: { set: Cookie[]; lastSeenUnchanged: boolean }
  }
  serverComponent: { found: boolean; set: Cookie[]; threw: string | null; before: Row; after: Row; thenRoute: { set: Cookie[]; row: Row } }
  race: { before: Row; route: { set: Cookie[]; row: Row }; sc: { found: boolean; set: Cookie[] }; after: Row; signInValue: string }
  admin: {
    signIn: Cookie
    hashAtSignIn: string
    aged: Row
    access: { status: number; body: unknown; set: Cookie[]; row: Row }
    session: { adminId: string | null; set: Cookie[]; row: Row; at: number }
  }
  absolute: {
    capped: { set: Cookie[]; row: Row; at: number; signInValue: string }
    expired: { shopperId: string | null; set: Cookie[]; rowGone: boolean }
    idleExpired: { shopperId: string | null; rowGone: boolean }
  }
  brandSwitch: {
    signIn: Cookie
    status: number
    profileBrand: string | null
    set: Cookie[]
    row: Row
    newTokenMatchesRow: boolean
    oldWithinGrace: string | null
    oldAfterGrace: string | null
    newAfterGrace: string | null
  }
}

function parseSetCookie(line: string): Cookie {
  const [pair, ...attrs] = line.split(";").map((s) => s.trim())
  const eq = pair.indexOf("=")
  const maxAge = attrs.find((a) => /^max-age=/i.test(a))
  return { name: pair.slice(0, eq), value: decodeURIComponent(pair.slice(eq + 1)), maxAge: maxAge ? Number(maxAge.split("=")[1]) : null }
}

if (!CHILD) {
  describe("session renewal keeps the token; only a brand switch rotates it (real database, real routes)", () => {
    let r: Result
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-session-renewal-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, SESSION_RENEWAL_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
          encoding: "utf8",
          timeout: 240_000,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("RESULT ")).pop()
        assert.ok(line, `child printed no result:\n${out.slice(-3000)}`)
        r = JSON.parse(line.slice(7)) as Result
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it("lifetimes per actor are unchanged (shopper 30 d idle / 90 d absolute, brand 7 d / 7 d, admin 12 h / 7 d)", () => {
      assert.deepEqual(r.policy.shopper, { idleMs: 30 * DAY, absoluteMs: 90 * DAY, renewMs: DAY })
      assert.deepEqual(r.policy.brand, { idleMs: 7 * DAY, absoluteMs: 7 * DAY, renewMs: DAY })
      assert.deepEqual(r.policy.admin, { idleMs: 12 * HOUR, absoluteMs: 7 * DAY, renewMs: HOUR })
    })

    it("a renewal due (a day after last seen) keeps the token: the same cookie value with a fresh Max-Age, the idle expiry moved forward", () => {
      const s = r.shopper
      assert.equal(s.renewal.status, 200)
      assert.equal(s.renewal.shopperId, "u_sk_shop")
      assert.equal(s.renewal.set.length, 1, JSON.stringify(s.renewal.set))
      const [c] = s.renewal.set
      assert.equal(c.name, r.cookieName.shopper)
      assert.equal(c.value, s.signIn.value, "the renewal re-sends the cookie the client already holds")
      assert.ok(Math.abs((c.maxAge ?? 0) - 30 * 86_400) <= 5, `Max-Age ${c.maxAge}`)
      assert.equal(s.afterRenewal?.tokenHash, s.hashAtSignIn, "no new token hash")
      assert.ok(s.beforeRenewal && s.afterRenewal)
      assert.ok(Math.abs(s.afterRenewal.lastSeenAt - s.renewal.at) <= 5000, "last seen is now")
      assert.ok(Math.abs(s.afterRenewal.idleExpiresAt - (s.renewal.at + 30 * DAY)) <= 5000, "idle expiry is now + 30 days")
      assert.ok(s.afterRenewal.idleExpiresAt > s.beforeRenewal.idleExpiresAt)
      assert.equal(s.afterRenewal.absoluteExpiresAt, s.beforeRenewal.absoluteExpiresAt, "the absolute expiry never moves")
      assert.equal(s.graceEntriesAfterRenewal, 0, "renewal doesn't depend on the in-memory grace map")
    })

    it("a client that never received the renewal response stays signed in with the cookie it holds, after a restart emptied the grace map", () => {
      const s = r.shopper
      assert.equal(s.lostResponse.status, 200)
      assert.equal(s.lostResponse.shopperId, "u_sk_shop")
      assert.deepEqual(s.lostResponse.set, [], "nothing more to renew")
      // A second renewal a day later, its response also lost: the sign-in cookie still works.
      assert.equal(s.secondRenewal.set[0]?.value, s.signIn.value)
      assert.equal(s.secondRenewal.row?.tokenHash, s.hashAtSignIn)
      assert.equal(s.secondLost.shopperId, "u_sk_shop")
    })

    it("before a renewal is due nothing is written and no cookie is set", () => {
      assert.deepEqual(r.shopper.early.set, [])
      assert.equal(r.shopper.early.lastSeenUnchanged, true)
    })

    it("in a Server Component (read-only cookies) the session reads as signed in and is left exactly as it was; the next Route Handler renews it", () => {
      const sc = r.serverComponent
      assert.equal(sc.threw, null)
      assert.equal(sc.found, true)
      assert.deepEqual(sc.set, [])
      assert.deepEqual(sc.after, sc.before, "the expiry is put back: the database never runs ahead of the cookie")
      assert.equal(sc.thenRoute.set.length, 1)
      assert.equal(sc.thenRoute.row?.tokenHash, sc.before?.tokenHash)
      assert.ok((sc.thenRoute.row?.lastSeenAt ?? 0) > (sc.before?.lastSeenAt ?? 0))
    })

    it("a Server Component and a Route Handler renewing at once: the Route Handler's renewal stands (the Server Component's undo never touches it)", () => {
      const x = r.race
      assert.equal(x.route.set.length, 1)
      assert.equal(x.route.set[0].value, x.signInValue)
      assert.ok((x.route.row?.lastSeenAt ?? 0) > (x.before?.lastSeenAt ?? 0), "the Route Handler renewed")
      assert.equal(x.sc.found, true)
      assert.deepEqual(x.sc.set, [])
      assert.deepEqual(x.after, x.route.row, "the database still holds the renewal the browser's cookie matches")
    })

    it("GET /api/pages/access (the proxy's page gate) reads the admin session without renewing it; GET /api/session then renews it with the same token (12 h idle)", () => {
      const a = r.admin
      assert.equal(a.access.status, 200)
      assert.deepEqual(a.access.body, { admin: true, permitted: true, signedIn: true })
      assert.deepEqual(a.access.set, [], "no cookie the proxy could lose on the way")
      assert.deepEqual(a.access.row, a.aged, "nothing written")
      assert.equal(a.session.adminId, "u_sk_admin")
      assert.equal(a.session.set.length, 1)
      assert.equal(a.session.set[0].name, r.cookieName.admin)
      assert.equal(a.session.set[0].value, a.signIn.value)
      assert.ok(Math.abs((a.session.set[0].maxAge ?? 0) - 12 * 3600) <= 5, `Max-Age ${a.session.set[0].maxAge}`)
      assert.equal(a.session.row?.tokenHash, a.hashAtSignIn)
      assert.ok(Math.abs((a.session.row?.idleExpiresAt ?? 0) - (a.session.at + 12 * HOUR)) <= 5000)
    })

    it("renewal never passes the absolute expiry, and the absolute expiry still ends the session", () => {
      const c = r.absolute.capped
      assert.equal(c.set[0]?.value, c.signInValue, "still the same token")
      assert.equal(c.row?.idleExpiresAt, c.row?.absoluteExpiresAt, "idle expiry capped at the absolute one")
      assert.ok(Math.abs((c.set[0]?.maxAge ?? 0) * 1000 - ((c.row?.absoluteExpiresAt ?? 0) - c.at)) <= 5000, `Max-Age ${c.set[0]?.maxAge}`)
      assert.equal(r.absolute.expired.shopperId, null)
      assert.deepEqual(r.absolute.expired.set, [])
      assert.equal(r.absolute.expired.rowGone, true)
      assert.equal(r.absolute.idleExpired.shopperId, null)
      assert.equal(r.absolute.idleExpired.rowGone, true)
    })

    it("a brand switch still rotates: a new token, the old one honoured only for the grace period", () => {
      const b = r.brandSwitch
      assert.equal(b.status, 200)
      assert.equal(b.profileBrand, "b_sk_two")
      assert.equal(b.set.length, 1, JSON.stringify(b.set))
      assert.equal(b.set[0].name, r.cookieName.brand)
      assert.notEqual(b.set[0].value, b.signIn.value, "a new token")
      assert.equal(b.newTokenMatchesRow, true)
      assert.equal(b.row?.activeBrandId, "b_sk_two")
      assert.equal(b.oldWithinGrace, "b_sk_two", "a request in flight with the old cookie still finds the session")
      assert.equal(b.oldAfterGrace, null, "after the grace period the replaced token is gone")
      assert.equal(b.newAfterGrace, "b_sk_two")
    })
  })
} else {
  async function flow(): Promise<Result> {
    // As Next's server does at boot: AsyncLocalStorage on globalThis before any Next module loads.
    ;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage
    const { eq } = await import("drizzle-orm")
    const { db } = await import("../db")
    const { adminMembers, brandMembers, brands, sessions, users } = await import("../db/schema")
    const { getEnv } = await import("../env")
    const { sha256hex } = await import("../security/crypto")
    const { yard } = await import("../state")
    const { cookieName, createSession, loadSession, sessionPolicy, verifyCookieValue } = await import("./session")
    const { recordSessionAuth } = await import("./session-auth")
    const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external")
    const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external")
    const { createRequestStoreForAPI } = await import("next/dist/server/async-storage/request-store")
    const { GET: sessionGET } = await import("../../app/api/session/route")
    const { GET: accessGET } = await import("../../app/api/pages/access/route")
    const { POST: brandSwitchPOST } = await import("../../app/api/auth/brand/switch/route")
    const d = await db()
    const origin = getEnv().publicOrigin

    /** Runs `fn` in a request scope with these cookies; `render` makes cookies read-only (a Server Component). */
    const inRequest = async <T,>(url: string, cookie: string | null, fn: (req: Request) => Promise<T>, init: { method?: string; body?: unknown; render?: boolean } = {}) => {
      const headers: Record<string, string> = { "x-forwarded-for": "203.0.113.41" }
      if (cookie) headers.cookie = cookie
      if (init.method && init.method !== "GET") Object.assign(headers, { origin, "x-yard-client": "2", "content-type": "application/json" })
      const req = new Request(new URL(url, origin), { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) })
      let set: string[] = []
      const store = createRequestStoreForAPI(req as never, new URL(req.url) as never, undefined as never, ((c: string[]) => (set = c)) as never, undefined as never, undefined)
      if (init.render) (store as { phase: string }).phase = "render"
      const result = await workAsyncStorage.run({ route: new URL(req.url).pathname } as never, () => workUnitAsyncStorage.run(store as never, () => fn(req)))
      return { result, set: set.map(parseSetCookie) }
    }
    const pair = (c: Cookie) => `${c.name}=${c.value}`
    const rowOf = async (id: string): Promise<Row> => {
      const [s] = await d.select().from(sessions).where(eq(sessions.id, id))
      return s ? { tokenHash: s.tokenHash, lastSeenAt: s.lastSeenAt.getTime(), idleExpiresAt: s.idleExpiresAt.getTime(), absoluteExpiresAt: s.absoluteExpiresAt.getTime(), activeBrandId: s.activeBrandId } : null
    }
    /** Pretends the session was last seen `agoMs` ago (its idle expiry following, never past absolute). */
    const age = async (id: string, actor: "shopper" | "brand" | "admin", agoMs: number) => {
      const [s] = await d.select().from(sessions).where(eq(sessions.id, id))
      const seen = Date.now() - agoMs
      await d
        .update(sessions)
        .set({ lastSeenAt: new Date(seen), idleExpiresAt: new Date(Math.min(seen + sessionPolicy[actor].idleMs, s.absoluteExpiresAt.getTime())) })
        .where(eq(sessions.id, id))
    }
    /** What a restart does to the rotation grace map (and what 15 s does to each entry). */
    const graceMap = () => ((yard.slots ?? {}) as { rotatedSessions?: Map<string, { newHash: string; until: number }> }).rotatedSessions
    const expireGrace = () => {
      for (const v of graceMap()?.values() ?? []) v.until = Date.now() - 1
    }
    const signIn = async (actor: "shopper" | "brand" | "admin", userId: string, brandId: string | null) => {
      const { result: row, set } = await inRequest("/api/auth/sign-in", null, async () => createSession(actor, userId, brandId, {}))
      await recordSessionAuth({ sessionId: row.id, userId, method: "password", mfa: actor === "admin" })
      const c = set.find((x) => x.name === cookieName(actor))!
      return { row, cookie: c, hash: sha256hex(verifyCookieValue(c.value)!) }
    }
    const snapshot = async (cookie: string) => {
      const { result: res, set } = await inRequest("/api/session", cookie, (req) => sessionGET(req as never))
      const body = (await res.json()) as { shopper: { id: string } | null; brand: { brand?: { id: string } } | null; admin: { id: string } | null }
      return { status: res.status, body, set }
    }

    await d.insert(users).values([
      { id: "u_sk_shop", kind: "shopper", name: "Sade Shopper", email: "sk-shop@example.test", status: "active", demo: false },
      { id: "u_sk_cap", kind: "shopper", name: "Cap Shopper", email: "sk-cap@example.test", status: "active", demo: false },
      { id: "u_sk_brand", kind: "brand_staff", name: "Bayo Brand", email: "sk-brand@example.test", status: "active", demo: false },
      { id: "u_sk_admin", kind: "admin", name: "Ada Admin", email: "sk-admin@example.test", status: "active", demo: false },
    ])
    for (const id of ["b_sk_one", "b_sk_two"])
      await d.insert(brands).values({ id, handle: id.replaceAll("_", ""), name: id, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["fashion"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    await d.insert(brandMembers).values([
      { id: "bm_sk_one", brandId: "b_sk_one", userId: "u_sk_brand", role: "owner", status: "active" },
      { id: "bm_sk_two", brandId: "b_sk_two", userId: "u_sk_brand", role: "owner", status: "active" },
    ])
    await d.insert(adminMembers).values({ userId: "u_sk_admin", role: "owner", mfa: true })

    // ── Shopper: renewal keeps the token ──
    const shop = await signIn("shopper", "u_sk_shop", null)
    const cookieS = pair(shop.cookie)
    await age(shop.row.id, "shopper", 25 * HOUR)
    const beforeRenewal = await rowOf(shop.row.id)
    const renewAt = Date.now()
    const renewal = await snapshot(cookieS)
    const afterRenewal = await rowOf(shop.row.id)
    const graceEntriesAfterRenewal = graceMap()?.size ?? 0
    // The client never got that response (its Set-Cookie went nowhere), and the server restarted.
    graceMap()?.clear()
    const lostResponse = await snapshot(cookieS)
    // A day later: another renewal whose response is lost too.
    await age(shop.row.id, "shopper", 26 * HOUR)
    const second = await snapshot(cookieS)
    const secondRow = await rowOf(shop.row.id)
    graceMap()?.clear()
    const secondLost = await snapshot(cookieS)
    // Not yet due: no write, no cookie.
    await age(shop.row.id, "shopper", 2 * HOUR)
    const earlyBefore = await rowOf(shop.row.id)
    const early = await snapshot(cookieS)
    const earlyAfter = await rowOf(shop.row.id)

    // ── Server Component: cookies are read-only ──
    await age(shop.row.id, "shopper", 25 * HOUR)
    const scBefore = await rowOf(shop.row.id)
    let scThrew: string | null = null
    let scFound = false
    let scSet: Cookie[] = []
    try {
      const sc = await inRequest("/you", cookieS, async () => loadSession("shopper"), { render: true })
      scFound = !!sc.result
      scSet = sc.set
    } catch (e) {
      scThrew = String(e)
    }
    const scAfter = await rowOf(shop.row.id)
    const scRoute = await snapshot(cookieS)
    const scRouteRow = await rowOf(shop.row.id)

    // ── A Server Component and a Route Handler renew at once ──
    // Both read the row last seen 25 h ago; the Route Handler (GET /api/session) renews and sends the
    // cookie while the Server Component's renewal UPDATE is held, then the Server Component goes on.
    await age(shop.row.id, "shopper", 25 * HOUR)
    const raceBefore = await rowOf(shop.row.id)
    let raceRoute: { set: Cookie[]; row: Row } = { set: [], row: null }
    const dx = d as unknown as Record<string, unknown>
    const realUpdate = (d.update as unknown as (t: unknown) => Record<string, unknown>).bind(d)
    dx.update = (table: unknown) => {
      const b = realUpdate(table)
      if (table !== sessions) return b
      delete dx.update
      const set = (b.set as (v: unknown) => Record<string, unknown>).bind(b)
      b.set = (v: unknown) => {
        const q = set(v)
        const then = (q.then as (ok: unknown, ko: unknown) => Promise<unknown>).bind(q)
        q.then = (ok: unknown, ko: unknown) =>
          (async () => {
            const rh = await snapshot(cookieS)
            raceRoute = { set: rh.set, row: await rowOf(shop.row.id) }
          })().then(() => then(ok, ko))
        return q
      }
      return b
    }
    let raceSc: { found: boolean; set: Cookie[] }
    try {
      const sc = await inRequest("/you", cookieS, async () => loadSession("shopper"), { render: true })
      raceSc = { found: !!sc.result, set: sc.set }
    } finally {
      delete dx.update
    }
    const raceAfter = await rowOf(shop.row.id)

    // ── Admin: the page gate reads without renewing; /api/session renews (same token) ──
    const adm = await signIn("admin", "u_sk_admin", null)
    const cookieA = pair(adm.cookie)
    await age(adm.row.id, "admin", 2 * HOUR)
    const aged = await rowOf(adm.row.id)
    const access = await inRequest("/api/pages/access?area=admin&path=%2Fadmin%2Ffinance", cookieA, (req) => accessGET(req as never))
    const accessBody = await access.result.json()
    const accessRow = await rowOf(adm.row.id)
    const adminAt = Date.now()
    const adminSession = await snapshot(cookieA)
    const adminRow = await rowOf(adm.row.id)

    // ── Absolute expiry ──
    const cap = await signIn("shopper", "u_sk_cap", null)
    await d
      .update(sessions)
      .set({ lastSeenAt: new Date(Date.now() - 25 * HOUR), idleExpiresAt: new Date(Date.now() + HOUR), absoluteExpiresAt: new Date(Date.now() + 2 * HOUR) })
      .where(eq(sessions.id, cap.row.id))
    const capAt = Date.now()
    const capped = await snapshot(pair(cap.cookie))
    const cappedRow = await rowOf(cap.row.id)
    await d.update(sessions).set({ absoluteExpiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.id, cap.row.id))
    const expired = await snapshot(pair(cap.cookie))
    const expiredRow = await rowOf(cap.row.id)
    // Idle expiry: the shopper's session, unused past its idle expiry.
    await d.update(sessions).set({ idleExpiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.id, shop.row.id))
    const idleExpired = await snapshot(cookieS)
    const idleRow = await rowOf(shop.row.id)

    // ── Brand switch: rotation (a renewal is also due in the same request) ──
    const brand = await signIn("brand", "u_sk_brand", "b_sk_one")
    const cookieB = pair(brand.cookie)
    await age(brand.row.id, "brand", 25 * HOUR)
    const sw = await inRequest("/api/auth/brand/switch", cookieB, (req) => brandSwitchPOST(req as never), { method: "POST", body: { brandId: "b_sk_two" } })
    const swBody = (await sw.result.json()) as { profile?: { id?: string; brand?: { id?: string } } }
    const swRow = await rowOf(brand.row.id)
    const newCookie = sw.set.find((c) => c.name === cookieName("brand"))
    const newToken = newCookie ? verifyCookieValue(newCookie.value) : null
    const brandOf = async (cookie: string) => (await inRequest("/api/studio", cookie, async () => loadSession("brand"))).result?.activeBrandId ?? null
    const oldWithinGrace = await brandOf(cookieB)
    expireGrace()
    const oldAfterGrace = await brandOf(cookieB)
    const newAfterGrace = newCookie ? await brandOf(pair(newCookie)) : null

    const pol = (a: "shopper" | "brand" | "admin") => ({ idleMs: sessionPolicy[a].idleMs, absoluteMs: sessionPolicy[a].absoluteMs, renewMs: sessionPolicy[a].renewMs })
    return {
      now: Date.now(),
      cookieName: { shopper: cookieName("shopper"), brand: cookieName("brand"), admin: cookieName("admin") },
      policy: { shopper: pol("shopper"), brand: pol("brand"), admin: pol("admin") },
      shopper: {
        signIn: shop.cookie,
        hashAtSignIn: shop.hash,
        beforeRenewal,
        renewal: { status: renewal.status, shopperId: renewal.body.shopper?.id ?? null, set: renewal.set, at: renewAt },
        afterRenewal,
        graceEntriesAfterRenewal,
        lostResponse: { status: lostResponse.status, shopperId: lostResponse.body.shopper?.id ?? null, set: lostResponse.set },
        secondRenewal: { set: second.set, row: secondRow },
        secondLost: { shopperId: secondLost.body.shopper?.id ?? null },
        early: { set: early.set, lastSeenUnchanged: earlyBefore?.lastSeenAt === earlyAfter?.lastSeenAt && earlyBefore?.idleExpiresAt === earlyAfter?.idleExpiresAt },
      },
      serverComponent: { found: scFound, set: scSet, threw: scThrew, before: scBefore, after: scAfter, thenRoute: { set: scRoute.set, row: scRouteRow } },
      race: { before: raceBefore, route: raceRoute, sc: raceSc, after: raceAfter, signInValue: shop.cookie.value },
      admin: {
        signIn: adm.cookie,
        hashAtSignIn: adm.hash,
        aged,
        access: { status: access.result.status, body: accessBody, set: access.set, row: accessRow },
        session: { adminId: adminSession.body.admin?.id ?? null, set: adminSession.set, row: adminRow, at: adminAt },
      },
      absolute: {
        capped: { set: capped.set, row: cappedRow, at: capAt, signInValue: cap.cookie.value },
        expired: { shopperId: expired.body.shopper?.id ?? null, set: expired.set, rowGone: expiredRow === null },
        idleExpired: { shopperId: idleExpired.body.shopper?.id ?? null, rowGone: idleRow === null },
      },
      brandSwitch: {
        signIn: brand.cookie,
        status: sw.result.status,
        profileBrand: swBody.profile?.brand?.id ?? swBody.profile?.id ?? null,
        set: sw.set,
        row: swRow,
        newTokenMatchesRow: !!newToken && swRow?.tokenHash === sha256hex(newToken),
        oldWithinGrace,
        oldAfterGrace,
        newAfterGrace,
      },
    }
  }

  flow().then(
    (r) => {
      process.stdout.write(`RESULT ${JSON.stringify(r)}\n`)
      process.exit(0)
    },
    (e) => {
      process.stderr.write(`${String(e?.stack ?? e)}\n${e?.cause ? String(e.cause) : ""}`)
      process.exit(1)
    },
  )
}
