import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ACCESS_RETRY_PAUSE_MS, askAccessTwice, pageAccess, type AdminAccess, type CookieHints, type PageAccess, type StudioAccess } from "./access-gate"
import { studioGateRedirect } from "./studio-gate"

/**
 * The route-access matrix in production (demo switch off), as src/proxy.ts decides it: who gets
 * which page, and where everyone else is sent. Each persona carries the cookies a browser would
 * and the answers GET /api/pages/access gives for its real session.
 */
type Persona = { cookies: CookieHints; admin: AdminAccess; studio: StudioAccess }

const none: CookieHints = { shopper: false, brand: false, admin: false }
const personas: Record<string, Persona> = {
  anonymous: { cookies: none, admin: { admin: false, permitted: false, signedIn: false }, studio: { shopper: false, brandMember: false } },
  shopper: { cookies: { ...none, shopper: true }, admin: { admin: false, permitted: false, signedIn: true }, studio: { shopper: true, brandMember: false } },
  // A brand member signed in to the shop and to Studio (the brand session cookie).
  "brand member": { cookies: { ...none, shopper: true, brand: true }, admin: { admin: false, permitted: false, signedIn: true }, studio: { shopper: true, brandMember: true } },
  // The admin persona is an Owner: every section is in the role.
  admin: { cookies: { ...none, admin: true }, admin: { admin: true, permitted: true, signedIn: true }, studio: { shopper: false, brandMember: false } },
}

/** The full proxy order: the studio gate's answer, then pageAccess, then the studio gate's redirect. */
async function decide(p: Persona, url: string, overrides: { admin?: AdminAccess } = {}): Promise<PageAccess> {
  const [path, query = ""] = url.split("?")
  const search = query ? `?${query}` : ""
  const studioSignIn = studioGateRedirect({ path, search, seedDemo: false, hasBrandCookie: p.cookies.brand })
  const out = await pageAccess({ path, search, cookies: p.cookies, studioSignIn, ask: { admin: async () => overrides.admin ?? p.admin, studio: async () => p.studio } })
  if (out.kind === "pass" && studioSignIn) return { kind: "redirect", to: studioSignIn }
  return out
}

const pass: PageAccess = { kind: "pass" }
const to = (target: string): PageAccess => ({ kind: "redirect", to: target })

// /dev is not gated by the proxy: the page itself answers 404 in every production build (notFound()).
const matrix: Record<string, Record<string, PageAccess>> = {
  anonymous: {
    "/admin": to("/admin/sign-in"),
    "/admin/finance": to("/admin/sign-in?next=%2Fadmin%2Ffinance"),
    "/studio": to("/studio/sign-in"),
    "/studio/settings": to("/studio/sign-in?next=%2Fstudio%2Fsettings"),
    "/you": to("/sign-in?next=%2Fyou"),
    "/dev/components": pass,
  },
  shopper: {
    "/admin": to("/"),
    "/admin/finance": to("/"),
    "/studio": to("/sell"),
    "/studio/settings": to("/sell"),
    "/you": pass,
    "/dev/components": pass,
  },
  "brand member": {
    "/admin": to("/"),
    "/admin/finance": to("/"),
    "/studio": pass,
    "/studio/settings": pass,
    "/you": pass,
    "/dev/components": pass,
  },
  admin: {
    "/admin": pass,
    "/admin/finance": pass,
    "/studio": to("/studio/sign-in"),
    "/studio/settings": to("/studio/sign-in?next=%2Fstudio%2Fsettings"),
    "/you": to("/sign-in?next=%2Fyou"),
    "/dev/components": pass,
  },
}

describe("route access matrix (production)", () => {
  for (const [who, rows] of Object.entries(matrix)) {
    for (const [url, want] of Object.entries(rows)) {
      it(`${who} ${url} → ${want.kind === "pass" ? "served" : `${want.kind} ${(want as { to: string }).to}`}`, async () => {
        assert.deepEqual(await decide(personas[who], url), want)
      })
    }
  }

  it("an admin whose role lacks the section gets the calm no-access page in place", async () => {
    assert.deepEqual(await decide(personas.admin, "/admin/finance", { admin: { admin: true, permitted: false, signedIn: true } }), { kind: "rewrite", to: "/admin/no-access" })
  })

  it("a stale or forged admin cookie: signed in elsewhere → landing page, else the admin sign-in", async () => {
    assert.deepEqual(await decide({ ...personas.admin, admin: { admin: false, permitted: false, signedIn: false } }, "/admin/users"), to("/admin/sign-in?next=%2Fadmin%2Fusers"))
    assert.deepEqual(await decide({ ...personas.admin, cookies: { ...none, admin: true, shopper: true }, admin: { admin: false, permitted: false, signedIn: true } }, "/admin/users"), to("/"))
  })

  it("the server can't answer: the admin page fails closed to the sign-in", async () => {
    const p = { ...personas.admin }
    const out = await pageAccess({ path: "/admin", search: "", cookies: p.cookies, studioSignIn: null, ask: { admin: async () => null, studio: async () => null } })
    assert.deepEqual(out, to("/admin/sign-in"))
  })

  it("the admin sign-in page stays reachable for everyone", async () => {
    for (const who of Object.keys(personas)) assert.deepEqual(await decide(personas[who], "/admin/sign-in"), pass)
  })

  it("a shopper who belongs to a brand but has no Studio session signs in to Studio and comes back", async () => {
    const memberSignedOutOfStudio: Persona = { ...personas["brand member"], cookies: { ...none, shopper: true } }
    assert.deepEqual(await decide(memberSignedOutOfStudio, "/studio/orders"), to("/studio/sign-in?next=%2Fstudio%2Forders"))
  })

  it("Studio's public entry pages and the shop's public pages stay open", async () => {
    for (const who of Object.keys(personas)) {
      assert.deepEqual(await decide(personas[who], "/studio/sign-in"), pass)
      assert.deepEqual(await decide(personas[who], "/studio/onboarding"), pass)
      assert.deepEqual(await decide(personas[who], "/bag"), pass)
      assert.deepEqual(await decide(personas[who], "/sell"), pass)
    }
  })

  it("every private shopper page asks a signed-out visitor to sign in, keeping the query", async () => {
    for (const path of ["/you/orders", "/inbox", "/notifications", "/wishlist", "/following", "/checkout"]) {
      assert.deepEqual(await decide(personas.anonymous, path), to(`/sign-in?next=${encodeURIComponent(path)}`))
    }
    assert.deepEqual(await decide(personas.anonymous, "/inbox?support=1"), to(`/sign-in?next=${encodeURIComponent("/inbox?support=1")}`))
  })
})

