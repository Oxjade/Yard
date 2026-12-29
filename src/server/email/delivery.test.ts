import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * The delivery worker when the email service says no (docs/DEPLOY.md › Email): an order email is
 * kept through trouble that is Yard's own (key, sender, limit), goes out once when it is over, and
 * the admins hear about it once a day. Resend is answered here; nothing leaves the machine. Real
 * modules and database, in a child under the react-server condition.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.EMAIL_DELIVERY_CHILD

type Row = { status: string; problem: string | null; attempts: number; refusals: number; waitMin: number; error: string | null }
type Call = { to: string; key: string; body: string }
type ChildResult = {
  unverified: { row: Row; second: Row; calls: string[] }
  bells: { first: string[]; again: number; title: string; body: string; href: string | null }
  fixed: { rows: Record<string, string>; sentTo: string[] }
  wrongAddress: Row
  timeout: { mid: Row; calls: Call[]; end: Row }
  refusedKeys: string[]
  crashed: Call[]
  lost: { arrived: string[]; keys: string[]; row: Row }
  lostPostmark: { arrived: string[]; unsure: Row; posted: number; row: Row }
  alert: { oneRefused: string | null; oneSilent: string | null; allSilent: string | null }
  seenBefore: Row
  tooOld: Row
  deadLink: Row
  quota: { order: string[]; campaign: Row; whilePaused: string[]; after: string[] }
  jumped: string[]
}

