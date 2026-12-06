import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { campaignFields, campaignPatchBody, campaignSendBody } from "../../lib/api/contracts/campaigns"
import { CAMPAIGN_RULES, campaignClaim, campaignProblems } from "../../lib/campaigns"
import { CAP_24H, CAP_7D, PROMO_TIME_ZONE, QUIET_END_HOUR, QUIET_START_HOUR, STALE_AFTER_MS } from "./rules"

/*
 * Admin › Push campaigns. The words and limits are checked directly (src/lib/campaigns.ts and the
 * zod contract). The rest runs on a real database, like promos.test.ts: the real "server-only"
 * modules in a child under the react-server condition, on a throwaway database (YARD_DATA_DIR), at
 * a fixed Wednesday 10:05 Lagos two months ahead. It covers a draft's create and validation, the
 * audience count (opt-in, account, city), the test push to the admin's own devices, Send now
 * through queuePromo (idempotent), scheduling and its pickup by the 5-minute tick (runTick, what
 * jobs.tick runs), cancel, a campaign missed while Yard was down, the finish with its numbers
 * copied onto the campaign, and the 90-day purge of promo_pushes from the daily job.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.CAMPAIGNS_CHILD
const DAY = 86_400_000
const HOUR = 3_600_000
const MIN = 60_000

type Err = { status: number; code: string; fields?: Record<string, string> } | null
type Campaign = { status: string; sendAt: string | null; firstSendAt: string | null; queued: number | null; sent: number | null; skipped: number | null; skippedBy: Record<string, number> | null; waiting: number | null }
type PushRow = { userId: string; title: string; url: string; sendAfter: string; sent: boolean; skipped: string | null }

type ChildResult = {
  baseline: number
  draft: { status: string; url: string; problems: string[]; title: string }
  errors: Record<string, Err>
  saved: { title: string; body: string; url: string; audience: string; city: string | null; revision: number }
  audience: { all: number; lagos: number; abuja: number; nowhere: number; unknownCity: number; cities: { slug: string; name: string; count: number }[]; total: number; lagosIds: string[] }
  test: { first: { devices: number; delivered: boolean; created: boolean }; again: { created: boolean }; rows: number; audit: number; notice: { id: string; kind: string; title: string; url: string } }
  sendNow: { campaign: Campaign; rows: PushRow[]; retry: Campaign; requeue: number; rowsAfterRetry: number; audit: { action: string; actorKind: string }[] }
  scheduled: { b: Campaign; c: Campaign; d: Campaign; rowsBeforeDue: number }
  cancel: { c: Campaign; again: Err; sending: Err; draft: Err; audit: number }
  tick1: { result: { sent: number; skipped: Record<string, number> }; a: Campaign; b: Campaign; d: Campaign; aRows: PushRow[]; pushes: string[] }
  tick2: { a: Campaign; b: Campaign; c: Campaign; d: Campaign; bRows: PushRow[]; cRows: number; dRows: number; audit: { action: string; actorKind: string }[] }
  list: { statuses: Record<string, number>; first: string }
  purge: { purged: number; left: string[]; daily: Record<string, number>; dailyAgain: Record<string, number>; aAfter: Campaign; aRowsAfter: number }
}

// The child only prints the database run; these run in the parent.
if (!CHILD)
  describe("Push campaigns: words and limits", () => {
    it("the screen states the outbox's own rules", () => {
      assert.equal(CAMPAIGN_RULES.perDay, CAP_24H)
      assert.equal(CAMPAIGN_RULES.perWeek, CAP_7D)
      assert.equal(CAMPAIGN_RULES.quietStart, QUIET_START_HOUR)
      assert.equal(CAMPAIGN_RULES.quietEnd, QUIET_END_HOUR)
      assert.equal(CAMPAIGN_RULES.timeZone, PROMO_TIME_ZONE)
      assert.equal(CAMPAIGN_RULES.staleHours * HOUR, STALE_AFTER_MS)
    })

    it("title up to 50 characters, message up to 140, one line each", () => {
      assert.equal(campaignFields.shape.title.safeParse("x".repeat(50)).success, true)
      assert.equal(campaignFields.shape.title.safeParse("x".repeat(51)).success, false)
      assert.equal(campaignFields.shape.body.safeParse("x".repeat(140)).success, true)
      assert.equal(campaignFields.shape.body.safeParse("x".repeat(141)).success, false)
      assert.equal(campaignFields.shape.title.safeParse("Two\nlines").success, false)
      assert.equal(campaignPatchBody.safeParse({ revision: 1, title: "Fine" }).success, true)
      assert.equal(campaignPatchBody.safeParse({ revision: 1, price: 5000 }).success, false, "no field for a price, a stock count or anything else")
      assert.equal(campaignPatchBody.safeParse({ revision: 1, city: "Lagos!" }).success, false)
      assert.equal(campaignSendBody.safeParse({ when: "now", expectedCount: 3, confirmed: { audience: "opted_in", city: null }, idempotencyKey: "short" }).success, false)
    })

    it("the link must be a Yard path, as the outbox requires", () => {
      const ok = { title: "New drops just landed", body: "Fresh pieces from independent brands.", audience: { type: "opted_in" as const } }
      assert.deepEqual(campaignProblems({ ...ok, url: "/shop" }), {})
      assert.deepEqual(campaignProblems({ ...ok, url: "/brands/lagos-loom?tab=new" }), {})
      for (const url of ["https://example.com/shop", "//example.com/shop", "shop", "/\\example.com", "javascript:alert(1)", "/sh op"]) assert.ok(campaignProblems({ ...ok, url }).url, url)
      assert.ok(campaignProblems({ ...ok, url: "" }).url)
      assert.equal(campaignProblems({ ...ok, url: "/shop", audience: { type: "city", city: "" } }).audience, "Choose the city.")
      assert.ok(campaignProblems({ ...ok, title: "Hi", url: "/" }).title)
      assert.ok(campaignProblems({ ...ok, body: "", url: "/" }).body)
    })

    it("refuses prices, discounts and stock a campaign can't back", () => {
      for (const t of ["Everything ₦5,000", "Tees from N5000", "Only $20 today", "20% off this weekend", "Save 30% on drops", "Up to 50 percent off", "Half price tees", "Free delivery in Lagos", "Discounted pieces", "Price drop on denim", "NGN 12000 only", "Buy one, get one"]) assert.equal(campaignClaim(t), "price", t)
      for (const t of ["Only 3 left!", "Just 2 left in your size", "5 left", "Selling out fast", "Almost gone", "Low stock on tees", "Limited stock", "While stocks last", "Back in stock", "Restocked today", "Last few pieces", "Going fast"]) assert.equal(campaignClaim(t), "stock", t)
      for (const t of ["New drops just landed", "Fresh pieces from 12 brands in Lagos", "Top 10 for 2026", "100 new pieces this week", "Lagos Loom is back", "2 days left to enter the draw", "Made in Lagos, worn everywhere", "Open 24 hours"]) assert.equal(campaignClaim(t), null, t)
      const p = campaignProblems({ title: "Only 3 left!", body: "20% off everything", url: "/shop", audience: { type: "opted_in" } })
      assert.match(p.title, /can't state stock/)
      assert.match(p.body, /can't state prices/)
    })
  })

if (!CHILD) {
  describe("Push campaigns on a real database", () => {
    let r: ChildResult
    before(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-campaigns-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, CAMPAIGNS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
          encoding: "utf8",
          timeout: 300_000,
          maxBuffer: 64 * 1024 * 1024,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("{")).pop()
        r = JSON.parse(line!) as ChildResult
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    describe("create and validation", () => {
      it("creates an empty draft that isn't ready yet", () => {
        assert.equal(r.draft.status, "draft")
        assert.equal(r.draft.url, "/")
        assert.equal(r.draft.title, "")
        assert.deepEqual(r.draft.problems, ["body", "title"])
      })

      it("autosaves the fields with a revision, trimmed, and refuses a stale one", () => {
        assert.deepEqual(r.saved, { title: "The weekend edit", body: "Hand-picked pieces for the weekend.", url: "/shop", audience: "opted_in", city: null, revision: 2 })
        assert.equal(r.errors.stale?.status, 409)
      })

      it("refuses a city Yard doesn't know", () => {
        assert.equal(r.errors.badCity?.status, 400)
        assert.ok(r.errors.badCity?.fields?.audience)
      })

      it("won't test or send a campaign that isn't ready, or one that claims a price", () => {
        assert.equal(r.errors.testNotReady?.status, 400)
        assert.ok(r.errors.testNotReady?.fields?.title)
        assert.equal(r.errors.sendNotReady?.status, 400)
        assert.equal(r.errors.sendClaim?.status, 400)
        assert.match(r.errors.sendClaim?.fields?.body ?? "", /can't state prices/)
      })
    })

    describe("audience preview", () => {
      it("counts only opted-in shoppers whose account is in order", () => {
        assert.equal(r.baseline, 0)
        // u_l1, u_l2, u_a1, u_none, u_cap: not u_off (offers off) or u_susp (suspended).
        assert.equal(r.audience.all, 5)
        assert.equal(r.audience.total, 5)
      })

      it("narrows to a city: the last order's ship-to city first, else the account's", () => {
        assert.deepEqual(r.audience.lagosIds, ["u_cap", "u_l1", "u_l2"])
        assert.equal(r.audience.lagos, 3)
        assert.equal(r.audience.abuja, 1, "u_l2's account says Abuja, but their last order went to Ikeja, Lagos")
        assert.equal(r.audience.nowhere, 0)
        assert.equal(r.audience.unknownCity, 0)
        assert.deepEqual(r.audience.cities, [
          { slug: "lagos", name: "Lagos", count: 3 },
          { slug: "abuja", name: "Abuja", count: 1 },
        ])
      })
    })

    describe("test push", () => {
      it("goes straight to the admin's own devices, marked [Test], and queues nothing", () => {
        assert.deepEqual(r.test.first, { devices: 1, delivered: false, created: true })
        assert.equal(r.test.again.created, false, "a retry with the same key pushes nothing")
        assert.equal(r.test.rows, 0)
        assert.equal(r.test.audit, 1)
        assert.deepEqual(r.test.notice, { id: r.test.notice.id, kind: "offers", title: "[Test] The weekend edit", url: "/shop" })
        assert.match(r.test.notice.id, /^campaign-test:pcm_/)
      })
    })

    describe("send now", () => {
      it("queues one row per opted-in shopper through queuePromo, due now", () => {
        const c = r.sendNow.campaign
        assert.equal(c.status, "sending")
        assert.equal(c.queued, 5)
        assert.equal(c.waiting, 5)
        assert.deepEqual(r.sendNow.rows.map((x) => x.userId).sort(), ["u_a1", "u_cap", "u_l1", "u_l2", "u_none"])
        for (const x of r.sendNow.rows) {
          assert.equal(x.title, "The weekend edit")
          assert.equal(x.url, "/shop")
          assert.equal(x.sendAfter, c.sendAt)
        }
        assert.deepEqual(r.sendNow.audit, [{ action: "campaign.sent_now", actorKind: "admin" }])
      })

      it("is idempotent: a retried Send and a second queuePromo with its key queue nobody twice", () => {
        assert.equal(r.sendNow.retry.status, "sending")
        assert.equal(r.sendNow.requeue, 0)
        assert.equal(r.sendNow.rowsAfterRetry, 5)
      })

      it("refuses when the audience changed since the admin checked the count", () => {
        assert.equal(r.errors.wrongCount?.status, 409)
        assert.equal(r.errors.wrongAudience?.status, 409)
        assert.equal(r.errors.sendTwice?.status, 409)
      })
    })

    describe("schedule", () => {
      it("leaves a scheduled campaign out of the outbox until its time", () => {
        assert.equal(r.scheduled.b.status, "scheduled")
        assert.equal(r.scheduled.b.queued, null)
        assert.equal(r.scheduled.rowsBeforeDue, 0)
        assert.equal(r.errors.tooSoon?.status, 400)
        assert.ok(r.errors.tooSoon?.fields?.at)
      })

      it("is picked up by the 5-minute tick once due, queued with the campaign key and sent in that tick", () => {
        assert.equal(r.tick1.b.status, "scheduled", "not due at the first tick")
        assert.equal(r.tick2.b.status, "sent")
        assert.equal(r.tick2.b.queued, 3)
        assert.equal(r.tick2.b.sent, 3)
        assert.deepEqual(r.tick2.bRows.map((x) => x.userId).sort(), ["u_cap", "u_l1", "u_l2"])
        for (const x of r.tick2.bRows) assert.equal(x.sent, true)
        assert.ok(r.tick2.audit.some((a) => a.action === "campaign.queued" && a.actorKind === "system"))
      })

      it("cancels a campaign more than 24 hours overdue instead of sending it a day late", () => {
        assert.equal(r.tick1.d.status, "scheduled")
        assert.equal(r.tick2.d.status, "cancelled")
        assert.equal(r.tick2.dRows, 0)
        assert.ok(r.tick2.audit.some((a) => a.action === "campaign.missed"))
      })
    })

    describe("cancel", () => {
      it("cancels a scheduled campaign before it is queued, and nobody gets it", () => {
        assert.equal(r.cancel.c.status, "cancelled")
        assert.equal(r.tick2.c.status, "cancelled")
        assert.equal(r.tick2.cRows, 0)
        assert.equal(r.cancel.audit, 1)
      })

      it("refuses once it is queued, twice, or for a draft", () => {
        assert.equal(r.cancel.sending?.status, 409)
        assert.equal(r.cancel.again?.status, 409)
        assert.equal(r.cancel.draft?.status, 409)
      })
    })

    describe("the tick sends it under the promo rules and finishes it", () => {
      it("sends to everyone due, skips who already had a promo today, and marks it sent with its numbers", () => {
        assert.equal(r.tick1.result.sent, 4)
        assert.deepEqual(r.tick1.result.skipped, { cap_24h: 1 })
        assert.equal(r.tick1.aRows.find((x) => x.userId === "u_cap")?.skipped, "cap_24h")
        assert.equal(r.tick1.a.status, "sent")
        assert.deepEqual({ sent: r.tick1.a.sent, skipped: r.tick1.a.skipped, skippedBy: r.tick1.a.skippedBy, waiting: r.tick1.a.waiting }, { sent: 4, skipped: 1, skippedBy: { cap_24h: 1 }, waiting: 0 })
        assert.deepEqual(r.tick1.pushes.sort(), ["u_a1", "u_l1", "u_l2", "u_none"])
        assert.ok(r.tick2.audit.some((a) => a.action === "campaign.finished"))
      })

      it("lists campaigns with their status counts", () => {
        assert.deepEqual(r.list.statuses, { draft: 1, scheduled: 0, sending: 0, sent: 2, cancelled: 2 })
      })
    })

    describe("retention", () => {
      it("purges sent and skipped promo rows older than 90 days, never a waiting one", () => {
        assert.equal(r.purge.purged, 2)
        assert.deepEqual(r.purge.left.sort(), ["pp_keep_recent", "pp_keep_waiting"])
      })

      it("runs once a night from the daily job", () => {
        assert.deepEqual(r.purge.daily, { purge: 1 })
        assert.deepEqual(r.purge.dailyAgain, {})
      })

      it("keeps a finished campaign's numbers after its rows are purged", () => {
        assert.equal(r.purge.aRowsAfter, 0)
        assert.equal(r.purge.aAfter.status, "sent")
        assert.deepEqual({ queued: r.purge.aAfter.queued, sent: r.purge.aAfter.sent, skipped: r.purge.aAfter.skipped }, { queued: 5, sent: 4, skipped: 1 })
      })
    })
  })
} else {
  async function run(): Promise<ChildResult> {
    const { eq, inArray, like } = await import("drizzle-orm")
    const { db, withTx } = await import("../db")
    const { auditLog, brands, users } = await import("../db/schema")
    const { promoPushes, pushDevices } = await import("../db/schema/engagement")
    const { orderGroups, orderRefs } = await import("../db/schema/orders")
    const { updatePreferences } = await import("../email/preferences")
    const { HttpError } = await import("../http/errors")
    const campaigns = await import("./campaigns")
    const { queuePromo } = await import("./outbox")
    const { purgeOldPromos, runDailyPromos, runTick } = await import("./index")
    const { atLocal, localParts } = await import("./rules")
    type AdminActor = import("../auth/dal").AdminActor
    type Dto = Awaited<ReturnType<typeof campaigns.getCampaign>>["campaign"]
    const d = await db()

    // A Wednesday, 10:05 Lagos (09:05 UTC), two months ahead: daytime, no quiet hours.
    let t = Date.now() + 60 * DAY
    t = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), new Date(t).getUTCDate(), 9, 5)
    while (new Date(t).getUTCDay() !== 3) t += DAY
    const NOW = new Date(t)
    const ago = (ms: number) => new Date(NOW.getTime() - ms)
    const later = (ms: number) => new Date(NOW.getTime() + ms)

    const caught = async (fn: () => Promise<unknown>): Promise<Err> => {
      try {
        await fn()
        return null
      } catch (e) {
        if (e instanceof HttpError) return { status: e.status, code: e.code, fields: e.fields }
        throw e
      }
    }
    const view = (c: Dto): Campaign => ({ status: c.status, sendAt: c.sendAt, firstSendAt: c.firstSendAt, queued: c.counts?.queued ?? null, sent: c.counts?.sent ?? null, skipped: c.counts?.skipped ?? null, skippedBy: c.counts?.skippedBy ?? null, waiting: c.counts?.waiting ?? null })
    const get = async (id: string) => view((await campaigns.getCampaign(id)).campaign)
    const rowsOf = async (id: string): Promise<PushRow[]> =>
      (await d.select().from(promoPushes).where(eq(promoPushes.dedupeKey, `campaign:${id}`))).map((x) => ({ userId: x.userId, title: x.title, url: x.url, sendAfter: x.sendAfter.toISOString(), sent: !!x.sentAt, skipped: x.skippedReason }))
    const auditOf = async (id: string) => (await d.select().from(auditLog).where(eq(auditLog.subjectId, id))).map((a) => ({ action: a.action, actorKind: a.actorKind }))

    /* ---------- Fixtures ---------- */

    const baseline = (await campaigns.campaignAudienceCount({ audience: "opted_in" })).count

    await d.insert(users).values({ id: "adm_pc", kind: "admin", name: "Pat Admin", email: "pat.admin@example.test", demo: false })
    await d.insert(pushDevices).values({ id: "pd_adm_pc", userId: "adm_pc", platform: "android", token: "tok_adm_pc" })
    const admin: AdminActor = { kind: "admin", sessionId: "ses_pc", userId: "adm_pc", name: "Pat Admin", role: "owner", permissions: [], demo: false }

    const shopper = async (id: string, o: { offers?: boolean; city?: string; status?: "active" | "suspended" } = {}) => {
      await d.insert(users).values({ id, kind: "shopper", name: id, email: `${id}@example.test`, city: o.city ?? null, status: o.status ?? "active", demo: false, createdAt: ago(100 * DAY) })
      if (o.offers) await withTx(() => updatePreferences(id, { inApp: { offers: true } }, { offersSource: "prompt", now: ago(30 * DAY) }))
    }
    await shopper("u_l1", { offers: true, city: "lagos" })
    await shopper("u_l2", { offers: true, city: "Abuja" })
    await shopper("u_a1", { offers: true, city: "Abuja" })
    await shopper("u_none", { offers: true })
    await shopper("u_cap", { offers: true, city: "Lekki Phase 1" })
    await shopper("u_off", { city: "Lagos" })
    await shopper("u_susp", { offers: true, city: "Lagos", status: "suspended" })
    // u_l2's last order shipped to Ikeja (Lagos): that beats the Abuja on the account.
    await d.insert(brands).values({ id: "b_pc", handle: "pc", name: "pc brand", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    await d.insert(orderGroups).values({ id: "og_pc", customerId: "u_l2", reference: "PC-L2" })
    await d.insert(orderRefs).values({ id: "or_pc", groupId: "og_pc", reference: "PC-L2-1", brandId: "b_pc", customerId: "u_l2", placedAt: ago(5 * DAY), status: "placed", currency: "NGN", subtotalMinor: 1000, shippingMinor: 0, totalMinor: 1000, items: [], shipToCountry: "NG", shipToCity: "Ikeja", source: "seed" })
    // u_cap already had a promo two hours ago: a campaign now goes over the 1-a-day cap.
    await d.insert(promoPushes).values({ id: "pp_cap_prior", userId: "u_cap", kind: "come_back", dedupeKey: "come_back:prior", title: "Earlier", body: "", url: "/", createdAt: ago(2 * HOUR), sendAfter: ago(2 * HOUR), expiresAt: later(22 * HOUR), sentAt: ago(2 * HOUR) })

    const errors: ChildResult["errors"] = {}

    /* ---------- Create and validation ---------- */

    const created = (await campaigns.createCampaign(admin)).campaign
    const draft = { status: created.status, url: created.url, title: created.title, problems: Object.keys(created.problems).sort() }
    const A = created.id
    errors.testNotReady = await caught(() => campaigns.testCampaign(admin, A, "key-test-early"))
    errors.sendNotReady = await caught(() => campaigns.sendCampaign(admin, A, { when: "now", expectedCount: 5, confirmed: { audience: "opted_in", city: null }, idempotencyKey: "key-send-early" }, null, NOW))
    const s1 = (await campaigns.updateCampaign(admin, A, { revision: 1, title: "  The weekend edit ", body: "Hand-picked pieces for the weekend.", url: "/shop " })).campaign
    const saved = { title: s1.title, body: s1.body, url: s1.url, audience: s1.audience.type, city: s1.audience.city, revision: s1.revision }
    errors.stale = await caught(() => campaigns.updateCampaign(admin, A, { revision: 1, title: "Another tab" }))
    errors.badCity = await caught(() => campaigns.updateCampaign(admin, A, { revision: 2, audience: "city", city: "atlantis" }))
    const claim = (await campaigns.createCampaign(admin, { title: "Weekend picks", body: "20% off everything this weekend", url: "/shop" })).campaign.id
    errors.sendClaim = await caught(() => campaigns.sendCampaign(admin, claim, { when: "now", expectedCount: 5, confirmed: { audience: "opted_in", city: null }, idempotencyKey: "key-send-claim" }, null, NOW))
    await campaigns.deleteCampaign(admin, claim)

    /* ---------- Audience ---------- */

    const lagosIds = (await campaigns.audienceIds({ type: "city", city: "lagos" })).sort()
    const cityList = await campaigns.campaignCities()
    const audience = {
      all: (await campaigns.campaignAudienceCount({ audience: "opted_in" })).count - baseline,
      lagos: (await campaigns.campaignAudienceCount({ audience: "city", city: "lagos" })).count,
      abuja: (await campaigns.campaignAudienceCount({ audience: "city", city: "abuja" })).count,
      nowhere: (await campaigns.campaignAudienceCount({ audience: "city", city: "accra" })).count,
      unknownCity: (await campaigns.campaignAudienceCount({ audience: "city", city: "atlantis" })).count,
      cities: cityList.cities,
      total: cityList.total - baseline,
      lagosIds,
    }

    /* ---------- Test push ---------- */

    const firstTest = await campaigns.testCampaign(admin, A, "key-test-0001")
    const againTest = await campaigns.testCampaign(admin, A, "key-test-0001")
    const testRows = (await d.select({ id: promoPushes.id }).from(promoPushes).where(like(promoPushes.dedupeKey, `%${A}%`))).length
    const testAudit = (await auditOf(A)).filter((a) => a.action === "campaign.test_sent").length
    const notice = campaigns.testNotice({ id: A, title: s1.title, body: s1.body, url: s1.url })

    /* ---------- Send now ---------- */

    const send = (id: string, body: Partial<Parameters<typeof campaigns.sendCampaign>[2]>, at = NOW) =>
      campaigns.sendCampaign(admin, id, { when: "now", expectedCount: 5, confirmed: { audience: "opted_in", city: null }, idempotencyKey: "key-send-a-0001", ...body }, null, at)
    errors.wrongCount = await caught(() => send(A, { expectedCount: 4, idempotencyKey: "key-send-a-wrong" }))
    errors.wrongAudience = await caught(() => send(A, { confirmed: { audience: "city", city: "lagos" }, expectedCount: 3, idempotencyKey: "key-send-a-aud" }))
    const sentNow = view((await send(A, {})).campaign)
    const aRows = await rowsOf(A)
    const retry = view((await send(A, {})).campaign)
    errors.sendTwice = await caught(() => send(A, { idempotencyKey: "key-send-a-0002" }))
    const requeue = (await queuePromo({ userIds: aRows.map((x) => x.userId), dedupeKey: `campaign:${A}`, title: "Again", body: "Again", url: "/shop", now: NOW })).queued
    const rowsAfterRetry = (await rowsOf(A)).length
    const sendNowAudit = (await auditOf(A)).filter((a) => a.action.startsWith("campaign.sent") || a.action === "campaign.scheduled")

    /* ---------- Schedule ---------- */

    const make = async (fields: Parameters<typeof campaigns.createCampaign>[1]) => (await campaigns.createCampaign(admin, { title: "Lagos this weekend", body: "New pieces from brands in your city.", url: "/shop?city=lagos", ...fields })).campaign.id
    const B = await make({ audience: "city", city: "lagos" })
    const C = await make({})
    const D = await make({ title: "Midweek picks" })
    const E = await make({ title: "Still a draft" })
    errors.tooSoon = await caught(() => campaigns.sendCampaign(admin, C, { when: "later", at: later(2 * MIN).toISOString(), expectedCount: 5, confirmed: { audience: "opted_in", city: null }, idempotencyKey: "key-send-c-soon" }, null, NOW))
    await campaigns.sendCampaign(admin, B, { when: "later", at: later(26 * HOUR).toISOString(), expectedCount: 3, confirmed: { audience: "city", city: "lagos" }, idempotencyKey: "key-send-b-0001" }, null, NOW)
    await campaigns.sendCampaign(admin, C, { when: "later", at: later(3 * HOUR).toISOString(), expectedCount: 5, confirmed: { audience: "opted_in", city: null }, idempotencyKey: "key-send-c-0001" }, null, NOW)
    await campaigns.sendCampaign(admin, D, { when: "later", at: later(10 * MIN).toISOString(), expectedCount: 5, confirmed: { audience: "opted_in", city: null }, idempotencyKey: "key-send-d-0001" }, null, NOW)
    const scheduled = { b: await get(B), c: await get(C), d: await get(D), rowsBeforeDue: (await rowsOf(B)).length + (await rowsOf(C)).length + (await rowsOf(D)).length }

    /* ---------- Cancel ---------- */

    const cancelled = view((await campaigns.cancelCampaign(admin, C)).campaign)
    const cancel = {
      c: cancelled,
      again: await caught(() => campaigns.cancelCampaign(admin, C)),
      sending: await caught(() => campaigns.cancelCampaign(admin, A)),
      draft: await caught(() => campaigns.cancelCampaign(admin, E)),
      audit: (await auditOf(C)).filter((a) => a.action === "campaign.cancelled").length,
    }

    /* ---------- The tick (what jobs.tick runs) ---------- */

    const pushes: string[] = []
    const push = (userId: string) => void pushes.push(userId)
    const t1 = await runTick({ now: later(MIN), push })
    const tick1 = { result: { sent: t1.sent, skipped: t1.skipped as Record<string, number> }, a: await get(A), b: await get(B), d: await get(D), aRows: await rowsOf(A), pushes: [...pushes] }
    // Next day, past B's time; D (due 26 hours ago, while nothing ran) is overdue.
    await runTick({ now: later(26 * HOUR + MIN), push })
    const tick2 = {
      a: await get(A),
      b: await get(B),
      c: await get(C),
      d: await get(D),
      bRows: await rowsOf(B),
      cRows: (await rowsOf(C)).length,
      dRows: (await rowsOf(D)).length,
      audit: [...(await auditOf(A)), ...(await auditOf(B)), ...(await auditOf(D))],
    }
    const listed = await campaigns.listCampaigns()
    const list = { statuses: listed.counts, first: listed.items[0]?.id ?? "" }

    /* ---------- Retention ---------- */

    const old = (id: string, created: Date, done: "sent" | "skipped" | null) =>
      d.insert(promoPushes).values({
        id,
        userId: "u_none",
        kind: "come_back",
        dedupeKey: `come_back:${id}`,
        title: "Old",
        body: "",
        url: "/",
        createdAt: created,
        sendAfter: created,
        expiresAt: new Date(created.getTime() + DAY),
        sentAt: done === "sent" ? created : null,
        skippedReason: done === "skipped" ? "stale" : null,
        skippedAt: done === "skipped" ? new Date(created.getTime() + DAY) : null,
      })
    await old("pp_purge_sent", ago(91 * DAY), "sent")
    await old("pp_purge_skipped", ago(100 * DAY), "skipped")
    await old("pp_keep_recent", ago(89 * DAY), "sent")
    await old("pp_keep_waiting", ago(95 * DAY), null)
    const purged = await purgeOldPromos(NOW)
    const left = (await d.select({ id: promoPushes.id }).from(promoPushes).where(inArray(promoPushes.id, ["pp_purge_sent", "pp_purge_skipped", "pp_keep_recent", "pp_keep_waiting"]))).map((x) => x.id)
    // The daily job: 03:05 Lagos, a day after NOW, with one more old row; a second call that night runs nothing.
    await old("pp_purge_daily", ago(120 * DAY), "sent")
    const p = localParts(later(DAY))
    const night = atLocal(p.year, p.month, p.day, 3, 5)
    const daily = await runDailyPromos(night)
    const dailyAgain = await runDailyPromos(new Date(night.getTime() + 10 * MIN))
    // 92 days on, campaign A's own rows go too, and its numbers stay on the campaign.
    await purgeOldPromos(later(92 * DAY))
    const purge = { purged, left, daily, dailyAgain, aAfter: await get(A), aRowsAfter: (await rowsOf(A)).length }

    return {
      baseline,
      draft,
      errors,
      saved,
      audience,
      test: { first: firstTest, again: { created: againTest.created }, rows: testRows, audit: testAudit, notice: { id: notice.id, kind: notice.kind, title: notice.title, url: notice.url } },
      sendNow: { campaign: sentNow, rows: aRows, retry, requeue, rowsAfterRetry, audit: sendNowAudit },
      scheduled,
      cancel,
      tick1,
      tick2,
      list,
      purge,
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