/**
 * How src/proxy.ts asks GET /api/pages/access (askAccessTwice): a failure that says nothing about
 * the session (timeout or abort, network error, 5xx, unreadable body) is asked once more after a
 * short pause; a definitive answer (2xx, or a 4xx) is never asked again.
 */
describe("the page gate's access check (askAccessTwice)", () => {
  type Step = Response | Error
  const admin: AdminAccess = { admin: true, permitted: true, signedIn: true }
  const noAdmin: AdminAccess = { admin: false, permitted: false, signedIn: false }
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
  const status = (s: number) => new Response(JSON.stringify({ error: { code: "x" } }), { status: s, headers: { "content-type": "application/json" } })
  const timeout = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })
  async function ask(steps: Step[]) {
    let calls = 0
    let pauses = 0
    const answer = await askAccessTwice<AdminAccess>(
      async () => {
        const s = steps[calls++]
        if (!s) throw new Error("asked too often")
        if (s instanceof Error) throw s
        return s
      },
      async () => void pauses++,
    )
    return { answer, calls, pauses }
  }

  it("pauses briefly before the retry", () => {
    assert.ok(ACCESS_RETRY_PAUSE_MS > 0 && ACCESS_RETRY_PAUSE_MS <= 1000)
  })

  it("an answer on the first try is used at once", async () => {
    assert.deepEqual(await ask([ok(admin)]), { answer: { body: admin, setCookies: [] }, calls: 1, pauses: 0 })
  })

  it("a timeout, a network error, a 5xx (a restart's 502/503) or an unreadable body is asked once more", async () => {
    for (const first of [timeout(), new TypeError("fetch failed"), status(500), status(502), status(503), new Response("<html>Bad gateway</html>", { status: 200 })]) {
      const r = await ask([first, ok(admin)])
      assert.deepEqual(r, { answer: { body: admin, setCookies: [] }, calls: 2, pauses: 1 }, String(first instanceof Error ? first.name : first.status))
    }
  })

  it("still no answer after the retry: null, asked exactly twice", async () => {
    assert.deepEqual(await ask([status(503), status(502)]), { answer: null, calls: 2, pauses: 1 })
    assert.deepEqual(await ask([timeout(), timeout()]), { answer: null, calls: 2, pauses: 1 })
  })

  it("a definitive answer is never retried: a 2xx saying there's no admin session, or a 4xx", async () => {
    assert.deepEqual(await ask([ok(noAdmin)]), { answer: { body: noAdmin, setCookies: [] }, calls: 1, pauses: 0 })
    for (const s of [400, 401, 403, 404, 429]) assert.deepEqual(await ask([status(s)]), { answer: null, calls: 1, pauses: 0 }, String(s))
  })

  it("an error answer's unread body is released (its connection with it), whether it is retried or final", async () => {
    const errors = [status(503), status(502), status(401)]
    await ask([errors[0], ok(admin)])
    await ask([errors[1], status(404)])
    await ask([errors[2]])
    for (const e of errors) assert.equal(e.bodyUsed, true, String(e.status))
  })

  it("an admin page during a restart: the 503 is retried and the page is served; still no answer fails closed to the sign-in; 'no admin session' still redirects", async () => {
    const gate = async (steps: Step[]) => {
      const r = await ask(steps)
      return pageAccess({ path: "/admin/orders", search: "", cookies: personas.admin.cookies, studioSignIn: null, ask: { admin: async () => r.answer?.body ?? null, studio: async () => null } })
    }
    assert.deepEqual(await gate([status(503), ok(admin)]), pass)
    assert.deepEqual(await gate([timeout(), ok(admin)]), pass)
    // The Control Center's pages don't check the admin session on the server, so the gate fails closed.
    assert.deepEqual(await gate([status(503), timeout()]), to("/admin/sign-in?next=%2Fadmin%2Forders"))
    assert.deepEqual(await gate([ok(noAdmin)]), to("/admin/sign-in?next=%2Fadmin%2Forders"))
  })
})
