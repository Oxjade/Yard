import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { editorConfigFromDto, editorConfigToDto, saveStudioStorefrontDraft, storefrontBrandFromApi, storefrontConfigFromDto, type StorefrontConfigDto } from "../../lib/api/storefront"
import { resolveShopPalette, shopLooks, shopPaletteOf } from "../../lib/storefront/colours"
import { changeSummary, normalize } from "../../components/studio/storefront-editor/model"
import { onboardingDataFromServer, onboardingStepData } from "../../components/studio/onboarding/remote"
import { onboardingStepSchemas, storefrontColoursBody, storefrontColoursPreviewQuery, storefrontConfig, type StorefrontConfigInput } from "./contracts"

/*
 * Shop colours on the server (catalog/storefront.ts setShopColours and getShopColours, the public
 * reads in catalog/public.ts, the contracts and the web's mappers). The save is checked on the real
 * functions: they are "server-only" and read the app's database (db()), so they run in a child
 * under the react-server condition, on a throwaway PGlite data directory with every migration
 * applied (like media/brand-logo.test.ts). The child writes down what each step left behind.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.SHOP_COLOURS_CHILD

const LOUD = { page: "#f5ff00", main: "#6d19d9" }
const FOREST = { page: "#10291f", main: "#c8ff3d" }
const LIVE: StorefrontConfigInput = {
  template: "street",
  accent: "ember",
  typePreset: "expanded",
  intro: "What shoppers see",
  announcement: { text: "Drop 07 lands Friday", href: "/drops" },
  coverPath: "/media/fashion/cover.jpg",
  sections: [{ id: "hero", type: "hero", enabled: true }],
}
/** The seller's unfinished edits: they must never go live with a colour. */
const EDITED: StorefrontConfigInput = { ...LIVE, intro: "Not ready yet", template: "minimal" }

type Json = Record<string, unknown>
type Refusal = { status: number; code: string; message: string }
type State = { versions: { version: number; config: Json; note: string | null; publishedBy: string | null }[]; draft: { config: Json; revision: number; baseVersion: number } | null; behindLive: boolean; audits: { action: string; target: string; meta: Json }[] }
type Saved = { live: boolean; version: number | null; current: { accent: string; colours: unknown; palette: unknown } }
type Public = { storefront: { version: number; config: Json } | null; collection: Json; palette: unknown }
type Colours = { current: Saved["current"]; live: boolean; looks: { id: string; palette: unknown }[] }

type Result = {
  classic: { public: Public; colours: Colours }
  first: { saved: Saved; state: State; public: Public; colours: Colours }
  again: { saved: Saved; state: State }
  draftOnly: { saved: Saved; state: State }
  back: { saved: Saved; state: State; public: Public }
  published: { state: State }
  race: { versions: number[]; saved: (number | null)[] }
  behind: { saved: Saved; state: State }
  unpublished: { before: Colours; saved: Saved; state: State; public: Public; after: Colours }
  refused: Record<string, { colours: Refusal | null; publish: Refusal | null; state: State }>
  reviewDraft: { saved: Saved; state: State }
  /** Whole-document saves from the editor: one that doesn't know about colours, then one that takes them away. */
  editor: { without: State["draft"]; gone: State["draft"] }
  takenDown: { before: Colours; saved: Saved; after: Colours }
  application: { tapped: Json; edited: Json; same: Json; revisions: number[]; approved: Json }
  founding: { saved: Saved; launched: boolean }
}

