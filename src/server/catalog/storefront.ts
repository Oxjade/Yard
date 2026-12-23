import "server-only"
import { and, desc, eq, inArray, isNull } from "drizzle-orm"
import { writeAudit, type AuditActor } from "../audit"
import { assertBrandMayPublish, brandListed, type BrandActor } from "../auth/dal"
import { db, withTx, type Executor } from "../db"
import { brands } from "../db/schema"
import { brandOnboardings, catalogCollections, catalogProducts, storefrontDrafts, storefrontVersions } from "../db/schema/catalog"
import { badRequest, conflict, notFound, restricted, rule } from "../http/errors"
import { newId } from "../ids"
import type { ShopColourPair } from "@/lib/data/types"
import { sameShopColours, shopColoursOf, shopLooks, shopPaletteOf } from "@/lib/storefront/colours"
import type { StorefrontColoursBody, StorefrontConfigInput } from "./contracts"
import { catalogChanged } from "./hooks"
import { assertBrandImages, brandUnderReview } from "./studio"

/**
 * Storefront drafts and versions. One draft per brand with a revision counter (a save names the
 * revision it edited: a stale one is 409, so two editors never overwrite each other silently).
 * Publishing snapshots the draft as an immutable version; it names the live version it expects,
 * so publishing over someone else's newer publish is 409 too.
 */

export const DEFAULT_STOREFRONT: StorefrontConfigInput = {
  template: "editorial",
  accent: "violet",
  typePreset: "condensed",
  intro: "",
  announcement: null,
  sections: [
    { id: "hero", type: "hero", enabled: true },
    { id: "featured", type: "featured-products", enabled: true, productIds: [] },
    { id: "collections", type: "collections", enabled: true, collectionIds: [] },
    { id: "all", type: "all-products", enabled: true },
  ],
}

const auditActor = (a: BrandActor) => ({ kind: "brand" as const, id: a.userId, name: a.name, role: a.role })

async function latestVersion(d: Executor, brandId: string) {
  const [v] = await d.select().from(storefrontVersions).where(eq(storefrontVersions.brandId, brandId)).orderBy(desc(storefrontVersions.version)).limit(1)
  return v ?? null
}

/** Every product, collection and cover id the config names must be this brand's. */
async function assertConfigRefs(d: Executor, brandId: string, config: StorefrontConfigInput, prefix = "config") {
  const fields: Record<string, string> = {}
  const productIds = new Set<string>()
  const collectionIds = new Set<string>()
  const ids = new Set<string>()
  config.sections.forEach((s, i) => {
    if (ids.has(s.id)) fields[`${prefix}.sections.${i}.id`] = "Each section needs its own id."
    ids.add(s.id)
    for (const p of s.productIds ?? []) productIds.add(p)
    for (const c of s.collectionIds ?? []) collectionIds.add(c)
  })
  if (productIds.size) {
    const rows = await d
      .select({ id: catalogProducts.id })
      .from(catalogProducts)
      .where(and(inArray(catalogProducts.id, [...productIds]), eq(catalogProducts.brandId, brandId)))
    const ok = new Set(rows.map((r) => r.id))
    config.sections.forEach((s, i) =>
      (s.productIds ?? []).forEach((p, k) => {
        if (!ok.has(p)) fields[`${prefix}.sections.${i}.productIds.${k}`] = "That piece isn't in your catalogue."
      }),
    )
  }
  if (collectionIds.size) {
    const rows = await d
      .select({ id: catalogCollections.id })
      .from(catalogCollections)
      .where(and(inArray(catalogCollections.id, [...collectionIds]), eq(catalogCollections.brandId, brandId)))
    const ok = new Set(rows.map((r) => r.id))
    config.sections.forEach((s, i) =>
      (s.collectionIds ?? []).forEach((c, k) => {
        if (!ok.has(c)) fields[`${prefix}.sections.${i}.collectionIds.${k}`] = "That collection isn't one of yours."
      }),
    )
  }
  if (Object.keys(fields).length) throw badRequest(fields)
  if (config.coverMediaId) await assertBrandImages(d, brandId, [config.coverMediaId], `${prefix}.coverMediaId`)
}

