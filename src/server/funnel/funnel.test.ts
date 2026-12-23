import assert from "node:assert/strict"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import { drizzle } from "drizzle-orm/pglite"
import { migrate } from "drizzle-orm/pglite/migrator"
import { FUNNEL_DEVICES, FUNNEL_FLOWS, isFunnelName, type FunnelDevice } from "../../lib/funnel"
import type { Db } from "../analytics/common"
import { funnelEvents } from "../db/schema/funnel"
import { checkouts, payments } from "../db/schema/payments"
import { users } from "../db/schema/people"
import { appOf, cleanPath, deviceFrom, deviceOf } from "./core"
import { funnelCsv, funnelReportDb, monthOf, monthWindow, stepRows, type FunnelRow } from "./report"

/* Yard's own funnel events: what a page may send, how a month of them becomes the steps, errors
 * and payments rows, and the CSV an admin downloads. The report runs on a real (in-memory)
 * database with every migration applied, so migration 0052 is checked too. */

let pg: PGlite
let d: ReturnType<typeof drizzle>
const db = () => d as unknown as Db

type Ev = { at: string; flow: string; kind?: "step" | "error"; name: string; detail?: string; device?: FunnelDevice; visitor: string }
async function ev(e: Ev) {
  await d.insert(funnelEvents).values({ at: new Date(e.at), flow: e.flow, kind: e.kind ?? "step", name: e.name, detail: e.detail ?? null, path: "/checkout", device: e.device ?? "desktop", visitorId: e.visitor })
}
/** One visitor walking a flow's steps up to and including `upTo`. */
async function walk(flow: keyof typeof FUNNEL_FLOWS, visitor: string, upTo: string, device: FunnelDevice = "desktop", at = "2026-11-10T10:00:00Z") {
  const steps: readonly string[] = FUNNEL_FLOWS[flow].steps
  for (const name of steps.slice(0, steps.indexOf(upTo) + 1)) await ev({ at, flow, name, device, visitor })
}

let n = 0
async function checkout(customerId: string, createdAt: string, status: string, paymentStatus: string | null) {
  const id = `ck_${++n}`
  await d.insert(checkouts).values({ id, customerId, idempotencyKey: `idem_${n}`, requestHash: "h", status, currency: "NGN", subtotalMinor: 1000, shippingMinor: 0, totalMinor: 1000, holdKey: `hold_${n}`, groups: [], shipTo: {}, createdAt: new Date(createdAt), expiresAt: new Date(Date.parse(createdAt) + 3_600_000) })
  if (paymentStatus) await d.insert(payments).values({ id: `pay_${n}`, checkoutId: id, customerId, provider: "stub", reference: `ref_${n}`, status: paymentStatus, amountMinor: 1000, currency: "NGN", createdAt: new Date(createdAt) })
}

const pick = (rows: FunnelRow[], section: string, flow: string, name: string, device = "all") => rows.find((r) => r.section === section && r.flow === flow && r.name === name && r.device === device)

before(async () => {
  pg = new PGlite()
  d = drizzle(pg)
  await migrate(d, { migrationsFolder: path.join(process.cwd(), "drizzle") })
  await d.insert(users).values([
    { id: "u_ada", kind: "shopper", name: "Ada Obi", email: "ada@example.test", demo: false },
    { id: "u_bola", kind: "shopper", name: "Bola Ade", email: "bola@example.test", demo: false },
    { id: "u_demo", kind: "shopper", name: "Demo Shopper", email: "demo@example.test", demo: true },
  ])

  // November 2026 checkout: 4 visitors reach the cart; 3 sign in; 2 reach payment; 1 reaches review.
  await walk("checkout", "anon_a", "review", "phone")
  await walk("checkout", "anon_b", "payment", "phone")
  await walk("checkout", "anon_c", "sign_in", "desktop")
  await walk("checkout", "anon_d", "bag", "tablet")
  // anon_a reloads the contact step: two events, still one visitor.
  await ev({ at: "2026-11-10T10:05:00Z", flow: "checkout", name: "contact", device: "phone", visitor: "anon_a" })
  // Errors.
  await ev({ at: "2026-11-10T10:06:00Z", flow: "checkout", kind: "error", name: "shipping_quote_slow", detail: "over_5s", device: "phone", visitor: "anon_a" })
  await ev({ at: "2026-11-10T10:07:00Z", flow: "checkout", kind: "error", name: "shipping_quote_slow", detail: "over_5s", device: "phone", visitor: "anon_b" })
  await ev({ at: "2026-11-10T10:08:00Z", flow: "seller_setup", kind: "error", name: "upload_failed", detail: "product_photo", device: "desktop", visitor: "anon_s1" })
  // Seller setup: one submits, one stops at the product step.
  await walk("seller_setup", "anon_s1", "submitted")
  await walk("seller_setup", "anon_s2", "product", "phone")
  // Outside November: never counted in it.
  await walk("checkout", "anon_old", "review", "desktop", "2026-10-31T23:59:59Z")
  await walk("checkout", "anon_new", "review", "desktop", "2026-12-01T00:00:00Z")

  // Payments in November: Ada paid, Bola's failed, the demo shopper's abandoned (left out in production).
  await checkout("u_ada", "2026-11-10T10:10:00Z", "paid", "succeeded")
  await checkout("u_bola", "2026-11-11T10:10:00Z", "failed", "failed")
  await checkout("u_demo", "2026-11-12T10:10:00Z", "expired", "abandoned")
  await checkout("u_ada", "2026-12-02T10:10:00Z", "paid", "succeeded")
})