if (!CHILD) {
  describe("shop colours: what the API accepts", () => {
    const fieldsOf = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) => r.error?.issues.map((i) => `${i.path.join(".")}: ${i.message}`)

    it("a config with colours in any case, kept lower case; null and absent are the classic shop", () => {
      assert.deepEqual(storefrontConfig.parse({ ...LIVE, colours: { page: "#F5FF00", main: "#6D19D9" } }).colours, LOUD)
      assert.equal(storefrontConfig.parse({ ...LIVE, colours: null }).colours, null)
      assert.ok(!("colours" in storefrontConfig.parse(LIVE)))
    })

    it("anything else is refused at its field", () => {
      const bad = (colours: unknown) => fieldsOf(storefrontConfig.safeParse({ ...LIVE, colours }))
      assert.deepEqual(bad({ page: "#fff", main: "red" }), ["colours.page: Use a colour like #6d19d9.", "colours.main: Use a colour like #6d19d9."])
      for (const v of ["#f5ff00", { page: "#f5ff00" }, { page: "#f5ff00ff", main: "#080808" }, { ...LOUD, ink: "#000000" }, { ...LOUD, palette: {} }]) assert.ok(bad(v)?.length, JSON.stringify(v))
      assert.ok(fieldsOf(storefrontConfig.safeParse({ ...LIVE, palette: resolveShopPalette(LOUD) }))?.length, "a palette is never saved")
    })

    it("PUT …/colours takes an accent and a pair, and a left-out pair as null", () => {
      assert.deepEqual(storefrontColoursBody.parse({ accent: "violet", colours: LOUD }), { accent: "violet", colours: LOUD })
      assert.deepEqual(storefrontColoursBody.parse({ accent: "acid" }), { accent: "acid", colours: null })
      assert.ok(!storefrontColoursBody.safeParse({ colours: LOUD }).success)
      assert.ok(!storefrontColoursBody.safeParse({ accent: "violet", colours: LOUD, intro: "no" }).success)
      assert.ok(!storefrontColoursPreviewQuery.safeParse({ page: "#f5ff00" }).success)
    })
  })

  describe("shop colours: in the web's own copies of a config", () => {
    const profile = { id: "b", handle: "b", name: "Brand", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], verified: true, reviewStatus: "verified", joinedAt: null, followersBase: 0, timeZone: "Africa/Lagos" }
    const brand = storefrontBrandFromApi(profile, null, [])
    const live = { ...LIVE, colours: LOUD, palette: resolveShopPalette(LOUD) } as StorefrontConfigDto

    it("the shop page keeps the colours, never the palette", () => {
      const config = storefrontConfigFromDto(live)
      assert.deepEqual(config.colours, LOUD)
      assert.ok(!("palette" in config))
    })

    it("the editor carries them from a read (palette and all) to a save the server takes", () => {
      const doc = normalize(editorConfigFromDto(live, brand), brand)
      assert.deepEqual(doc.colours, LOUD)
      assert.deepEqual(storefrontConfig.parse(editorConfigToDto(doc, brand)).colours, LOUD)
    })

    it("a classic shop's document has no colours at all, however it was saved", () => {
      const from = (colours?: null) => normalize(editorConfigFromDto({ ...LIVE, ...(colours === null ? { colours } : {}) } as StorefrontConfigDto, brand), brand)
      assert.deepEqual(from(null), from())
      assert.ok(!("colours" in from(null)))
    })

    it("the list of changes says colours for either kind of look, once", () => {
      const a = normalize(LIVE, brand)
      assert.deepEqual(changeSummary({ ...a, colours: LOUD }, a), ["colours"])
      assert.deepEqual(changeSummary({ ...a, colours: LOUD, accent: "rose" }, a), ["colours"])
      assert.deepEqual(changeSummary({ ...a, accent: "rose" }, a), ["colours"])
      assert.deepEqual(changeSummary({ ...a, colours: null }, a), [])
    })

    it("a save says it when a shop has no colours, so the server never has to guess", async (t) => {
      const sent: Json[] = []
      t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
        sent.push((JSON.parse(String(init.body)) as { config: Json }).config)
        return Response.json({ draft: {} })
      })
      const doc = normalize(editorConfigFromDto(LIVE as StorefrontConfigDto, brand), brand)
      await saveStudioStorefrontDraft(editorConfigToDto(doc, brand), 1)
      await saveStudioStorefrontDraft(editorConfigToDto({ ...doc, colours: LOUD }, brand), 2)
      assert.deepEqual(sent.map((c) => c.colours), [null, LOUD])
    })

    it("onboarding's storefront step keeps them there and back", () => {
      const data = onboardingDataFromServer({ storefront: { coverPath: "/media/fashion/cover.jpg", accent: "violet", colours: LOUD, typePreset: "condensed", template: "street" } }, { name: "Ada", email: "ada@example.test", provider: "email" }, "shopper")
      assert.deepEqual(data.storefront.colours, LOUD)
      assert.deepEqual(onboardingStepSchemas.storefront.parse(onboardingStepData("storefront", data)).colours, LOUD)
      const older = onboardingDataFromServer({ storefront: { accent: "violet" } }, { name: "Ada", email: "ada@example.test", provider: "email" }, "shopper")
      assert.equal(older.storefront.colours, null)
    })
  })

  describe("shop colours: one tap from the app", () => {
    let dir: string
    let r: Result
    before(() => {
      dir = mkdtempSync(path.join(tmpdir(), "yard-shop-colours-"))
      const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
        env: { ...process.env, SHOP_COLOURS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
        encoding: "utf8",
        timeout: 180_000,
      })
      r = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop()!) as Result
    })
    after(() => rmSync(dir, { recursive: true, force: true }))

    it("a classic shop reads exactly as it was saved, and describes the black shop to Studio", () => {
      assert.deepEqual(r.classic.public.storefront?.config, LIVE)
      assert.deepEqual(Object.keys(r.classic.public.collection).sort(), ["brand", "collection"])
      assert.equal(r.classic.public.palette, null)
      assert.deepEqual(r.classic.colours.current, { accent: "ember", colours: null, palette: shopPaletteOf({ accent: "ember", colours: null }) })
      assert.equal(r.classic.colours.live, true)
      assert.deepEqual(r.classic.colours.looks, shopLooks.map((l) => ({ ...l, palette: shopPaletteOf(l) })))
    })

    it("puts what is live in the new colours, and leaves the unfinished edits in the draft", () => {
      assert.deepEqual(r.first.saved, { live: true, version: 2, current: { accent: "violet", colours: LOUD, palette: resolveShopPalette(LOUD) } })
      const { versions, draft } = r.first.state
      assert.deepEqual(versions.map((v) => v.version), [1, 2])
      assert.deepEqual(versions[0].config, LIVE, "published versions never change")
      assert.deepEqual(versions[1], { version: 2, config: { ...LIVE, accent: "violet", colours: LOUD }, note: "New colours", publishedBy: "u_sc" })
      assert.deepEqual(draft, { config: { ...EDITED, accent: "violet", colours: LOUD }, revision: 4, baseVersion: 2 })
      assert.equal(r.first.state.behindLive, false)
      assert.deepEqual(r.first.state.audits, [{ action: "storefront.colours_changed", target: "live storefront v2", meta: { version: 2, published: true, from: { accent: "ember", colours: null }, to: { accent: "violet", colours: LOUD } } }])
    })

    it("shows at once on the shop, its collections and its products, with the palette worked out", () => {
      const palette = resolveShopPalette(LOUD)
      assert.deepEqual(r.first.public.storefront?.config, { ...LIVE, accent: "violet", colours: LOUD, palette })
      assert.deepEqual((r.first.public.collection.storefront as { config: Json }).config, r.first.public.storefront?.config)
      assert.deepEqual(r.first.public.palette, palette)
      assert.deepEqual(r.first.colours.current, r.first.saved.current)
    })

    it("saving the same colours again writes nothing", () => {
      assert.deepEqual(r.again.saved, r.first.saved)
      assert.deepEqual(r.again.state, r.first.state)
    })

    it("going back to the live colours only tidies the draft", () => {
      assert.deepEqual(r.draftOnly.saved, r.first.saved)
      assert.equal(r.draftOnly.state.versions.length, 2)
      assert.deepEqual(r.draftOnly.state.draft, { config: { ...EDITED, accent: "violet", colours: LOUD }, revision: 6, baseVersion: 2 })
      assert.deepEqual(r.draftOnly.state.audits.at(-1), { action: "storefront.colours_changed", target: "live storefront draft", meta: { version: 2, published: false, from: { accent: "violet", colours: FOREST }, to: { accent: "violet", colours: LOUD } } })
    })

    it("a classic look takes the colours away again, key and all", () => {
      assert.deepEqual(r.back.saved, { live: true, version: 3, current: { accent: "acid", colours: null, palette: shopPaletteOf({ accent: "acid", colours: null }) } })
      assert.deepEqual(r.back.state.versions[2].config, { ...LIVE, accent: "acid" })
      assert.deepEqual(r.back.state.draft?.config, { ...EDITED, accent: "acid" })
      assert.deepEqual(r.back.public.storefront?.config, { ...LIVE, accent: "acid" })
      assert.equal(r.back.public.palette, null)
    })

    it("the seller's own publish still works on top of it", () => {
      assert.deepEqual(r.published.state.versions.at(-1), { version: 4, config: { ...EDITED, accent: "acid" }, note: null, publishedBy: "u_sc" })
    })

    it("two taps at once are two versions, one after the other", () => {
      assert.deepEqual(r.race.saved.toSorted(), [5, 6])
      assert.deepEqual(r.race.versions, [1, 2, 3, 4, 5, 6])
    })

    it("a draft that was behind the live shop still says so", () => {
      assert.equal(r.behind.saved.version, 3)
      assert.equal(r.behind.state.draft?.baseVersion, 1)
      assert.equal(r.behind.state.behindLive, true)
      assert.deepEqual(r.behind.state.draft?.config, { ...EDITED, accent: "violet", colours: LOUD })
    })

    it("a shop that isn't published yet keeps them in its draft", () => {
      assert.equal(r.unpublished.before.live, false)
      assert.deepEqual(r.unpublished.before.current, { accent: "violet", colours: null, palette: shopPaletteOf({ accent: "violet", colours: null }) })
      assert.equal(r.unpublished.saved.live, false)
      assert.equal(r.unpublished.saved.version, null)
      assert.deepEqual(r.unpublished.state.versions, [])
      assert.deepEqual(r.unpublished.state.draft?.config.colours, LOUD)
      assert.equal(r.unpublished.state.draft?.baseVersion, 0)
      assert.equal(r.unpublished.public.storefront, null)
      assert.equal(r.unpublished.public.palette, null)
      assert.deepEqual(r.unpublished.after, { ...r.unpublished.before, current: r.unpublished.saved.current })
    })

    it("a live shop that can't publish is refused like Publish, and nothing is saved", () => {
      assert.deepEqual(Object.keys(r.refused), ["review", "restricted", "suspended"])
      for (const [status, { colours, publish, state }] of Object.entries(r.refused)) {
        assert.ok(colours, status)
        assert.deepEqual(colours, publish, status)
        assert.equal(state.versions.length, 1, status)
        assert.deepEqual(state.draft, { config: EDITED, revision: 3, baseVersion: 1 }, status)
        assert.deepEqual(state.audits, [], status)
      }
      assert.deepEqual(r.refused.restricted.colours, { status: 403, code: "restricted", message: "Yard has restricted restricted, so publishing and replies are paused." })
      assert.equal(r.refused.review.colours?.message, "Yard is still reviewing your brand. You can publish once it's approved.")
    })

    it("a brand under review can still pick colours for the shop it will open", () => {
      assert.equal(r.reviewDraft.saved.live, false)
      assert.deepEqual(r.reviewDraft.state.draft?.config.colours, FOREST)
    })

    it("an editor save that leaves colours out keeps them; null takes them away, key and all", () => {
      assert.deepEqual(r.editor.without, { config: { ...EDITED, accent: "violet", colours: LOUD }, revision: 5, baseVersion: 2 })
      assert.deepEqual(r.editor.gone, { config: { ...EDITED, accent: "violet" }, revision: 6, baseVersion: 2 })
    })

    it("a shop Yard took down isn't live, though its colours still change", () => {
      assert.equal(r.takenDown.before.live, false)
      assert.equal(r.takenDown.saved.live, false)
      assert.equal(r.takenDown.saved.version, 2)
      assert.equal(r.takenDown.after.live, false)
      assert.deepEqual(r.takenDown.after.current, r.takenDown.saved.current)
    })

    it("colours picked while an application is open go into its answers, so sending it again keeps them", () => {
      const answers = { template: "street", typePreset: "expanded", coverPath: "/media/fashion/cover.jpg" }
      assert.deepEqual(r.application.tapped, { brand: { handle: "kept" }, storefront: { ...answers, accent: "acid", colours: FOREST } })
      assert.deepEqual(r.application.edited.storefront, { ...answers, accent: "rose" })
      assert.deepEqual(r.application.same, r.application.edited)
      assert.deepEqual(r.application.revisions, [2, 3, 3], "the wizard is told when its copy is old, and only then")
      assert.deepEqual(r.application.approved, r.application.edited, "an answered application is left alone")
    })

    it("never opens a founding brand's shop", () => {
      assert.equal(r.founding.saved.version, 2)
      assert.equal(r.founding.launched, false)
    })
  })
} else {
  async function run(): Promise<Result> {
    const { asc, eq } = await import("drizzle-orm")
    const { db } = await import("../db")
    const { auditLog, brands, users } = await import("../db/schema")
    const { brandOnboardings, catalogCollections, storefrontDrafts, storefrontVersions } = await import("../db/schema/catalog")
    const { HttpError } = await import("../http/errors")
    const { getShopColours, getStudioStorefront, publishStorefront, saveStorefrontDraft, setShopColours } = await import("./storefront")
    const { publicCollection, publicShopPalette, publicStorefront } = await import("./public")
    type Actor = Parameters<typeof setShopColours>[0]
    const d = await db()
    await d.insert(users).values({ id: "u_sc", kind: "brand_staff", name: "Ada Seller", email: "ada-sc@example.test" })

    async function shop(key: string, over: Partial<typeof brands.$inferInsert> & { versions?: number; draft?: boolean } = {}): Promise<Actor> {
      const { versions = 1, draft = true, ...values } = over
      const id = `b_sc_${key}`
      const [b] = await d.insert(brands).values({ id, handle: `sc-${key}`, name: key, city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true, ...values }).returning()
      for (let v = 1; v <= versions; v++) await d.insert(storefrontVersions).values({ id: `sfv_${key}_${v}`, brandId: id, version: v, config: LIVE, publishedBy: "u_sc" })
      if (draft) await d.insert(storefrontDrafts).values({ brandId: id, config: EDITED, revision: 3, baseVersion: 1, updatedBy: "u_sc" })
      await d.insert(catalogCollections).values({ id: `col_${key}`, brandId: id, handle: "core", name: "Core" })
      return { kind: "brand", sessionId: "s", userId: "u_sc", name: "Ada Seller", brandId: id, brand: b, role: "owner", permissions: ["content.publish"], demo: false }
    }
    async function state(a: Actor): Promise<State> {
      const versions = await d.select({ version: storefrontVersions.version, config: storefrontVersions.config, note: storefrontVersions.note, publishedBy: storefrontVersions.publishedBy }).from(storefrontVersions).where(eq(storefrontVersions.brandId, a.brandId)).orderBy(asc(storefrontVersions.version))
      const [draft] = await d.select({ config: storefrontDrafts.config, revision: storefrontDrafts.revision, baseVersion: storefrontDrafts.baseVersion }).from(storefrontDrafts).where(eq(storefrontDrafts.brandId, a.brandId))
      const audits = await d.select({ action: auditLog.action, target: auditLog.target, meta: auditLog.meta }).from(auditLog).where(eq(auditLog.brandId, a.brandId)).orderBy(asc(auditLog.at))
      return { versions, draft: draft ?? null, behindLive: draft ? (await getStudioStorefront(a)).draft.behindLive : false, audits: audits as State["audits"] }
    }
    const shown = async (a: Actor): Promise<Public> => ({ storefront: (await publicStorefront(a.brandId)).storefront as Public["storefront"], collection: (await publicCollection(a.brandId, "core")) as unknown as Json, palette: await publicShopPalette(a.brandId) })
    const refusal = async (p: Promise<unknown>): Promise<Refusal | null> => p.then(() => null, (e: unknown) => {
      if (e instanceof HttpError) return { status: e.status, code: e.code, message: e.message }
      throw e
    })
    const loud = { accent: "violet", colours: LOUD } as const

    const live = await shop("live")
    const classic = { public: await shown(live), colours: await getShopColours(live) }
    const first = { saved: await setShopColours(live, loud, "ip"), state: await state(live), public: await shown(live), colours: await getShopColours(live) }
    const again = { saved: await setShopColours(live, loud, "ip"), state: await state(live) }
    await saveStorefrontDraft(live, { config: { ...EDITED, accent: "violet", colours: FOREST }, baseRevision: 4 })
    const draftOnly = { saved: await setShopColours(live, loud, "ip"), state: await state(live) }
    const back = { saved: await setShopColours(live, { accent: "acid", colours: null }, "ip"), state: await state(live), public: await shown(live) }
    await publishStorefront(live, { draftRevision: back.state.draft!.revision, expectedVersion: 3 }, "ip")
    const published = { state: await state(live) }
    const raced = await Promise.all([setShopColours(live, loud, "ip"), setShopColours(live, { accent: "acid", colours: FOREST }, "ip")])
    const race = { saved: raced.map((x) => x.version), versions: (await state(live)).versions.map((v) => v.version) }

    const late = await shop("behind", { versions: 2 })
    const behind = { saved: await setShopColours(late, loud, "ip"), state: await state(late) }

    const fresh = await shop("fresh", { versions: 0, draft: false })
    const unpublished = { before: await getShopColours(fresh), saved: await setShopColours(fresh, loud, "ip"), state: await state(fresh), public: await shown(fresh), after: await getShopColours(fresh) }

    const refused: Result["refused"] = {}
    /** An application Yard hasn't answered yet (one open application per person). */
    const waiting = async (brandId: string, data: Json = {}) => {
      await d.insert(users).values({ id: `u_${brandId}`, kind: "brand_staff", name: "Applicant", email: `${brandId}@example.test` })
      await d.insert(brandOnboardings).values({ id: `onb_${brandId}`, userId: `u_${brandId}`, status: "submitted", brandId, data, submittedAt: new Date() })
    }
    for (const [key, reviewStatus] of [["review", "pending_review"], ["restricted", "restricted"], ["suspended", "suspended"]] as const) {
      const a = await shop(key, { reviewStatus })
      if (key === "review") await waiting(a.brandId)
      refused[key] = { colours: await refusal(setShopColours(a, loud, "ip")), publish: await refusal(publishStorefront(a, { draftRevision: 3, expectedVersion: 1 }, "ip")), state: await state(a) }
    }
    const applicant = await shop("applicant", { reviewStatus: "pending_review", versions: 0, draft: false })
    await waiting(applicant.brandId)
    const reviewDraft = { saved: await setShopColours(applicant, { accent: "acid", colours: FOREST }, "ip"), state: await state(applicant) }

    const tab = await shop("editor")
    await setShopColours(tab, loud, "ip")
    await saveStorefrontDraft(tab, { config: { ...EDITED, accent: "violet" }, baseRevision: 4 })
    const without = (await state(tab)).draft
    await saveStorefrontDraft(tab, { config: { ...EDITED, accent: "violet", colours: null }, baseRevision: 5 })
    const editor = { without, gone: (await state(tab)).draft }

    const down = await shop("down", { unpublishedAt: new Date() })
    const takenDown = { before: await getShopColours(down), saved: await setShopColours(down, loud, "ip"), after: await getShopColours(down) }

    const applying = await shop("applying", { reviewStatus: "pending_review", versions: 0 })
    await waiting(applying.brandId, { brand: { handle: "kept" }, storefront: { template: "street", accent: "violet", colours: LOUD, typePreset: "expanded", coverPath: "/media/fashion/cover.jpg" } })
    const revisions: number[] = []
    const answers = async () => {
      const [o] = await d.select({ data: brandOnboardings.data, revision: brandOnboardings.revision }).from(brandOnboardings).where(eq(brandOnboardings.brandId, applying.brandId))
      revisions.push(o.revision)
      return o.data
    }
    await setShopColours(applying, { accent: "acid", colours: FOREST }, "ip")
    const tapped = await answers()
    await saveStorefrontDraft(applying, { config: { ...EDITED, accent: "rose", colours: null }, baseRevision: 4 })
    const edited = await answers()
    await saveStorefrontDraft(applying, { config: { ...EDITED, accent: "rose", colours: null, intro: "Other words" }, baseRevision: 5 })
    const same = await answers()
    await d.update(brandOnboardings).set({ status: "approved" }).where(eq(brandOnboardings.brandId, applying.brandId))
    await setShopColours(applying, loud, "ip")
    const application = { tapped, edited, same, revisions: revisions.slice(), approved: await answers() }

    const f = await shop("founding", { founding: true, claimStatus: "claimed" })
    const opened = await setShopColours(f, loud, "ip")
    const [row] = await d.select({ launchedAt: brands.launchedAt }).from(brands).where(eq(brands.id, f.brandId))
    return { classic, first, again, draftOnly, back, published, race, behind, unpublished, refused, reviewDraft, editor, takenDown, application, founding: { saved: opened, launched: !!row.launchedAt } }
  }
  // The public reads start with connection() (requestScope), which needs a request scope: a static
  // work store stands in for one, with AsyncLocalStorage on globalThis first (as in fresh-sort.test.ts).
  ;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage
  import("next/dist/server/app-render/work-async-storage.external")
    .then(({ workAsyncStorage }) => workAsyncStorage.run({ route: "/api/studio/storefront/colours", forceStatic: true } as never, run))
    .then(
      (r) => {
        process.stdout.write(`${JSON.stringify(r)}\n`, () => process.exit(0))
      },
      (e) => {
        process.stderr.write(String(e?.stack ?? e))
        process.exit(1)
      },
    )
}