async function ensureDraft(d: Executor, actor: Pick<BrandActor, "brandId" | "userId">) {
  const [draft] = await d.select().from(storefrontDrafts).where(eq(storefrontDrafts.brandId, actor.brandId)).limit(1)
  if (draft) return draft
  const live = await latestVersion(d, actor.brandId)
  const [created] = await d
    .insert(storefrontDrafts)
    .values({ brandId: actor.brandId, config: (live?.config ?? DEFAULT_STOREFRONT) as Record<string, unknown>, revision: 1, baseVersion: live?.version ?? 0, updatedBy: actor.userId })
    .onConflictDoNothing()
    .returning()
  if (created) return created
  const [again] = await d.select().from(storefrontDrafts).where(eq(storefrontDrafts.brandId, actor.brandId)).limit(1)
  return again
}

function draftDto(d: typeof storefrontDrafts.$inferSelect, liveVersion: number) {
  return { config: d.config, revision: d.revision, baseVersion: d.baseVersion, updatedAt: d.updatedAt.toISOString(), updatedBy: d.updatedBy, behindLive: d.baseVersion < liveVersion }
}

export async function getStudioStorefront(actor: BrandActor) {
  return withTx(async (tx) => {
    const draft = await ensureDraft(tx, actor)
    const versions = await tx
      .select({ version: storefrontVersions.version, publishedAt: storefrontVersions.publishedAt, publishedBy: storefrontVersions.publishedBy, note: storefrontVersions.note })
      .from(storefrontVersions)
      .where(eq(storefrontVersions.brandId, actor.brandId))
      .orderBy(desc(storefrontVersions.version))
      .limit(30)
    const live = await latestVersion(tx, actor.brandId)
    return {
      draft: draftDto(draft, live?.version ?? 0),
      live: live ? { version: live.version, config: live.config, publishedAt: live.publishedAt.toISOString() } : null,
      versions: versions.map((v) => ({ ...v, publishedAt: v.publishedAt.toISOString() })),
      underReview: await brandUnderReview(tx, actor.brandId),
    }
  })
}

export async function saveStorefrontDraft(actor: BrandActor, body: { config: StorefrontConfigInput; baseRevision: number }) {
  return withTx(async (tx) => {
    await assertConfigRefs(tx, actor.brandId, body.config)
    const draft = await ensureDraft(tx, actor)
    if (draft.revision !== body.baseRevision) throw conflict("Someone else saved this storefront since you opened it. Reload to see their changes.")
    const config = keepShopColours(body.config, draft.config)
    const [row] = await tx
      .update(storefrontDrafts)
      .set({ config: config as Record<string, unknown>, revision: draft.revision + 1, updatedAt: new Date(), updatedBy: actor.userId })
      .where(and(eq(storefrontDrafts.brandId, actor.brandId), eq(storefrontDrafts.revision, draft.revision)))
      .returning()
    if (!row) throw conflict("Someone else saved this storefront since you opened it. Reload to see their changes.")
    const colours = shopColoursOf(config)
    if (!hasShopColours(draft.config, colours)) await recolourApplication(tx, actor.brandId, colours)
    const live = await latestVersion(tx, actor.brandId)
    return { draft: draftDto(row, live?.version ?? 0) }
  })
}

export async function publishStorefront(actor: BrandActor, body: { draftRevision: number; expectedVersion: number; note?: string }, ipHash: string | null) {
  assertBrandMayPublish(actor)
  return withTx((tx) => publishDraft(tx, { brandId: actor.brandId, userId: actor.userId, audit: auditActor(actor), action: "storefront.published" }, body, ipHash))
}

/** Who publishes: the brand member in Studio, a Yard admin from the tray, or the owner's claim. */
export type StorefrontPublisher = {
  brandId: string
  /** Recorded as the version's publisher (storefront_versions.published_by). */
  userId: string
  audit: AuditActor
  /** The audit action: "storefront.published" from Studio; the admin and claim paths name their own. */
  action: string
  /** Extra audit meta (merged after version and draftRevision). */
  meta?: Record<string, unknown>
}

/** What decides whether a brand may publish, and whether shoppers can see its shop (brandListed). */
const brandState = { id: brands.id, name: brands.name, reviewStatus: brands.reviewStatus, founding: brands.founding, launchedAt: brands.launchedAt, unpublishedAt: brands.unpublishedAt }

/** The brand's row, locked, so two publishes can't race. */
async function lockBrand(tx: Executor, brandId: string) {
  const [b] = await tx.select(brandState).from(brands).where(eq(brands.id, brandId)).for("update").limit(1)
  if (!b) throw notFound("That brand doesn't exist.")
  return b
}