if (!CHILD) {
  describe("sending email when the service says no (real server modules)", () => {
    let r: ChildResult
    before(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-email-delivery-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, EMAIL_DELIVERY_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "", EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "re_test_key", EMAIL_FROM: "Yard <hello@yard.test>", YARD_NEWSLETTER_GAP_MS: "100" },
          encoding: "utf8",
          timeout: 240_000,
          maxBuffer: 32 * 1024 * 1024,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("{")).pop()
        assert.ok(line, `child printed no result:\n${out.slice(-3000)}`)
        r = JSON.parse(line) as ChildResult
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it("our sender isn't verified: the order email waits, and the other emails aren't burnt on the same answer", () => {
      assert.deepEqual({ ...r.unverified.row, error: null }, { status: "pending", problem: "sender", attempts: 1, refusals: 1, waitMin: 1, error: null })
      assert.match(r.unverified.row.error ?? "", /not verified/)
      assert.equal(r.unverified.second.status, "pending")
      assert.equal(r.unverified.second.attempts, 0)
      assert.deepEqual(r.unverified.calls, ["one@buyer.test"])
    })

    it("the admins who watch the system get one bell a day with the reason", () => {
      assert.deepEqual(r.bells.first, ["u_ed_engineer", "u_ed_owner"])
      assert.equal(r.bells.again, 2, "the same two rows after more runs")
      assert.equal(r.bells.title, "Emails aren't going out")
      assert.match(r.bells.body, /^The address Yard sends from isn't verified with the email service\./)
      assert.equal(r.bells.href, "/admin/health")
    })

    it("once it is fixed everything that waited goes out, each email once", () => {
      assert.deepEqual(r.fixed.rows, { one: "sent", two: "sent", three: "sent" })
      assert.deepEqual([...r.fixed.sentTo].sort(), ["one@buyer.test", "three@buyer.test", "two@buyer.test"])
    })

    it("a wrong address fails at once", () => {
      assert.equal(r.wrongAddress.status, "failed")
      assert.equal(r.wrongAddress.problem, "address")
      assert.equal(r.wrongAddress.attempts, 1)
    })

    it("no answer, or a restart in the middle: the next try is the same request, so it can't arrive twice", () => {
      assert.equal(r.timeout.mid.problem, "busy")
      assert.equal(r.timeout.calls.length, 2)
      assert.ok(r.timeout.calls[0].key)
      assert.equal(r.timeout.calls[0].key, r.timeout.calls[1].key)
      assert.equal(r.timeout.calls[0].body, r.timeout.calls[1].body)
      assert.equal(r.timeout.end.status, "sent")
      assert.equal(r.crashed[0].key.endsWith("/0"), true)
      assert.equal(new Set(r.refusedKeys).size, 2, "after a clear no the next try is a new request")
      assert.equal(r.seenBefore.status, "sent", "Resend already has it")
    })

    it("no answer, then refused for our own reasons, then taken: still one email, with Resend and with Postmark", () => {
      assert.deepEqual(r.lost.arrived, ["lost@buyer.test"], "the first try had gone out")
      assert.equal(r.lost.keys.length, 4)
      assert.equal(new Set(r.lost.keys).size, 1, "the same request until it is taken, also after a while with no email service set up")
      assert.equal(r.lost.row.status, "sent")
      assert.deepEqual(r.lostPostmark.arrived, ["lost-pm@buyer.test"])
      assert.equal(r.lostPostmark.row.status, "sent")
      assert.deepEqual([r.lostPostmark.unsure.status, r.lostPostmark.unsure.problem, r.lostPostmark.posted], ["pending", "busy", 0], "while Postmark can't say whether it has it, it isn't sent")
    })

    it("one email the service won't take is no outage while the others go out", () => {
      assert.deepEqual(r.alert, { oneRefused: null, oneSilent: null, allSilent: "The email service isn't answering." })
    })

    it("after 72 hours it is given up, and a dead sign-in link isn't sent", () => {
      assert.equal(r.tooOld.status, "failed")
      assert.equal(r.tooOld.problem, "sender")
      assert.equal(r.deadLink.status, "failed")
      assert.equal(r.deadLink.error, "The link expired before the email could be sent.")
    })

    it("the limit is used up: campaign mail stops, orders go first and get what is left", () => {
      assert.deepEqual(r.quota.order, ["order1@buyer.test", "fan1@list.test"], "the order goes before the campaign, whatever came first")
      assert.equal(r.quota.campaign.status, "pending")
      assert.deepEqual(r.quota.whilePaused, ["order2@buyer.test"], "only the order is tried while the limit is used up")
      assert.equal(r.quota.after[0], "order2@buyer.test")
      assert.deepEqual(r.quota.after.slice(1).sort(), ["fan1@list.test", "fan2@list.test"], "then the campaign goes on")
    })

    it("an order paid while a campaign is being sent doesn't wait for the campaign", () => {
      assert.deepEqual(r.jumped, ["fan3@list.test", "rush@buyer.test", "fan4@list.test", "fan5@list.test"])
    })
  })
} else {
  async function run(): Promise<ChildResult> {
    let answer: (to: string) => { status: number; body: unknown } | "timeout" = () => ({ status: 200, body: { id: "msg_1" } })
    let hook: ((to: string) => Promise<void>) | null = null
    let calls: Call[] = []
    /** What really went out, by the name of the request: a name that was taken before isn't sent again. */
    const taken = new Set<string>()
    let arrived: string[] = []
    const take = (key: string, to: string) => {
      if (!taken.has(key)) arrived.push(to)
      taken.add(key)
    }
    let postmark: (method: string, key: string, to: string) => Response = () => {
      throw new Error("Postmark isn't on")
    }
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(url)).host === "api.postmarkapp.com") {
        const sent = init?.body ? (JSON.parse(String(init.body)) as { To: string; Metadata: { yard: string } }) : null
        return postmark(init?.method ?? "GET", sent?.Metadata.yard ?? new URL(String(url)).searchParams.get("metadata_yard") ?? "", sent?.To ?? "")
      }
      if (String(url) !== "https://api.resend.com/emails") throw new Error(`unexpected ${String(url)}`)
      const body = String(init?.body)
      const to = (JSON.parse(body) as { to: string[] }).to[0]
      calls.push({ to, key: new Headers(init?.headers).get("idempotency-key") ?? "", body })
      const h = hook
      hook = null
      await h?.(to)
      const a = answer(to)
      if (a === "timeout") throw new DOMException("timed out", "TimeoutError")
      return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } })
    }) as typeof fetch
    const accepted = { status: 200, body: { id: "msg_1" } }
    const unverified = { status: 403, body: { statusCode: 403, name: "validation_error", message: "The yard.test domain is not verified. Please, add and verify your domain" } }
    const usedUp = { status: 429, body: { statusCode: 429, name: "daily_quota_exceeded", message: "You have reached your daily email sending quota." } }

    const { eq, inArray, like } = await import("drizzle-orm")
    const { db, withTx } = await import("../db")
    const { yard } = await import("../state")
    const { adminMembers, users } = await import("../db/schema/people")
    const { notifications } = await import("../db/schema/platform")
    const { emailOutbox } = await import("../db/schema/engagement")
    const email = await import("./index")
    const d = await db()
    // Only this test's emails and only when it says so: the seed's own rows and the kicks after a commit stay out.
    await d.delete(emailOutbox)
    const slots = (yard.slots ??= {})
    slots.emailKick = -1

    await d.insert(users).values(["owner", "engineer", "support"].map((x) => ({ id: `u_ed_${x}`, kind: "admin", name: x, email: `${x}@yard.test`, demo: false })))
    await d.delete(adminMembers)
    await d.insert(adminMembers).values([
      { userId: "u_ed_owner", role: "owner" },
      { userId: "u_ed_engineer", role: "engineering" },
      { userId: "u_ed_support", role: "support" },
    ])

    const queue = (key: string, to: string) => withTx((tx) => email.enqueueEmail(tx, { template: "order_confirmation", to, vars: { reference: `YRD-${key}`, url: "/you/orders" }, dedupeKey: key }))
    const campaign = (key: string, to: string) => withTx((tx) => email.enqueueEmail(tx, { template: "newsletter", to, vars: { subject: "News", heading: "News", body: "Hello there" }, dedupeKey: key }))
    const row = async (key: string): Promise<Row> => {
      const [x] = await d.select().from(emailOutbox).where(eq(emailOutbox.dedupeKey, key))
      return { status: x.status, problem: x.problem, attempts: x.attempts, refusals: x.refusals, waitMin: Math.round((x.nextAttemptAt.getTime() - Date.now()) / 60_000), error: x.lastError }
    }
    const due = (...keys: string[]) => d.update(emailOutbox).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(inArray(emailOutbox.dedupeKey, keys))
    const took = () => {
      const c = calls
      calls = []
      return c
    }
    const to = (c: Call[]) => c.map((x) => x.to)
    const deliver = () => email.jobs.deliver()

    // 1. Our sender isn't verified.
    answer = () => unverified
    await queue("one", "one@buyer.test")
    await queue("two", "two@buyer.test")
    await deliver()
    const u1 = { row: await row("one"), second: await row("two"), calls: to(took()) }
    const bellRows = () => d.select().from(notifications).where(like(notifications.eventKey, "email-outage:%"))
    const b1 = await bellRows()
    await due("one")
    await deliver()
    await deliver()
    const again = (await bellRows()).length
    took()
    // Fixed: a new order's email goes through, and what waited goes with it.
    answer = () => accepted
    await queue("three", "three@buyer.test")
    await deliver()
    const fixed = { rows: { one: (await row("one")).status, two: (await row("two")).status, three: (await row("three")).status }, sentTo: to(took()) }

    // 2. A wrong address.
    answer = () => ({ status: 422, body: { statusCode: 422, name: "validation_error", message: "Invalid `to` field." } })
    await queue("wrong", "wrong@buyer.test")
    await deliver()
    const wrongAddress = await row("wrong")
    took()

    // 3. No answer, then one; a clear no, then a yes; a process that stopped half way; one Resend has already.
    answer = () => "timeout"
    await queue("slow", "slow@buyer.test")
    await deliver()
    const mid = await row("slow")
    answer = () => accepted
    await due("slow")
    await deliver()
    const timeout = { mid, calls: took(), end: await row("slow") }
    answer = () => unverified
    await queue("refused", "refused@buyer.test")
    await deliver()
    answer = () => accepted
    await due("refused")
    await deliver()
    const refusedKeys = took().map((c) => c.key)
    await queue("crashed", "crashed@buyer.test")
    await d.update(emailOutbox).set({ status: "sending", lockedUntil: new Date(Date.now() - 1000) }).where(eq(emailOutbox.dedupeKey, "crashed"))
    await deliver()
    const crashed = took()
    answer = () => ({ status: 409, body: { statusCode: 409, name: "invalid_idempotent_request", message: "used with a different payload" } })
    await queue("seen", "seen@buyer.test")
    await deliver()
    const seenBefore = await row("seen")
    took()

    // 3b. Resend took it and the answer got lost; then our sender is refused, then there is no provider for a while, then the limit is used up, then it answers.
    const takeLast = () => {
      const c = calls[calls.length - 1]
      take(c.key, c.to)
    }
    const again3 = async (key: string) => {
      await due(key)
      await deliver()
    }
    answer = () => {
      takeLast()
      return "timeout"
    }
    await queue("lost", "lost@buyer.test")
    await deliver()
    answer = () => unverified
    await again3("lost")
    process.env.EMAIL_PROVIDER = ""
    await again3("lost")
    process.env.EMAIL_PROVIDER = "resend"
    answer = () => usedUp
    await again3("lost")
    slots.emailQuotaAt = undefined
    answer = () => {
      takeLast()
      return accepted
    }
    await again3("lost")
    const lost = { arrived, keys: took().map((c) => c.key), row: await row("lost") }
    // The same with Postmark, which has no such key: Yard asks it for the email by name, once Yard's own key works again.
    process.env.EMAIL_PROVIDER = "postmark"
    arrived = []
    const says = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
    const works = (_: string, key: string, to: string) => {
      if (!to) return says(200, { TotalCount: taken.has(key) ? 1 : 0, Messages: taken.has(key) ? [{ MessageID: "pm_1" }] : [] })
      arrived.push(to)
      taken.add(key)
      return says(200, { ErrorCode: 0, MessageID: "pm_2" })
    }
    postmark = (method, key, to) => {
      works(method, key, to)
      throw new DOMException("timed out", "TimeoutError")
    }
    await queue("lost-pm", "lost-pm@buyer.test")
    await deliver()
    postmark = () => says(401, { ErrorCode: 10, Message: "The Server Token you provided was not valid." })
    await again3("lost-pm")
    // Asked for the email by name, Postmark is out of order, while it would take a new one.
    let posted = 0
    postmark = (method, key, to) => {
      if (method === "GET") return says(503, { ErrorCode: 100, Message: "Maintenance" })
      posted++
      return works(method, key, to)
    }
    await again3("lost-pm")
    const unsure = await row("lost-pm")
    postmark = works
    await again3("lost-pm")
    const lostPostmark = { arrived, unsure, posted, row: await row("lost-pm") }
    process.env.EMAIL_PROVIDER = "resend"

    // 4. Too old, and a dead link.
    answer = () => unverified
    await queue("old", "old@buyer.test")
    await d.update(emailOutbox).set({ createdAt: new Date(Date.now() - 73 * 3600_000) }).where(eq(emailOutbox.dedupeKey, "old"))
    await deliver()
    const tooOld = await row("old")
    answer = () => accepted
    await withTx((tx) => email.enqueueEmail(tx, { template: "magic_link", to: "link@buyer.test", vars: { url: "/sign-in/link?token=abc" }, dedupeKey: "link" }))
    await d.update(emailOutbox).set({ createdAt: new Date(Date.now() - 40 * 60_000) }).where(eq(emailOutbox.dedupeKey, "link"))
    await deliver()
    const deadLink = await row("link")
    took()

    // 5. The limit is used up in the middle of a campaign.
    answer = (x) => (x.startsWith("order") ? accepted : usedUp)
    await campaign("fan1", "fan1@list.test")
    await campaign("fan2", "fan2@list.test")
    await queue("order1", "order1@buyer.test")
    await deliver()
    const order = to(took())
    const fan1 = await row("fan1")
    answer = () => usedUp
    await due("fan1", "fan2")
    await queue("order2", "order2@buyer.test")
    await deliver()
    await deliver()
    const whilePaused = to(took())
    answer = () => accepted
    slots.emailQuotaAt = Date.now() - 61 * 60_000
    await due("order2")
    await deliver()
    const after = to(took())

    // 6. An order paid while a campaign goes out.
    for (const n of [3, 4, 5]) await campaign(`fan${n}`, `fan${n}@list.test`)
    hook = () => queue("rush", "rush@buyer.test")
    await deliver()
    const jumped = to(took())

    // 7. What the admins are told about.
    const { outageReason } = await import("./outage")
    await d.delete(emailOutbox)
    const waited = (key: string, hours: number) => d.update(emailOutbox).set({ createdAt: new Date(Date.now() - hours * 3600_000) }).where(eq(emailOutbox.dedupeKey, key))
    answer = (x) => (x === "odd@buyer.test" ? { status: 422, body: { statusCode: 422, name: "validation_error", message: "Something in this email isn't allowed." } } : accepted)
    await queue("odd", "odd@buyer.test")
    await deliver()
    await waited("odd", 3)
    const oneRefused = await outageReason()
    await d.delete(emailOutbox)
    answer = (x) => (x === "silent@buyer.test" ? "timeout" : accepted)
    await queue("silent", "silent@buyer.test")
    await queue("fine", "fine@buyer.test")
    await deliver()
    await waited("silent", 3)
    const oneSilent = await outageReason()
    await d.update(emailOutbox).set({ sentAt: new Date(Date.now() - 2 * 3600_000) }).where(eq(emailOutbox.dedupeKey, "fine"))
    const alert = { oneRefused, oneSilent, allSilent: await outageReason() }

    return {
      alert,
      unverified: u1,
      bells: { first: b1.map((b) => b.recipientId).sort(), again, title: b1[0]?.title ?? "", body: b1[0]?.body ?? "", href: b1[0]?.href ?? null },
      fixed,
      wrongAddress,
      timeout,
      refusedKeys,
      crashed,
      lost,
      lostPostmark,
      seenBefore,
      tooOld,
      deadLink,
      quota: { order, campaign: fan1, whilePaused, after },
      jumped,
    }
  }
  run().then(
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
