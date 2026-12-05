import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * Offers & picks on a real database: the preferences API's back-compat (a body without `offers`
 * keeps it; consent recorded and cleared), each kind's selection with its once-per rules and
 * dedupe, the hook a sale fires, an admin campaign through queuePromo, and the 5-minute tick end to
 * end through a fake push sender (caps, the gap after another notification, opt-out at send time,
 * the send-time re-check, the stale skip, quiet hours and the 08:00 Lagos rollover, the in-app item
 * in category "offers"). It runs the real "server-only" modules in a child under the react-server
 * condition, on a throwaway database (YARD_DATA_DIR), at a fixed Friday 18:05 Lagos two months
 * ahead, so the demo seed's own catalogue is older than every window the kinds look at.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.PROMOS_CHILD
const DAY = 86_400_000
const HOUR = 3_600_000
const MIN = 60_000

type Row = { kind: string; key: string; title: string; body: string; url: string; sent: boolean; skipped: string | null; sendAfter: string }
type Note = { category: string; title: string; href: string | null; eventKey: string }

type ChildResult = {
  now: string
  prefs: {
    defaultOffers: boolean
    getShape: { email: string[]; inApp: string[] }
    on: { offers: boolean; at: string | null; source: string | null }
    afterOldAppBody: { offers: boolean; drops: boolean; at: string | null; source: string | null }
    afterEmailOnly: { offers: boolean }
    afterOnAgain: { at: string | null; source: string | null }
    off: { offers: boolean; at: string | null; source: string | null }
    zod: { oldApp: boolean; oldAppHasOffers: boolean; newApp: boolean; badSource: boolean; unknownTopLevel: boolean }
  }
  daily: { first: Record<string, number>; second: Record<string, number>; comeBack: Record<string, number>; nfAgain: number }
  drop: { draft: number; past: number; again: number }
  lowStock: { first: number; again: number; nextDay: number; nextWeek: number }
  cart: { first: number; again: number }
  charts: { first: number; again: number; saturday: number; recheck: { ok: boolean; title?: string; url?: string }; recheckUnfollowed: boolean }
  campaign: { queued: number; again: number; second: number; badUrl: string }
  hook: Row[]
  before: Record<string, Row[]>
  ticks: { t1: unknown; t2: unknown; night: { sent: number }; at0759: { sent: number }; at0800: { sent: number } }
  after: Record<string, Row[]>
  notes: Record<string, Note[]>
  pushes: { userId: string; category: string; title: string; href: string | null }[]
  erased: { erased: number; left: number }
}