/** Why a brand can't put a storefront live right now, whoever asks. */
async function assertStorefrontMayPublish(tx: Executor, b: { id: string; name: string; reviewStatus: string }) {
  if (b.reviewStatus === "restricted") throw restricted(`Yard has restricted ${b.name}, so publishing and replies are paused.`)
  if (b.reviewStatus === "suspended") throw rule(`Yard has suspended ${b.name}, so its storefront can't be published.`)
  if (await brandUnderReview(tx, b.id)) throw rule("Yard is still reviewing your brand. You can publish once it's approved.")
}

/**
 * The one storefront publish (Studio's Publish, Admin's "Publish storefront for {brand}" and the
 * claim's "go live"): snapshots the brand's draft as the next version, after the same checks
 * every time — the brand isn't restricted, suspended or under review, the draft and the live
 * version are the ones the caller saw, and every product, collection and cover it names is the
 * brand's own. A founding brand goes public (launched_at) with its first version. Runs in the
 * caller's transaction; the brand row is locked so two publishes can't race.
 */
export async function publishDraft(tx: Executor, p: StorefrontPublisher, body: { draftRevision: number; expectedVersion: number; note?: string }, ipHash: string | null) {
  const b = await lockBrand(tx, p.brandId)
  await assertStorefrontMayPublish(tx, b)
  const draft = await ensureDraft(tx, p)
  if (draft.revision !== body.draftRevision) throw conflict("The draft changed since you reviewed it. Check the latest draft, then publish.")
  const live = await latestVersion(tx, p.brandId)
  const liveVersion = live?.version ?? 0
  if (liveVersion !== body.expectedVersion) throw conflict("Someone published a newer storefront since you opened it. Review the live version, then publish again.")
  // Re-check references at publish time: a product may have moved or a collection been deleted.
  await assertConfigRefs(tx, p.brandId, draft.config as unknown as StorefrontConfigInput)
  const version = liveVersion + 1
  await tx.insert(storefrontVersions).values({ id: newId("sfv"), brandId: p.brandId, version, config: draft.config, note: body.note ?? null, publishedBy: p.userId })
  await tx.update(storefrontDrafts).set({ baseVersion: version }).where(eq(storefrontDrafts.brandId, p.brandId))
  // Founding brands go public with their first storefront (products, storefront and logo are hidden until then).
  const launched = await tx
    .update(brands)
    .set({ launchedAt: new Date() })
    .where(and(eq(brands.id, p.brandId), eq(brands.founding, true), isNull(brands.launchedAt)))
    .returning({ id: brands.id })
  await writeAudit({ actor: p.audit, action: p.action, target: `${b.name} storefront v${version}`, subjectType: "storefront", subjectId: p.brandId, brandId: p.brandId, ipHash, meta: { version, draftRevision: draft.revision, ...p.meta } })
  // The brand: the published cover (config.coverMediaId) becomes public, a replaced one private.
  // A launch makes the brand and every product it published while hidden public: re-index them all.
  catalogChanged(launched.length ? { reindexBrands: [p.brandId] } : { brands: [p.brandId] })
  return { version, publishedAt: new Date().toISOString(), launched: launched.length > 0 }
}

/** The draft a publish would snapshot, and the live version it would replace (the admin and claim paths read it first). */
export async function draftForPublish(tx: Executor, brandId: string, userId: string) {
  const draft = await ensureDraft(tx, { brandId, userId })
  const live = await latestVersion(tx, brandId)
  return { draft, liveVersion: live?.version ?? 0 }
}

/** Copies a published version back into the draft (not live until published). */
export async function restoreStorefrontVersion(actor: BrandActor, version: number, baseRevision: number, ipHash: string | null) {
  return withTx(async (tx) => {
    const [v] = await tx
      .select()
      .from(storefrontVersions)
      .where(and(eq(storefrontVersions.brandId, actor.brandId), eq(storefrontVersions.version, version)))
      .limit(1)
    if (!v) throw notFound("That storefront version doesn't exist.")
    const draft = await ensureDraft(tx, actor)
    if (draft.revision !== baseRevision) throw conflict("Someone else saved this storefront since you opened it. Reload to see their changes.")
    const [row] = await tx
      .update(storefrontDrafts)
      .set({ config: v.config, revision: draft.revision + 1, updatedAt: new Date(), updatedBy: actor.userId })
      .where(and(eq(storefrontDrafts.brandId, actor.brandId), eq(storefrontDrafts.revision, draft.revision)))
      .returning()
    if (!row) throw conflict("Someone else saved this storefront since you opened it. Reload to see their changes.")
    await writeAudit({ actor: auditActor(actor), action: "storefront.version_restored_to_draft", target: `${actor.brand.name} storefront v${version}`, subjectType: "storefront", subjectId: actor.brandId, brandId: actor.brandId, ipHash, meta: { version } })
    const live = await latestVersion(tx, actor.brandId)
    return { draft: draftDto(row, live?.version ?? 0) }
  })
}