after(async () => {
  await pg?.close()
})

describe("funnel names (src/lib/funnel.ts)", () => {
  it("accepts a flow's own steps and errors only", () => {
    assert.equal(isFunnelName("checkout", "step", "payment"), true)
    assert.equal(isFunnelName("checkout", "error", "place_order_failed"), true)
    assert.equal(isFunnelName("checkout", "step", "place_order_failed"), false)
    assert.equal(isFunnelName("checkout", "step", "submitted"), false)
    assert.equal(isFunnelName("seller_setup", "step", "submitted"), true)
    assert.equal(isFunnelName("nope", "step", "bag"), false)
    assert.equal(isFunnelName("checkout", "other", "bag"), false)
  })
})

describe("device and path (core.ts)", () => {
  it("reads phone, tablet and desktop from the user agent", () => {
    assert.equal(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"), "phone")
    assert.equal(deviceOf("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36"), "phone")
    assert.equal(deviceOf("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"), "tablet")
    assert.equal(deviceOf("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15"), "tablet")
    assert.equal(deviceOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"), "desktop")
    assert.equal(deviceOf("Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0", "?1"), "phone")
    assert.equal(deviceOf(null), "desktop")
  })

  it("tells the two apps from browsers", () => {
    // What the apps' own networking sends; no browser sends either.
    assert.equal(appOf("Yard/42 CFNetwork/1568.100.1 Darwin/24.0.0"), "iphone_app")
    assert.equal(appOf("okhttp/4.12.0"), "android_app")
    assert.equal(appOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CFNetwork/1 Darwin/24 Mobile/15E148"), null)
    assert.equal(appOf(null), null)
    // A build may say it outright; anything else in the header is ignored.
    assert.equal(deviceFrom(new Headers({ "user-agent": "Yard Android", "x-yard-app": "android" })), "android_app")
    assert.equal(deviceFrom(new Headers({ "user-agent": "Yard", "x-yard-app": "ios" })), "iphone_app")
    assert.equal(deviceFrom(new Headers({ "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0", "x-yard-app": "toaster" })), "desktop")
  })

  it("keeps only the page's path", () => {
    assert.equal(cleanPath("/checkout"), "/checkout")
    assert.equal(cleanPath("/checkout/confirmation?group=g_123&paid=1"), "/checkout/confirmation")
    assert.equal(cleanPath("/studio/onboarding#top"), "/studio/onboarding")
    assert.equal(cleanPath("https://evil.example/x"), null)
    assert.equal(cleanPath("//evil.example/x"), null)
    assert.equal(cleanPath("/a b"), null)
    assert.equal(cleanPath(undefined), null)
    assert.equal(cleanPath(`/${"x".repeat(200)}`)?.length, 120)
  })
})

describe("months (report.ts)", () => {
  it("windows a UTC month and refuses anything else", () => {
    const w = monthWindow("2026-12")
    assert.equal(w.from.toISOString(), "2026-12-01T00:00:00.000Z")
    assert.equal(w.to.toISOString(), "2027-01-01T00:00:00.000Z")
    assert.throws(() => monthWindow("2026-13"))
    assert.throws(() => monthWindow("2026-1"))
    assert.equal(monthOf(new Date("2026-12-15T18:00:00Z")), "2026-12")
    assert.equal(monthOf(new Date("2026-01-15T18:00:00Z"), 1), "2025-12")
  })
})

describe("stepRows", () => {
  it("counts reach, share of the first step and where each visitor stopped", () => {
    const rows = stepRows([
      { flow: "checkout", visitor: "v1", name: "bag", device: "phone", events: 1 },
      { flow: "checkout", visitor: "v1", name: "contact", device: "phone", events: 2 },
      { flow: "checkout", visitor: "v2", name: "bag", device: "desktop", events: 1 },
    ])
    const bag = pick(rows, "steps", "checkout", "bag")!
    assert.deepEqual([bag.visitors, bag.events, bag.ofStart, bag.stoppedHere], [2, 2, 1, 1])
    const contact = pick(rows, "steps", "checkout", "contact")!
    assert.deepEqual([contact.visitors, contact.events, contact.ofStart, contact.stoppedHere], [1, 2, 0.5, 1])
    // A visitor who skipped a step (the sign-in wall, when already signed in) still stops at their furthest one.
    assert.equal(pick(rows, "steps", "checkout", "sign_in")!.stoppedHere, 0)
    assert.equal(pick(rows, "steps", "checkout", "bag", "phone")!.visitors, 1)
    assert.equal(pick(rows, "steps", "checkout", "bag", "tablet")!.ofStart, null)
    // Every flow, step and device has a row, even with no events.
    assert.equal(rows.length, (FUNNEL_FLOWS.checkout.steps.length + FUNNEL_FLOWS.seller_setup.steps.length) * (1 + FUNNEL_DEVICES.length))
  })
})

describe("funnelReportDb (PGlite, all migrations)", () => {
  it("groups November's steps, errors and payments", async () => {
    const r = await funnelReportDb(db(), "2026-11", { realUsersOnly: true })
    assert.equal(r.from, "2026-11-01T00:00:00.000Z")
    assert.equal(r.to, "2026-12-01T00:00:00.000Z")

    const bag = pick(r.rows, "steps", "checkout", "bag")!
    assert.equal(bag.visitors, 4, "the October and December visitors stay out")
    assert.equal(pick(r.rows, "steps", "checkout", "sign_in")!.visitors, 3)
    const contact = pick(r.rows, "steps", "checkout", "contact")!
    assert.deepEqual([contact.visitors, contact.events], [2, 3])
    assert.equal(pick(r.rows, "steps", "checkout", "payment")!.visitors, 2)
    const review = pick(r.rows, "steps", "checkout", "review")!
    assert.deepEqual([review.visitors, review.ofStart, review.stoppedHere], [1, 0.25, 1])
    assert.equal(pick(r.rows, "steps", "checkout", "bag")!.stoppedHere, 1)
    assert.equal(pick(r.rows, "steps", "checkout", "sign_in")!.stoppedHere, 1)
    assert.equal(pick(r.rows, "steps", "checkout", "payment")!.stoppedHere, 1)
    assert.equal(pick(r.rows, "steps", "checkout", "bag", "phone")!.visitors, 2)
    assert.equal(pick(r.rows, "steps", "checkout", "bag", "tablet")!.visitors, 1)
    assert.equal(pick(r.rows, "steps", "checkout", "review", "desktop")!.visitors, 0)

    assert.equal(pick(r.rows, "steps", "seller_setup", "account")!.visitors, 2)
    assert.equal(pick(r.rows, "steps", "seller_setup", "submitted")!.visitors, 1)
    assert.equal(pick(r.rows, "steps", "seller_setup", "product")!.stoppedHere, 1)

    const slow = r.rows.find((x) => x.section === "errors" && x.name === "shipping_quote_slow")!
    assert.deepEqual([slow.detail, slow.device, slow.visitors, slow.events], ["over_5s", "phone", 2, 2])
    const upload = r.rows.find((x) => x.section === "errors" && x.name === "upload_failed")!
    assert.deepEqual([upload.flow, upload.detail, upload.visitors], ["seller_setup", "product_photo", 1])

    assert.equal(pick(r.rows, "payments", "checkout", "checkouts_started")!.events, 2, "the demo shopper's checkout stays out in production")
    assert.equal(pick(r.rows, "payments", "checkout", "payment_succeeded")!.events, 1)
    assert.equal(pick(r.rows, "payments", "checkout", "payment_failed")!.events, 1)
    assert.equal(pick(r.rows, "payments", "checkout", "payment_abandoned"), undefined)
    assert.equal(pick(r.rows, "payments", "checkout", "checkout_paid")!.events, 1)
  })

  it("counts demo shoppers too when the guard is off (demo and development)", async () => {
    const r = await funnelReportDb(db(), "2026-11")
    assert.equal(pick(r.rows, "payments", "checkout", "checkouts_started")!.events, 3)
    assert.equal(pick(r.rows, "payments", "checkout", "payment_abandoned")!.events, 1)
  })

  it("gives an empty month zeros, not an error", async () => {
    const r = await funnelReportDb(db(), "2025-01", { realUsersOnly: true })
    assert.ok(r.rows.filter((x) => x.section === "steps").every((x) => x.visitors === 0 && x.ofStart === null))
    assert.equal(r.rows.filter((x) => x.section === "errors").length, 0)
    assert.equal(pick(r.rows, "payments", "checkout", "checkouts_started")!.events, 0)
  })

  it("counts the apps as devices of their own, in the report and the CSV", async () => {
    await walk("checkout", "anon_ios", "payment", "iphone_app", "2026-09-10T10:00:00Z")
    await walk("checkout", "anon_droid", "sign_in", "android_app", "2026-09-10T10:00:00Z")
    const r = await funnelReportDb(db(), "2026-09", { realUsersOnly: true })
    assert.equal(pick(r.rows, "steps", "checkout", "bag")!.visitors, 2)
    assert.equal(pick(r.rows, "steps", "checkout", "payment", "iphone_app")!.visitors, 1)
    assert.equal(pick(r.rows, "steps", "checkout", "sign_in", "android_app")!.stoppedHere, 1)
    assert.equal(pick(r.rows, "steps", "checkout", "bag", "phone")!.visitors, 0, "an app is not a phone's browser")
    const csv = funnelCsv(r)
    assert.match(csv, /^2026-09,steps,checkout,payment,,iphone_app,1,1,1\.0000,1\r?$/m)
    assert.match(csv, /^2026-09,steps,checkout,payment,,android_app,0,0,0\.0000,0\r?$/m)
  })

  it("refuses an event with an unknown kind or device (migration 0052's checks)", async () => {
    await assert.rejects(d.insert(funnelEvents).values({ flow: "checkout", kind: "click", name: "bag", device: "desktop", visitorId: "anon_x" }))
    await assert.rejects(d.insert(funnelEvents).values({ flow: "checkout", kind: "step", name: "bag", device: "watch", visitorId: "anon_x" }))
  })
})

describe("funnelCsv", () => {
  it("writes a header and one line a row, with no names, emails or addresses", async () => {
    const r = await funnelReportDb(db(), "2026-11", { realUsersOnly: true })
    const csv = funnelCsv(r)
    const lines = csv.trimEnd().split("\r\n")
    assert.equal(lines[0], "month,section,flow,name,detail,device,visitors,events,share_of_first_step,stopped_here")
    assert.equal(lines.length, r.rows.length + 1)
    assert.ok(lines.includes("2026-11,steps,checkout,review,,all,1,1,0.2500,1"))
    assert.ok(lines.includes("2026-11,errors,checkout,shipping_quote_slow,over_5s,phone,2,2,,"))
    assert.ok(lines.includes("2026-11,payments,checkout,payment_failed,,all,1,1,,"))
    assert.ok(!/ada|bola|example\.test|anon_/i.test(csv), "no person and no visitor id in the file")
  })

  it("quotes commas and defuses formulas", () => {
    const csv = funnelCsv({ month: "2026-11", from: "", to: "", rows: [{ section: "errors", flow: "checkout", name: "=cmd", detail: "a,b", device: "all", visitors: 1, events: 1, ofStart: null, stoppedHere: null }] })
    assert.ok(csv.includes(`'=cmd,"a,b",all`))
  })
})

describe("what a page may send (contracts/funnel.ts)", () => {
  it("takes a known step and refuses anything else", async () => {
    const { funnelBody } = await import("../../lib/api/contracts/funnel")
    assert.equal(funnelBody.safeParse({ flow: "checkout", kind: "step", name: "payment", path: "/checkout" }).success, true)
    assert.equal(funnelBody.safeParse({ flow: "seller_setup", kind: "error", name: "upload_failed", detail: "product_photo" }).success, true)
    assert.equal(funnelBody.safeParse({ flow: "checkout", kind: "step", name: "upload_failed" }).success, false)
    assert.equal(funnelBody.safeParse({ flow: "checkout", kind: "error", name: "place_order_failed", detail: "Ada Obi" }).success, false)
    assert.equal(funnelBody.safeParse({ flow: "checkout", kind: "step", name: "bag", email: "ada@example.test" }).success, false)
  })
})