if (!CHILD) {
  describe("Offers & picks on a real database", () => {
    let r: ChildResult
    before(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-promos-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, PROMOS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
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

    const only = (user: string, from: Record<string, Row[]> = r.before) => from[user] ?? []
    const one = (user: string, from: Record<string, Row[]> = r.before) => {
      const rows = only(user, from)
      assert.equal(rows.length, 1, `${user}: ${JSON.stringify(rows)}`)
      return rows[0]
    }

    describe("preferences API (offers)", () => {
      it("is off by default and GET carries inApp.offers next to the other flags", () => {
        assert.equal(r.prefs.defaultOffers, false)
        assert.deepEqual(r.prefs.getShape.inApp, ["back_in_stock", "brand_news", "drops", "offers", "price_drops"])
        assert.deepEqual(r.prefs.getShape.email, ["back_in_stock", "brand_news", "drops", "marketing", "price_drops"])
      })

      it("records when and from where offers were switched on", () => {
        assert.equal(r.prefs.on.offers, true)
        assert.equal(r.prefs.on.source, "prompt")
        assert.ok(r.prefs.on.at)
      })

      it("keeps offers (and its consent record) when an older app's body has no offers key", () => {
        assert.equal(r.prefs.zod.oldApp, true)
        assert.equal(r.prefs.zod.oldAppHasOffers, false)
        assert.equal(r.prefs.afterOldAppBody.drops, false)
        assert.equal(r.prefs.afterOldAppBody.offers, true)
        assert.equal(r.prefs.afterOldAppBody.at, r.prefs.on.at)
        assert.equal(r.prefs.afterOldAppBody.source, "prompt")
        assert.equal(r.prefs.afterEmailOnly.offers, true)
      })

      it("keeps the first consent record when offers is sent on again, and clears it when switched off", () => {
        assert.equal(r.prefs.afterOnAgain.at, r.prefs.on.at)
        assert.equal(r.prefs.afterOnAgain.source, "prompt")
        assert.deepEqual(r.prefs.off, { offers: false, at: null, source: null })
      })

      it("accepts offers and offersSource in the body and refuses an unknown source", () => {
        assert.equal(r.prefs.zod.newApp, true)
        assert.equal(r.prefs.zod.badSource, false)
        assert.equal(r.prefs.zod.unknownTopLevel, false)
      })
    })

    describe("1. new from brands you follow", () => {
      it("sums one followed brand's new pieces from the last 24 hours and links to the brand", () => {
        const row = one("u_nf1")
        assert.equal(row.kind, "new_from_follows")
        assert.equal(row.title, "pa brand added 3 new pieces")
        assert.equal(row.url, "/brands/pa")
        assert.match(row.key, /^new_from_follows:\d{4}-\d{2}-\d{2}$/)
      })

      it("rolls several brands into one push", () => {
        const row = only("u_nf2").find((x) => x.kind === "new_from_follows")!
        assert.equal(row.title, "2 brands you follow added 4 new pieces")
        assert.equal(row.url, "/")
      })

      it("skips shoppers with offers off or with new products and collections switched off", () => {
        assert.deepEqual(only("u_nfoff"), [])
        assert.deepEqual(only("u_nfnonews"), [])
      })

      it("runs once per Lagos day (the daily slot, and the dedupe key behind it)", () => {
        assert.ok(r.daily.first.new_from_follows >= 2)
        assert.deepEqual(r.daily.second, {})
        assert.equal(r.daily.nfAgain, 0)
      })
    })

    describe("2. drop announced", () => {
      it("tells opted-in followers who want drop news and have no reminder, once per drop", () => {
        for (const u of ["u_dr1", "u_dr2"]) {
          const row = one(u)
          assert.equal(row.kind, "drop_announced")
          assert.match(row.title, /^dr brand announced a drop: (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2}(:\d{2})?(am|pm)$/)
          assert.equal(row.url, "/drops/pp-drop")
          assert.equal(row.key, "drop_announced:dr_pp")
        }
        for (const u of ["u_drrem", "u_droff", "u_drno"]) assert.deepEqual(only(u), [], u)
        assert.equal(r.drop.again, 0)
      })

      it("ignores a draft drop and one that has already started", () => {
        assert.equal(r.drop.draft, 0)
        assert.equal(r.drop.past, 0)
      })
    })

    describe("3. saved item running low", () => {
      it("tells opted-in savers when a piece is down to 1–3 in all (untracked sizes count as plenty)", () => {
        const row = one("u_ls1")
        assert.equal(row.kind, "saved_low_stock")
        assert.equal(row.title, "Only 3 left: LS Tee")
        assert.equal(row.body, "ls brand. You saved this.")
        assert.equal(row.url, "/products/pp_ls")
        assert.deepEqual(only("u_lsoff"), [])
        assert.equal(r.lowStock.first, 1)
      })

      it("is once per product per shopper per 7 days", () => {
        assert.equal(r.lowStock.again, 0)
        assert.equal(r.lowStock.nextDay, 0)
        assert.equal(r.lowStock.nextWeek, 1)
      })

      it("is queued by a sale (commitHold → promoStockFell, after commit)", () => {
        assert.equal(r.hook.length, 1)
        assert.equal(r.hook[0].kind, "saved_low_stock")
        assert.equal(r.hook[0].title, "Only 2 left: HK Tee")
      })
    })

    describe("4. cart reminder", () => {
      it("reminds carts last changed 24–48 hours ago with no order since, once per cart", () => {
        const row = one("u_ct1")
        assert.equal(row.kind, "cart_reminder")
        assert.equal(row.title, "Still thinking? Your cart is waiting")
        assert.equal(row.body, "2 pieces from ct brand.")
        assert.equal(row.url, "/bag")
        assert.match(row.key, /^cart_reminder:cart_u_ct1:\d+$/)
        for (const u of ["u_ct2", "u_ct3", "u_ct4"]) assert.deepEqual(only(u), [], u)
        assert.equal(r.cart.first, 2)
        assert.equal(r.cart.again, 0)
      })
    })

    describe("5. weekly picks", () => {
      it("sends Fridays only with at least 5 pieces, with the city when Yard knows it", () => {
        const row = one("u_wp1")
        assert.equal(row.kind, "weekly_picks")
        assert.equal(row.title, "Fresh this week in Abuja: 5 new pieces for you")
        assert.match(row.key, /^weekly_picks:\d{4}-W\d{2}$/)
        assert.equal(row.url, "/")
        assert.equal(only("u_nf2").find((x) => x.kind === "weekly_picks")?.title, "Fresh this week: 5 new pieces for you")
        assert.deepEqual(only("u_wp2"), [], "4 pieces is not enough")
        assert.equal(only("u_nf1").filter((x) => x.kind === "weekly_picks").length, 0, "4 pieces is not enough")
      })
    })

    describe("6. come back", () => {
      it("writes to opted-in shoppers away 14 days with 5+ new pieces, at most once per 30 days", () => {
        const row = one("u_cb1")
        assert.equal(row.kind, "come_back")
        assert.match(row.title, /^\d+ new pieces since your last visit$/)
        assert.ok(Number(row.title.split(" ")[0]) >= 5)
        assert.deepEqual(only("u_cb2"), [], "seen 3 days ago")
        assert.ok(r.daily.comeBack.come_back >= 1)
      })
    })

    describe("7. charts", () => {
      it("tells followers of a city's top 3 about their best-ranked followed brand, once a week", () => {
        const row = one("u_ch1")
        assert.equal(row.kind, "charts")
        assert.equal(row.title, "ch1 brand is #1 on Lagos Charts this week")
        assert.equal(row.url, "/charts?chart=city&period=weekly&city=lagos")
        assert.equal(one("u_ch2").title, "ch2 brand is #2 on Lagos Charts this week")
        assert.deepEqual(only("u_ch3"), [], "#4")
        assert.deepEqual(only("u_choff"), [], "offers off")
        assert.equal(r.charts.first, 2)
        assert.equal(r.charts.again, 0)
      })

      it("only fires on the edition that closes the week (Sunday's)", () => {
        assert.equal(r.charts.saturday, 0)
      })

      it("re-checks the newest final weekly board and the follow before sending", () => {
        assert.deepEqual(r.charts.recheck, { ok: true, title: "ch1 brand is #1 on Lagos Charts this week", url: "/charts?chart=city&period=weekly&city=lagos" })
        assert.equal(r.charts.recheckUnfollowed, false)
      })
    })

    describe("campaigns (queuePromo)", () => {
      it("queues one row per opted-in, eligible shopper and is idempotent per dedupe key", () => {
        assert.equal(r.campaign.queued, 4, "u_cap1, u_cap7, u_gap, u_optout; not the suspended or opted-out account")
        assert.equal(r.campaign.again, 0)
        assert.equal(r.campaign.second, 1)
        assert.match(r.campaign.badUrl, /url must be a Yard path/)
        assert.deepEqual(only("u_susp"), [])
        assert.deepEqual(only("u_nfoff"), [])
      })
    })

    describe("the tick, end to end", () => {
      it("sends each kind through the push path and writes the in-app item in category offers", () => {
        for (const [u, kind] of [
          ["u_nf1", "new_from_follows"],
          ["u_dr1", "drop_announced"],
          ["u_ls1", "saved_low_stock"],
          ["u_ct1", "cart_reminder"],
          ["u_wp1", "weekly_picks"],
          ["u_cb1", "come_back"],
        ] as const) {
          const sent = only(u, r.after).filter((x) => x.sent)
          assert.deepEqual(
            sent.map((x) => x.kind),
            [kind],
            u,
          )
          const notes = r.notes[u] ?? []
          assert.equal(notes.length, 1, u)
          assert.equal(notes[0].category, "offers")
          assert.equal(notes[0].title, sent[0].title)
          assert.equal(notes[0].href, sent[0].url)
          assert.match(notes[0].eventKey, /^promo:pp_/)
          assert.ok(r.pushes.some((p) => p.userId === u && p.category === "offers" && p.title === sent[0].title), `${u} push`)
        }
        assert.equal(r.notes.u_nf1[0].title, "pa brand added 3 new pieces")
        assert.equal(r.notes.u_nf1[0].href, "/brands/pa")
      })

      it("sends the higher-priority promo and skips the rest with the 24-hour cap", () => {
        const nf2 = only("u_nf2", r.after)
        assert.equal(nf2.find((x) => x.kind === "weekly_picks")?.sent, true)
        assert.equal(nf2.find((x) => x.kind === "new_from_follows")?.skipped, "cap_24h")
        const cap1 = only("u_cap1", r.after)
        assert.equal(cap1.filter((x) => x.sent).length, 1)
        assert.deepEqual(cap1.filter((x) => !x.sent).map((x) => x.skipped), ["cap_24h"])
      })

      it("skips over the 7-day cap", () => {
        const fresh = only("u_cap7", r.after).filter((x) => x.key === "campaign:pp-a")
        assert.equal(fresh[0].skipped, "cap_7d")
      })

      it("waits while another notification is less than a minute old, then sends", () => {
        const t1 = r.ticks.t1 as { waiting: number }
        assert.ok(t1.waiting >= 1)
        assert.equal(only("u_gap", r.after)[0].sent, true)
        assert.equal((r.ticks.t2 as { sent: number }).sent, 1)
      })

      it("re-checks opt-in at send time", () => {
        assert.equal(only("u_optout", r.after)[0].skipped, "opted_out")
      })

      it("re-checks the claim right before sending: a drop reminder set, a cart touched since", () => {
        assert.equal(only("u_dr2", r.after)[0].skipped, "no_longer_true")
        assert.equal(only("u_ct5", r.after)[0].skipped, "no_longer_true")
      })

      it("skips promos still unsent 24 hours on as stale", () => {
        assert.equal(only("u_ch1", r.after)[0].skipped, "stale")
        assert.equal(only("u_ch2", r.after)[0].skipped, "stale")
      })

      it("holds a promo queued at night until 08:00 Lagos, not a minute before", () => {
        const row = only("u_night", r.after)[0]
        assert.equal(row.sendAfter.slice(11), "07:00:00.000Z")
        assert.equal(r.ticks.night.sent, 0)
        assert.equal(r.ticks.at0759.sent, 0)
        assert.equal(r.ticks.at0800.sent, 1)
        assert.equal(row.sent, true)
      })
    })

    describe("erasure", () => {
      it("deletes the shopper's promo rows", () => {
        assert.ok(r.erased.erased >= 1)
        assert.equal(r.erased.left, 0)
      })
    })
  })
} else {
  async function run(): Promise<ChildResult> {
    const { eq, inArray } = await import("drizzle-orm")
    const { db, withTx } = await import("../db")
    const { brands, chartEntries, chartSnapshots, notifications, shopperFollows, shopperReminders, shopperWishlist, users } = await import("../db/schema")
    const { catalogCategories, catalogProducts, catalogVariants } = await import("../db/schema/catalog")
    const { drops, notificationPreferences, promoPushes, pushDevices } = await import("../db/schema/engagement")
    const { cartLines, carts } = await import("../db/schema/payments")
    const { orderGroups, orderRefs } = await import("../db/schema/orders")
    const { getPreferences, updatePreferences } = await import("../email/preferences")
    const { preferencesPatchBody } = await import("../follows/contracts")
    const { commitHold, holdStock } = await import("../catalog/stock")
    const kinds = await import("./kinds")
    const { queuePromo, runPromoTick } = await import("./outbox")
    const { eraseCustomerData, runDailyPromos } = await import("./index")
    const { promoHooksIdle } = await import("./hooks")
    const d = await db()

    // A Friday, 18:05 Lagos (17:05 UTC), two months ahead.
    let t = Date.now() + 60 * DAY
    t = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), new Date(t).getUTCDate(), 17, 5)
    while (new Date(t).getUTCDay() !== 5) t += DAY
    const NOW = new Date(t)
    const ago = (ms: number) => new Date(NOW.getTime() - ms)
    const later = (ms: number) => new Date(NOW.getTime() + ms)
    const ymd = (x: Date) => x.toISOString().slice(0, 10)

    /* ---------- Fixtures ---------- */

    await d.insert(catalogCategories).values([{ slug: "promo-a", name: "Promo A" }, { slug: "promo-ls", name: "Promo LS" }]).onConflictDoNothing()
    const brand = (key: string, city = "Lagos", citySlug = "lagos") =>
      d.insert(brands).values({ id: `b_${key}`, handle: key, name: `${key} brand`, city, citySlug, country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
    for (const b of ["pa", "pb", "dr", "ls", "ct", "wp2", "ch1", "ch2", "ch4", "hk"]) await brand(b)
    await brand("wp", "Abuja", "abuja")
    const product = async (id: string, b: string, publishedAt: Date, o: { title?: string; category?: string; variants?: { id: string; onHand: number; trackStock?: boolean }[] } = {}) => {
      await d.insert(catalogProducts).values({ id, brandId: `b_${b}`, slug: id, title: o.title ?? id, categorySlug: o.category ?? "promo-a", priceMinor: 100_000, currency: "NGN", status: "published", publishedAt })
      for (const v of o.variants ?? [{ id: `${id}_v`, onHand: 5 }]) await d.insert(catalogVariants).values({ id: v.id, productId: id, brandId: `b_${b}`, sku: v.id, options: { Size: v.id }, onHand: v.onHand, trackStock: v.trackStock ?? true })
    }
    for (const i of [1, 2, 3]) await product(`pp_new${i}`, "pa", ago(2 * HOUR))
    await product("pp_old", "pa", ago(30 * HOUR))
    await product("pp_new4", "pb", ago(3 * HOUR))
    for (const i of [1, 2, 3, 4, 5]) await product(`pp_wp${i}`, "wp", ago(2 * DAY))
    for (const i of [1, 2, 3, 4]) await product(`pp_wq${i}`, "wp2", ago(2 * DAY))
    await product("pp_ls", "ls", ago(10 * DAY), { title: "LS Tee", category: "promo-ls", variants: [{ id: "v_ls1", onHand: 2 }, { id: "v_ls2", onHand: 1 }] })
    await product("pp_lsmany", "ls", ago(10 * DAY), { category: "promo-ls", variants: [{ id: "v_lsmany", onHand: 10 }] })
    await product("pp_lsun", "ls", ago(10 * DAY), { category: "promo-ls", variants: [{ id: "v_lsun", onHand: 0, trackStock: false }] })
    await product("pp_ct", "ct", ago(10 * DAY), { variants: [{ id: "v_ct", onHand: 5 }] })
    // The sale hook runs on the wall clock, so this one is public now.
    await product("pp_hk", "hk", new Date(Date.now() - DAY), { title: "HK Tee", category: "promo-ls", variants: [{ id: "v_hk", onHand: 3 }] })

    const shopper = async (id: string, o: { offers?: boolean; city?: string; seen?: Date; status?: "active" | "suspended" } = {}) => {
      await d.insert(users).values({ id, kind: "shopper", name: id, email: `${id}@example.test`, city: o.city ?? null, status: o.status ?? "active", demo: false, createdAt: ago(100 * DAY) })
      await d.insert(pushDevices).values({ id: `pd_${id}`, userId: id, platform: "ios", token: `tok_${id}`, lastSeenAt: o.seen ?? ago(DAY) })
      if (o.offers) await withTx(() => updatePreferences(id, { inApp: { offers: true } }, { offersSource: "prompt", now: ago(30 * DAY) }))
    }
    const follow = (u: string, b: string) => d.insert(shopperFollows).values({ userId: u, brandId: `b_${b}` })
    const save = (u: string, p: string, b: string) => d.insert(shopperWishlist).values({ userId: u, productId: p, brandId: `b_${b}` })

    for (const u of ["u_nf1", "u_nf2", "u_nfnonews", "u_dr1", "u_dr2", "u_drrem", "u_drno", "u_ls1", "u_ct1", "u_ct2", "u_ct3", "u_ct4", "u_ct5", "u_wp2", "u_cb2", "u_ch1", "u_ch2", "u_ch3", "u_cap1", "u_cap7", "u_gap", "u_optout", "u_night", "u_hk"]) await shopper(u, { offers: true, seen: u === "u_cb2" ? ago(3 * DAY) : undefined })
    for (const u of ["u_nfoff", "u_droff", "u_lsoff", "u_choff", "u_pref"]) await shopper(u)
    await shopper("u_wp1", { offers: true, city: "Abuja" })
    await shopper("u_cb1", { offers: true, seen: ago(20 * DAY) })
    await shopper("u_susp", { offers: true, status: "suspended" })
    await withTx(() => updatePreferences("u_nfnonews", { inApp: { brand_news: false } }))
    await withTx(() => updatePreferences("u_drno", { inApp: { drops: false } }))

    for (const u of ["u_nf1", "u_nf2", "u_nfoff", "u_nfnonews"]) await follow(u, "pa")
    await follow("u_nf2", "pb")
    for (const u of ["u_dr1", "u_dr2", "u_drrem", "u_droff", "u_drno"]) await follow(u, "dr")
    for (const p of ["pp_ls", "pp_lsmany", "pp_lsun"]) await save("u_ls1", p, "ls")
    await save("u_lsoff", "pp_ls", "ls")
    await save("u_hk", "pp_hk", "hk")
    await follow("u_wp1", "wp")
    await follow("u_wp2", "wp2")
    await follow("u_ch1", "ch1")
    await follow("u_ch1", "ch2")
    await follow("u_ch2", "ch2")
    await follow("u_ch3", "ch4")
    await follow("u_choff", "ch1")

    /* ---------- Preferences API (what PATCH parses and calls) ---------- */

    const prefRow = async (u: string) => {
      const [p] = await d.select().from(notificationPreferences).where(eq(notificationPreferences.userId, u))
      return { offers: p.inappOffers, drops: p.inappDrops, at: p.offersConsentAt?.toISOString() ?? null, source: p.offersConsentSource }
    }
    const fresh = await getPreferences("u_pref")
    const patch = async (u: string, body: unknown) => {
      const parsed = preferencesPatchBody.parse(body)
      const { offersSource, ...rest } = parsed
      // The route's call: the source defaults to "settings" (or "web" from a browser).
      await withTx(() => updatePreferences(u, rest, { offersSource: offersSource ?? "settings", now: NOW }))
    }
    await withTx(() => updatePreferences("u_pref", { inApp: { offers: true } }, { offersSource: "prompt", now: ago(DAY) }))
    const on = await prefRow("u_pref")
    const oldAppBody = { inApp: { drops: false } }
    const oldApp = preferencesPatchBody.safeParse(oldAppBody)
    await patch("u_pref", oldAppBody)
    const afterOldAppBody = await prefRow("u_pref")
    await patch("u_pref", { email: { marketing: true } })
    const afterEmailOnly = await prefRow("u_pref")
    await patch("u_pref", { inApp: { offers: true }, offersSource: "web" })
    const afterOnAgain = await prefRow("u_pref")
    await patch("u_pref", { inApp: { offers: false } })
    const off = await prefRow("u_pref")
    const prefs: ChildResult["prefs"] = {
      defaultOffers: fresh.inApp.offers,
      getShape: { email: Object.keys(fresh.email).sort(), inApp: Object.keys(fresh.inApp).sort() },
      on: { offers: on.offers, at: on.at, source: on.source },
      afterOldAppBody,
      afterEmailOnly: { offers: afterEmailOnly.offers },
      afterOnAgain: { at: afterOnAgain.at, source: afterOnAgain.source },
      off: { offers: off.offers, at: off.at, source: off.source },
      zod: {
        oldApp: oldApp.success,
        oldAppHasOffers: oldApp.success && "offers" in (oldApp.data.inApp ?? {}),
        newApp: preferencesPatchBody.safeParse({ inApp: { offers: true }, offersSource: "web" }).success,
        badSource: preferencesPatchBody.safeParse({ inApp: { offers: true }, offersSource: "email" }).success,
        unknownTopLevel: preferencesPatchBody.safeParse({ inApp: { offers: true }, push: true }).success,
      },
    }

    /* ---------- Kinds ---------- */

    // Drops: one scheduled in two days, a draft, and one that has started.
    await d.insert(drops).values([
      { id: "dr_pp", brandId: "b_dr", slug: "pp-drop", name: "PP Drop", access: "first_come", status: "scheduled", startsAt: later(2 * DAY), endsAt: later(3 * DAY) },
      { id: "dr_draft", brandId: "b_dr", slug: "pp-draft", name: "PP Draft", access: "first_come", status: "draft", startsAt: later(2 * DAY), endsAt: later(3 * DAY) },
      { id: "dr_past", brandId: "b_dr", slug: "pp-past", name: "PP Past", access: "first_come", status: "scheduled", startsAt: ago(HOUR), endsAt: later(DAY) },
    ])
    await d.insert(shopperReminders).values({ userId: "u_drrem", dropId: "dr_pp", brandId: "b_dr" })

    // Carts: changed 30 h ago (twice, one touched again later), 10 h ago, 50 h ago, and 30 h ago with an order since.
    const cart = async (u: string, changed: Date, qty = 2) => {
      await d.insert(carts).values({ id: `cart_${u}`, customerId: u, createdAt: changed, updatedAt: changed })
      await d.insert(cartLines).values({ id: `cl_${u}`, cartId: `cart_${u}`, variantId: "v_ct", qty, addedAt: changed, updatedAt: changed })
    }
    await cart("u_ct1", ago(30 * HOUR))
    await cart("u_ct2", ago(10 * HOUR))
    await cart("u_ct3", ago(50 * HOUR))
    await cart("u_ct4", ago(30 * HOUR))
    await cart("u_ct5", ago(30 * HOUR), 1)
    await d.insert(orderGroups).values({ id: "og_ct4", customerId: "u_ct4", reference: "PP-CT4" })
    await d.insert(orderRefs).values({ id: "or_ct4", groupId: "og_ct4", reference: "PP-CT4-1", brandId: "b_ct", customerId: "u_ct4", placedAt: ago(20 * HOUR), status: "placed", currency: "NGN", subtotalMinor: 1000, shippingMinor: 0, totalMinor: 1000, items: [], shipToCountry: "NG", source: "seed" })

    // 12:05 Lagos: come back. 18:05 Friday: weekly picks and new from follows; a second call runs nothing.
    const comeBack = await runDailyPromos(ago(6 * HOUR))
    const first = await runDailyPromos(NOW)
    const second = await runDailyPromos(NOW)
    const nfAgain = await kinds.queueNewFromFollows(NOW)
    const daily = { first, second, comeBack, nfAgain }
    // Come back is once per 30 days, whatever the date.
    await kinds.queueComeBack(later(DAY))

    const dropAnnounced = await kinds.queueDropAnnounced("dr_pp", NOW)
    void dropAnnounced
    const drop = { again: await kinds.queueDropAnnounced("dr_pp", NOW), draft: await kinds.queueDropAnnounced("dr_draft", NOW), past: await kinds.queueDropAnnounced("dr_past", NOW) }
    // u_dr2 sets a reminder after the promo was queued: the re-check drops it.
    await d.insert(shopperReminders).values({ userId: "u_dr2", dropId: "dr_pp", brandId: "b_dr" })

    const lowStock = {
      first: await kinds.queueSavedLowStock(["v_ls1", "v_lsmany", "v_lsun"], NOW),
      again: await kinds.queueSavedLowStock(["v_ls2"], NOW),
      nextDay: await kinds.queueSavedLowStock(["v_ls1"], later(DAY)),
      nextWeek: 0,
    }

    const cartResult = { first: await kinds.queueCartReminders(NOW), again: await kinds.queueCartReminders(NOW) }
    // u_ct5 comes back and changes the cart before the tick: the reminder is no longer true.
    await d.update(cartLines).set({ qty: 2, updatedAt: NOW }).where(eq(cartLines.id, "cl_u_ct5"))

    // Charts: the weekly City board edition that closed the Sunday before NOW, written at 00:05 UTC Monday.
    const sunday = ymd(ago(5 * DAY))
    const chNow = new Date(`${ymd(ago(4 * DAY))}T00:05:00Z`)
    const entry = (rank: number, b: string) => ({ rank, subjectType: "brand" as const, subjectId: `b_${b}`, brandId: `b_${b}`, score: 1, components: {}, stats: { label: "", figure: "" } })
    const write = (edition: string) => ({ key: { chart: "city", period: "weekly", scope: "city:lagos" }, edition, status: "final", cohortSize: 9, computedAt: chNow, entries: [entry(1, "ch1"), entry(2, "ch2"), entry(4, "ch4")] }) as never
    await d.insert(chartSnapshots).values({ id: "cs_pp", chart: "city", period: "weekly", scope: "city:lagos", edition: sunday, status: "final", cohortSize: 9 })
    await d.insert(chartEntries).values(
      [entry(1, "ch1"), entry(2, "ch2"), entry(4, "ch4")].map((e) => ({ snapshotId: "cs_pp", rank: e.rank, subjectType: "brand", subjectId: e.subjectId, brandId: e.brandId, score: 1, peakRank: e.rank, editionsOnChart: 1, movement: "new", stats: {}, components: {} })),
    )
    const chartsFirst = await kinds.queueChartPromos([write(sunday)], chNow)
    const chartsAgain = await kinds.queueChartPromos([write(sunday)], chNow)
    const chartsSaturday = await kinds.queueChartPromos([write(ymd(ago(6 * DAY)))], new Date(`${ymd(ago(5 * DAY))}T00:05:00Z`))
    const [chRow] = await d.select().from(promoPushes).where(eq(promoPushes.userId, "u_ch1"))
    const rc = await kinds.recheck(chRow, new Date(chNow.getTime() + 8 * HOUR))
    await d.delete(shopperFollows).where(eq(shopperFollows.userId, "u_ch1"))
    const rcGone = await kinds.recheck(chRow, new Date(chNow.getTime() + 8 * HOUR))
    const charts = { first: chartsFirst, again: chartsAgain, saturday: chartsSaturday, recheck: rc.ok ? { ok: true, title: rc.copy?.title, url: rc.url } : { ok: false }, recheckUnfollowed: rc.ok && rcGone.ok }

    // Campaigns.
    const campaignInput = { userIds: ["u_cap1", "u_cap1", "u_cap7", "u_gap", "u_optout", "u_susp", "u_nfoff"], dedupeKey: "campaign:pp-a", title: "The weekend edit", body: "Hand-picked for the weekend.", url: "/shop", now: NOW }
    const queued = (await queuePromo(campaignInput)).queued
    const again = (await queuePromo(campaignInput)).queued
    const secondCampaign = (await queuePromo({ ...campaignInput, userIds: ["u_cap1"], dedupeKey: "campaign:pp-b", title: "Another one" })).queued
    let badUrl = ""
    try {
      await queuePromo({ ...campaignInput, dedupeKey: "campaign:pp-bad", url: "https://example.com/x" })
    } catch (e) {
      badUrl = String((e as Error).message)
    }
    const campaign = { queued, again, second: secondCampaign, badUrl }
    // u_cap7 already had 3 promos this week (none in the last 24 h).
    for (const n of [2, 3, 4]) {
      await d.insert(promoPushes).values({ id: `pp_old_${n}`, userId: "u_cap7", kind: "campaign", dedupeKey: `campaign:old-${n}`, title: "Earlier", body: "", url: "/", createdAt: ago(n * DAY), sendAfter: ago(n * DAY), expiresAt: ago(n * DAY - DAY), sentAt: ago(n * DAY) })
    }
    // u_gap got an order notice 30 s before the first tick.
    await d.insert(notifications).values({ id: "nt_pp_gap", recipientKind: "shopper", recipientId: "u_gap", eventKey: "test:gap", category: "order_shipped", title: "Your order is on its way", body: "", createdAt: later(30_000) })
    // u_optout switches offers off after the campaign was queued.
    await withTx(() => updatePreferences("u_optout", { inApp: { offers: false } }))

    // A sale of HK Tee (3 → 2 left), through the real stock path and its after-commit hook.
    await withTx(async (tx) => {
      const held = await holdStock(tx, { holdKey: "hk_pp", lines: [{ variantId: "v_hk", qty: 1 }] })
      if (!held.ok) throw new Error("hold failed")
    })
    await withTx((tx) => commitHold(tx, "hk_pp"))
    await promoHooksIdle()

    const rowsOf = async (ids: string[]) => {
      const rows = await d.select().from(promoPushes).where(inArray(promoPushes.userId, ids))
      const out: Record<string, Row[]> = {}
      for (const x of rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.kind.localeCompare(b.kind))) {
        if (x.id.startsWith("pp_old_")) continue
        ;(out[x.userId] ??= []).push({ kind: x.kind, key: x.dedupeKey, title: x.title, body: x.body, url: x.url, sent: !!x.sentAt, skipped: x.skippedReason, sendAfter: x.sendAfter.toISOString() })
      }
      return out
    }
    const everyone = (await d.select({ id: users.id }).from(users).where(inArray(users.id, [...(await d.selectDistinct({ id: promoPushes.userId }).from(promoPushes)).map((x) => x.id), "u_nfoff", "u_susp"]))).map((x) => x.id)
    const hook = (await rowsOf(["u_hk"])).u_hk ?? []
    const beforeRows = await rowsOf(everyone)

    /* ---------- The tick ---------- */

    const pushes: ChildResult["pushes"] = []
    const push = (userId: string, n: { category: string; title: string; href: string | null }) => void pushes.push({ userId, category: n.category, title: n.title, href: n.href })
    const t1 = await runPromoTick({ now: later(MIN), push, recheck: kinds.recheck })
    const t2 = await runPromoTick({ now: later(3 * MIN), push, recheck: kinds.recheck })
    // 23:05 Lagos: a campaign for u_night waits for 08:00 Saturday.
    await queuePromo({ userIds: ["u_night"], dedupeKey: "campaign:pp-night", title: "Saturday picks", body: "Up early?", url: "/", now: later(5 * HOUR) })
    const night = await runPromoTick({ now: later(5 * HOUR + MIN), push, recheck: kinds.recheck })
    const saturday0800 = new Date(`${ymd(later(DAY))}T07:00:00Z`)
    const at0759 = await runPromoTick({ now: new Date(saturday0800.getTime() - MIN), push, recheck: kinds.recheck })
    const at0800 = await runPromoTick({ now: saturday0800, push, recheck: kinds.recheck })
    lowStock.nextWeek = await kinds.queueSavedLowStock(["v_ls1"], later(8 * DAY))

    const afterRows = await rowsOf([...everyone, "u_night"])
    const noteRows = await d.select().from(notifications).where(eq(notifications.category, "offers"))
    const notes: Record<string, Note[]> = {}
    for (const n of noteRows) (notes[n.recipientId] ??= []).push({ category: n.category, title: n.title, href: n.href, eventKey: n.eventKey })

    const erased = await withTx((tx) => eraseCustomerData(tx, "u_nf1"))
    const left = (await d.select({ id: promoPushes.id }).from(promoPushes).where(eq(promoPushes.userId, "u_nf1"))).length

    return {
      now: NOW.toISOString(),
      prefs,
      daily,
      drop,
      lowStock,
      cart: cartResult,
      charts,
      campaign,
      hook,
      before: beforeRows,
      ticks: { t1, t2, night, at0759, at0800 },
      after: afterRows,
      notes,
      pushes,
      erased: { erased: erased.erased, left },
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