/** The full config of one version (Studio history preview). */
export async function getStorefrontVersion(actor: BrandActor, version: number) {
  const d = await db()
  const [v] = await d
    .select()
    .from(storefrontVersions)
    .where(and(eq(storefrontVersions.brandId, actor.brandId), eq(storefrontVersions.version, version)))
    .limit(1)
  if (!v) throw notFound("That storefront version doesn't exist.")
  return { version: v.version, config: v.config, note: v.note, publishedAt: v.publishedAt.toISOString(), publishedBy: v.publishedBy }
}

/**
 * The brand's image logo, set by the brand itself (Studio's storefront editor and "Set up your
 * shop"). The same rules as the founding-brand logo Yard sets (founding.ts updateFoundingBrand):
 * one of the brand's own image uploads, stored on brands.logo_media_id, shown wherever the brand's
 * mark is (BrandMark) and public once the brand is listed (media/visibility.ts). Null goes back
 * to the text mark. It applies at once: a logo isn't part of the storefront draft.
 */
export async function setBrandLogo(actor: BrandActor, body: { logoMediaId: string | null }, ipHash: string | null) {
  return withTx(async (tx) => {
    if (body.logoMediaId) await assertBrandImages(tx, actor.brandId, [body.logoMediaId], "logoMediaId")
    const [b] = await tx.update(brands).set({ logoMediaId: body.logoMediaId }).where(eq(brands.id, actor.brandId)).returning({ id: brands.id, name: brands.name })
    if (!b) throw notFound()
    await writeAudit({ actor: auditActor(actor), action: body.logoMediaId ? "brand.logo_set" : "brand.logo_removed", target: b.name, subjectType: "brand", subjectId: actor.brandId, brandId: actor.brandId, ipHash, meta: {} })
    catalogChanged({ brands: [actor.brandId] })
    return { logoSrc: body.logoMediaId ? `/api/media/${encodeURIComponent(body.logoMediaId)}?as=brand` : null }
  })
}

/* ---------- Shop colours (docs/APP.md › Shop colours) ---------- */

type ShopColourChoice = ReturnType<typeof shopColoursOf>

/** What a config's colours are, with the complete palette (a classic look describes the black shop). */
function coloursDto(config: Parameters<typeof shopColoursOf>[0]) {
  const now = shopColoursOf(config)
  return { ...now, palette: shopPaletteOf(now) }
}

function hasShopColours(config: Record<string, unknown>, choice: ShopColourChoice) {
  const now = shopColoursOf(config)
  return now.accent === choice.accent && sameShopColours(now.colours, choice.colours)
}

/** The classic shop has no `colours` key at all, so its config is the same document as before shops had colours. */
function withShopColours<T extends { colours?: unknown }>({ colours: _old, ...config }: T, colours: ShopColourPair | null) {
  void _old
  return { ...config, ...(colours ? { colours } : {}) }
}

/**
 * A config as it is stored, from one a client sent for a whole document. Null takes the shop's
 * colours away; left out, they stay as they are in `had`: a Studio tab opened before shops had
 * colours doesn't know about them, and must not remove what it can't show.
 */
export function keepShopColours<T extends { colours?: ShopColourPair | null }>(config: T, had: Parameters<typeof shopColoursOf>[0]) {
  return withShopColours(config, config.colours === undefined ? shopColoursOf(had).colours : config.colours)
}

/**
 * Colours changed while a brand's application is open go into the application too: sending it
 * again after a rejection makes the storefront draft anew from those answers (submitOnboarding).
 */
async function recolourApplication(tx: Executor, brandId: string, choice: ShopColourChoice) {
  const [open] = await tx
    .select({ id: brandOnboardings.id, data: brandOnboardings.data, revision: brandOnboardings.revision })
    .from(brandOnboardings)
    .where(and(eq(brandOnboardings.brandId, brandId), inArray(brandOnboardings.status, ["submitted", "rejected", "draft"])))
    .orderBy(desc(brandOnboardings.createdAt))
    .for("update")
    .limit(1)
  const answers = open?.data.storefront as Record<string, unknown> | undefined
  if (!answers || hasShopColours(answers, choice)) return
  await tx
    .update(brandOnboardings)
    .set({ data: { ...open.data, storefront: { ...withShopColours(answers, choice.colours), accent: choice.accent } }, revision: open.revision + 1, updatedAt: new Date() })
    .where(eq(brandOnboardings.id, open.id))
}

const looksDto = shopLooks.map((look) => ({ ...look, palette: shopPaletteOf(look) }))

/** GET /api/studio/storefront/colours: the published shop's colours (the draft's before the first publish), whether shoppers can see that shop now, and the looks to pick from. */
export async function getShopColours(actor: BrandActor) {
  const d = await db()
  const [b] = await d.select(brandState).from(brands).where(eq(brands.id, actor.brandId)).limit(1)
  const live = await latestVersion(d, actor.brandId)
  const [draft] = live ? [] : await d.select({ config: storefrontDrafts.config }).from(storefrontDrafts).where(eq(storefrontDrafts.brandId, actor.brandId)).limit(1)
  return { current: coloursDto(live?.config ?? draft?.config ?? DEFAULT_STOREFRONT), live: !!live && !!b && brandListed(b), looks: looksDto }
}

/**
 * PUT /api/studio/storefront/colours: one tap from the apps, so no revision to send. Changes the
 * accent and colours and nothing else, in the draft and, when the shop has been published, in a
 * new version made from the LIVE config: the brand's other unpublished edits stay in the draft.
 * That new version is a publish, refused exactly when Publish is (then nothing is saved); with no
 * version yet only the draft changes, which a brand may do at any time, as in the editor.
 */
export async function setShopColours(actor: BrandActor, body: StorefrontColoursBody, ipHash: string | null) {
  const recoloured = (config: Record<string, unknown>) => ({ ...withShopColours(config, body.colours), accent: body.accent })
  return withTx(async (tx) => {
    const b = await lockBrand(tx, actor.brandId)
    await ensureDraft(tx, actor)
    // Locked too (after the brand, the order publishing takes them in): an editor save on its way
    // either lands first and gets these colours on top, or is told the draft moved on (409).
    const [draft] = await tx.select().from(storefrontDrafts).where(eq(storefrontDrafts.brandId, b.id)).for("update").limit(1)
    const live = await latestVersion(tx, b.id)
    const saves = !hasShopColours(draft.config, body)
    const publishes = !!live && !hasShopColours(live.config, body)
    let version = live?.version ?? null
    if (publishes) {
      await assertStorefrontMayPublish(tx, b)
      version = live.version + 1
      // What it shows was checked when it was published and is live already: only the colours are new.
      await tx.insert(storefrontVersions).values({ id: newId("sfv"), brandId: b.id, version, config: recoloured(live.config), note: "New colours", publishedBy: actor.userId })
      // Public pages read the live version: drop them. Nothing search or media visibility keeps has changed.
      catalogChanged({})
    }
    // A draft that started from the live version still holds everything in the new one; one that was behind stays behind.
    const patch: Partial<typeof storefrontDrafts.$inferInsert> = {
      ...(saves ? { config: recoloured(draft.config), revision: draft.revision + 1, updatedAt: new Date(), updatedBy: actor.userId } : {}),
      ...(publishes && draft.baseVersion >= live.version ? { baseVersion: live.version + 1 } : {}),
    }
    if (Object.keys(patch).length) await tx.update(storefrontDrafts).set(patch).where(eq(storefrontDrafts.brandId, b.id))
    await recolourApplication(tx, b.id, body)
    if (saves || publishes) {
      await writeAudit({
        actor: auditActor(actor),
        action: "storefront.colours_changed",
        target: publishes ? `${b.name} storefront v${version}` : `${b.name} storefront draft`,
        subjectType: "storefront",
        subjectId: b.id,
        brandId: b.id,
        ipHash,
        meta: { version, published: publishes, from: shopColoursOf((publishes ? live : draft).config), to: body },
      })
    }
    return { live: !!live && brandListed(b), version, current: coloursDto(body) }
  })
}
