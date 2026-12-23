import { z } from "zod"
import { humanCheckFields } from "@/lib/api/contracts/human-check"
import { currencies, currencyCodes } from "@/config/markets"
import { toMinor } from "@/lib/money"
import { PRICE_FILTER_DEFAULT_CURRENCY, PRICE_FILTER_MAX_MAJOR } from "@/lib/price-filter"
import { safeId, safeLine, safeText } from "@/lib/api/contracts/common"
import { PROPOSAL_STATUSES } from "@/lib/api/contracts/proposals"
import type { Aesthetic, CategorySlug } from "@/lib/data/types"
import { parseShopColour } from "@/lib/storefront/colours"

/**
 * CATALOG request contracts (zod 4). Bodies are strict: unknown fields are a 400, so a client can
 * never name a brandId, a stock count or a version it doesn't own. Money is integer minor units.
 */

const slug = z
  .string()
  .min(2, { error: "Use at least 2 characters." })
  .max(80, { error: "Keep it to 80 characters." })
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: "Use lowercase letters, numbers and single hyphens." })
const minor = z.number().int({ error: "Use a whole number of minor units." }).positive({ error: "Use an amount above zero." }).max(1_000_000_000_000)
const qty = z.number().int({ error: "Use a whole number." })

export const PRODUCT_BADGES = ["new", "limited", "restock", "exclusive", "last-pieces"] as const

const optionValue = z.strictObject({ value: safeLine({ max: 40 }).min(1), hex: z.string().regex(/^#[0-9a-fA-F]{6}$/, { error: "Use a hex colour like #111111." }).optional() })
const option = z.strictObject({ name: safeLine({ max: 30 }).min(1), values: z.array(optionValue).min(1).max(40) })

const variantInput = z.strictObject({
  /** An existing variant of this product to keep (omit for a new one). */
  id: safeId().optional(),
  sku: safeLine({ max: 64 }).min(1),
  options: z.record(safeLine({ max: 30 }), safeLine({ max: 40 })).default({}),
  priceMinor: minor.nullable().optional(),
  /** New variants only: the opening stock (written as a stock movement). Existing stock changes go through the stock endpoint. */
  initialStock: qty.min(0).max(1_000_000).optional(),
  /** New variants only, without initialStock: "available, stock not tracked" (always in stock, no count). */
  untracked: z.literal(true).optional(),
})

const imageInput = z.strictObject({
  /** An existing image of this product to keep (sample photos have no media id). */
  id: safeId().optional(),
  /** A brand upload of the active brand. */
  mediaId: safeId().optional(),
  alt: safeLine({ max: 200 }).default(""),
})

/** Product fields without defaults (the update body is these, all optional). */
const productFields = {
  title: safeLine({ max: 120 }).min(2, { error: "Name your product." }),
  slug: slug.optional(),
  description: safeText({ max: 4000 }),
  details: z.array(safeLine({ max: 200 })).max(20),
  categorySlug: safeId(),
  subcategory: safeLine({ max: 60 }).nullable().optional(),
  tags: z.array(safeLine({ max: 40 })).max(20),
  badges: z.array(z.enum(PRODUCT_BADGES)).max(5),
  priceMinor: minor,
  compareAtMinor: minor.nullable().optional(),
  processingDays: z.tuple([z.number().int().min(0).max(60), z.number().int().min(0).max(60)]).nullable().optional(),
  /** Packed weight of one piece in grams, for live courier rates (docs/SHIPPING.md); null = the brand's default. */
  weightGrams: z.number().int().min(1, { error: "At least 1 g." }).max(70_000, { error: "At most 70 kg." }).nullable().optional(),
  dropId: safeId().nullable().optional(),
  options: z.array(option).max(3),
  variants: z.array(variantInput).min(1, { error: "Add at least one variant." }).max(200),
  images: z.array(imageInput).max(12),
  collectionIds: z.array(safeId()).max(20),
}

export const productCreateBody = z.strictObject({
  ...productFields,
  description: productFields.description.default(""),
  details: productFields.details.default([]),
  tags: productFields.tags.default([]),
  badges: productFields.badges.default([]),
  options: productFields.options.default([]),
  images: productFields.images.default([]),
  collectionIds: productFields.collectionIds.default([]),
})
export type ProductCreateBody = z.output<typeof productCreateBody>

export const productUpdateBody = z.strictObject(productFields).partial().extend({ expectedVersion: z.number().int().positive() })
export type ProductUpdateBody = z.output<typeof productUpdateBody>

export const productPublishBody = z.strictObject({
  action: z.enum(["publish", "schedule", "unpublish", "archive", "restore"]),
  publishAt: z.iso.datetime({ offset: true }).optional(),
  expectedVersion: z.number().int().positive(),
})
export type ProductPublishBody = z.output<typeof productPublishBody>

export const stockAdjustBody = z.strictObject({
  /** adjust: add `qty` (may be negative); set: make on-hand exactly `qty` (a stock count). */
  mode: z.enum(["adjust", "set"]),
  qty: qty.min(-1_000_000).max(1_000_000),
  reason: z.enum(["adjustment", "restock", "return", "correction"]).default("adjustment"),
  note: safeLine({ max: 200 }).optional(),
})
export type StockAdjustBody = z.output<typeof stockAdjustBody>

/**
 * POST /api/studio/catalog/products/stock: Studio › Products bulk stock. `untracked`: every size of
 * the selected products is "available, stock not tracked"; `set`: every size gets the count `qty`.
 */
export const bulkStockBody = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("untracked"), productIds: z.array(safeId()).min(1).max(200) }),
  z.strictObject({ mode: z.literal("set"), productIds: z.array(safeId()).min(1).max(200), qty: qty.min(0).max(1_000_000) }),
])
export type BulkStockBody = z.output<typeof bulkStockBody>

export const studioProductsQuery = z.object({
  status: z.enum(["draft", "scheduled", "published", "archived", "all"]).default("all"),
  q: safeLine({ max: 80 }).optional(),
  collectionId: safeId().optional(),
  lowStock: z.enum(["1", "0"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
})

export const collectionBody = z.strictObject({
  name: safeLine({ max: 80 }).min(2),
  handle: slug.optional(),
  description: safeText({ max: 1000 }).default(""),
  imageMediaId: safeId().nullable().optional(),
  status: z.enum(["draft", "published"]).default("published"),
  position: z.number().int().min(0).max(10_000).optional(),
})
export type CollectionBody = z.output<typeof collectionBody>
export const collectionUpdateBody = collectionBody.partial().extend({
  productIds: z.array(safeId()).max(500).optional(),
  expectedVersion: z.number().int().positive(),
})
export type CollectionUpdateBody = z.output<typeof collectionUpdateBody>
export const collectionDeleteBody = z.strictObject({ expectedVersion: z.number().int().positive() })
export const collectionProductsBody = z.strictObject({ productIds: z.array(safeId()).max(500), expectedVersion: z.number().int().positive() })

/* ---------- Public reads ---------- */

/** One price bound in major units: a plain decimal number, 0 to PRICE_FILTER_MAX_MAJOR. */
const priceBound = z
  .string()
  .trim()
  .regex(/^\d{1,10}(?:\.\d{1,4})?$/, { error: "Use a plain amount like 10000 or 49.99." })
  .transform(Number)
  .pipe(z.number().min(0).max(PRICE_FILTER_MAX_MAJOR, { error: "That amount is too high." }))

/** The largest `seed` for sort=fresh (Postgres int4 max). */
export const FRESH_SEED_MAX = 2_147_483_647

/*
 * The apps' "What do you shop for?" picks, which personalise sort=fresh (catalog/fresh-sql.ts):
 * `interests` are marketplace category slugs (catalog_categories is seeded from the same list),
 * `looks` the seven looks. Records, so a new category or look doesn't compile until it is added here.
 */
const INTEREST_SLUGS: Record<CategorySlug, true> = { fashion: true, streetwear: true, sneakers: true, accessories: true, beauty: true, technology: true, "art-design": true, jewelry: true, "home-lifestyle": true, creative: true }
const LOOK_SLUGS: Record<Aesthetic, true> = { minimalist: true, vintage: true, "avant-garde": true, streetwear: true, contemporary: true, luxury: true, experimental: true }
export const FOR_YOU_INTERESTS = Object.keys(INTEREST_SLUGS) as CategorySlug[]
export const FOR_YOU_LOOKS = Object.keys(LOOK_SLUGS) as Aesthetic[]
export const FOR_YOU_MAX_INTERESTS = 12
export const FOR_YOU_MAX_LOOKS = 7

/**
 * A comma list of picks, e.g. `interests=fashion,art-design` (a repeated key is merged in): trimmed,
 * lower-cased, de-duplicated in the order sent, at most `max`. A slug that isn't one of `known`
 * (unknown, misspelt, empty) is dropped, never a 400, so no older or newer app can break on it.
 */
function pickList<T extends string>(known: readonly T[], max: number) {
  const ok = new Set<string>(known)
  return z
    .array(z.string())
    .transform((values) => [...new Set(values.flatMap((v) => v.split(",")).map((s) => s.trim().toLowerCase()))].filter((s): s is T => ok.has(s)).slice(0, max))
    .optional()
}

export const publicProductsQuery = z.object({
  brand: safeId().optional(),
  category: safeId().optional(),
  subcategory: safeLine({ max: 60 }).optional(),
  collection: safeId().optional(),
  tag: safeLine({ max: 40 }).optional(),
  drop: safeId().optional(),
  ids: z.array(safeId()).max(100).optional(),
  inStock: z.enum(["1", "0"]).optional(),
  sort: z.enum(["new", "fresh", "price_asc", "price_desc", "title"]).default("new"),
  /** sort=fresh only (ignored by the other sorts): the shuffle, 0–2147483647; a new one per refresh. Default: today's (UTC). */
  seed: z
    .string()
    .trim()
    .regex(/^\d{1,10}$/, { error: `Use a whole number from 0 to ${FRESH_SEED_MAX}.` })
    .transform(Number)
    .pipe(z.number().max(FRESH_SEED_MAX, { error: `Use a whole number from 0 to ${FRESH_SEED_MAX}.` }))
    .optional(),
  /** sort=fresh only: the shopper's category picks (comma list, at most 12); unknown slugs are dropped. */
  interests: pickList(FOR_YOU_INTERESTS, FOR_YOU_MAX_INTERESTS),
  /** sort=fresh only: the shopper's looks (comma list of the 7, at most 7); unknown slugs are dropped. Accepted but not used yet: nothing on a product or brand records a look. */
  looks: pickList(FOR_YOU_LOOKS, FOR_YOU_MAX_LOOKS),
  limit: z.coerce.number().int().min(1).max(60).default(24),
  offset: z.coerce.number().int().min(0).max(5000).default(0),
  /** Price range in major units of `cur` (both ends included), e.g. minPrice=10000&maxPrice=25000. */
  minPrice: priceBound.optional(),
  maxPrice: priceBound.optional(),
  /** The currency of minPrice/maxPrice and of the `priceRange` facet (default NGN). */
  cur: z.string().trim().toUpperCase().pipe(z.enum(currencyCodes, { error: `Use one of ${currencyCodes.join(", ")}.` })).optional(),
}).superRefine((q, ctx) => {
  // Bounds are checked against the currency's minor digits (no ¥0.5).
  const cur = q.cur ?? PRICE_FILTER_DEFAULT_CURRENCY
  for (const key of ["minPrice", "maxPrice"] as const) {
    const v = q[key]
    if (v !== undefined && toMinor(v, cur) / 10 ** currencies[cur].minor !== v) ctx.addIssue({ code: "custom", path: [key], message: `Use at most ${currencies[cur].minor} decimal places for ${cur}.` })
  }
  if (q.minPrice !== undefined && q.maxPrice !== undefined && q.maxPrice < q.minPrice) ctx.addIssue({ code: "custom", path: ["maxPrice"], message: "maxPrice must be at least minPrice." })
})
export type PublicProductsQuery = z.output<typeof publicProductsQuery>

export const variantsQuery = z.object({ ids: z.array(safeId()).min(1).max(100) })

/* ---------- Storefront ---------- */

const section = z.strictObject({
  id: safeId(),
  type: z.enum(["hero", "featured-products", "collections", "drops", "story", "lookbook", "all-products", "social-feed"]),
  enabled: z.boolean(),
  title: safeLine({ max: 80 }).optional(),
  productIds: z.array(safeId()).max(48).optional(),
  collectionIds: z.array(safeId()).max(24).optional(),
  feed: z.strictObject({ source: z.enum(["all", "instagram", "tiktok", "uploads"]), layout: z.enum(["grid", "rail"]), count: z.number().int().min(3).max(12) }).optional(),
  postIds: z.array(safeId()).max(12).optional(),
})

const accent = z.enum(["violet", "acid", "ink", "ember", "aqua", "rose"])

/** "#RRGGBB" in any case, kept as "#rrggbb". */
const shopColour = z.string().transform((v, ctx) => {
  const colour = parseShopColour(v)
  if (colour) return colour
  ctx.addIssue({ code: "custom", message: "Use a colour like #6d19d9." })
  return z.NEVER
})

/** The shop's own two colours (src/lib/storefront/colours.ts); every other colour is worked out from them, never stored. */
export const shopColourPair = z.strictObject({ page: shopColour, main: shopColour })

export const storefrontConfig = z.strictObject({
  template: z.enum(["editorial", "minimal", "street", "studio"]),
  accent,
  /** Null or left out: the classic black shop with its accent. */
  colours: shopColourPair.nullable().optional(),
  typePreset: z.enum(["condensed", "grotesk", "expanded"]),
  intro: safeText({ max: 600 }).default(""),
  announcement: z
    .strictObject({ text: safeLine({ max: 140 }).min(1), href: z.string().max(300).regex(/^\/(?![/\\])[\w\-./?=&%#]*$/, { error: "Use a link inside Yard, starting with /." }).optional() })
    .nullable()
    .optional(),
  coverMediaId: safeId().nullable().optional(),
  coverAlt: safeText({ max: 160 }).nullable().optional(),
  /** A library cover (/media/… path), e.g. from onboarding or the sample storefronts. */
  coverPath: z.string().max(300).regex(/^\/media\/[\w-]+(?:\/[\w-]+)*\.[a-z0-9]+$/, { error: "Choose a photo from the library." }).nullable().optional(),
  mark: z.strictObject({ text: z.string().regex(/^[A-Za-z0-9&]{1,3}$/), style: z.enum(["condensed", "expanded", "grotesk"]) }).optional(),
  social: z.strictObject({
    instagram: safeLine({ max: 30 }).optional(),
    tiktok: safeLine({ max: 24 }).optional(),
    x: safeLine({ max: 15 }).optional(),
    website: safeLine({ max: 200 }).optional(),
  }).optional(),
  sections: z.array(section).max(20),
})
export type StorefrontConfigInput = z.output<typeof storefrontConfig>

export const storefrontDraftBody = z.strictObject({ config: storefrontConfig, baseRevision: z.number().int().min(0) })
export const storefrontPublishBody = z.strictObject({ draftRevision: z.number().int().positive(), expectedVersion: z.number().int().min(0), note: safeLine({ max: 200 }).optional() })
/** PUT /api/studio/storefront/logo: the brand's image logo (an own storefront_cover upload), or null for the text mark. */
export const storefrontLogoBody = z.strictObject({ logoMediaId: safeId().nullable() })
/** PUT /api/studio/storefront/colours: `colours` null (or left out, which some JSON writers do with null) is the classic black shop. */
export const storefrontColoursBody = z.strictObject({ accent, colours: shopColourPair.nullable().default(null) })
export type StorefrontColoursBody = z.output<typeof storefrontColoursBody>
/** GET /api/studio/storefront/colours/preview?page=%23rrggbb&main=%23rrggbb. */
export const storefrontColoursPreviewQuery = z.object({ page: shopColour, main: shopColour })

/* ---------- Onboarding ---------- */

const currency = z.enum(currencyCodes as [string, ...string[]])

export const onboardingStepSchemas = {
  account: z.strictObject({ name: safeLine({ max: 80 }).min(2), email: z.email().max(200).optional() }),
  brand: z.strictObject({
    name: safeLine({ max: 40 }).min(2, { error: "Enter your brand name." }),
    handle: z
      .string()
      .min(3)
      .max(30)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: "Use lowercase letters, numbers and single hyphens." }),
    category: safeId(),
    markText: z.string().regex(/^[A-Za-z0-9&]{1,3}$/, { error: "Use 1 to 3 letters or numbers." }).optional(),
    markStyle: z.enum(["condensed", "expanded", "grotesk"]).default("condensed"),
    logoMediaId: safeId().nullable().optional(),
    description: safeLine({ max: 160 }).min(20, { error: "Write at least 20 characters, so shoppers know what you sell." }),
  }),
  storefront: z.strictObject({
    coverMediaId: safeId().nullable().optional(),
    coverPath: z.string().regex(/^\/media\/[\w./-]+$/).optional(),
    accent,
    colours: shopColourPair.nullable().optional(),
    typePreset: z.enum(["condensed", "grotesk", "expanded"]),
    template: z.enum(["editorial", "minimal", "street", "studio"]),
  }),
  business: z.strictObject({
    country: z.string().regex(/^[A-Z]{2}$/),
    city: safeLine({ max: 80 }).min(2),
    address: safeLine({ max: 200 }).default(""),
    currency,
    sellerType: z.enum(["individual", "company"]),
    legalName: safeLine({ max: 120 }).default(""),
    contactEmail: z.email().max(200),
    phone: z.string().max(24).regex(/^\+?[\d\s\-()]{7,24}$/, { error: "Enter a phone number with its country code." }),
  }),
  product: z.strictObject({
    name: safeLine({ max: 80 }).min(2),
    description: safeText({ max: 2000 }).refine((s) => s.trim().length >= 20, { error: "Describe it in at least 20 characters." }),
    priceMinor: minor,
    /** Library photos (/media/… paths) or the applicant's own image uploads (media ids). */
    images: z
      .array(z.union([z.strictObject({ path: z.string().max(300).regex(/^\/media\/[\w./-]+$/), alt: safeLine({ max: 200 }).default("") }), z.strictObject({ mediaId: safeId(), alt: safeLine({ max: 200 }).default("") })]))
      .max(8)
      .default([]),
    sizes: z.array(z.strictObject({ label: safeLine({ max: 20 }).min(1), stock: qty.min(0).max(100_000) })).min(1).max(30),
  }),
  payments: z.strictObject({
    method: z.enum(["bank", "mobile"]),
    holder: safeLine({ max: 120 }).min(2),
    bankName: safeLine({ max: 120 }).default(""),
    /** Only the last four digits: full account details go to LEDGER's encrypted bank-account flow. */
    accountLast4: z.string().regex(/^\d{4}$/).optional(),
    /**
     * Courier delivery within Nigeria is the only delivery (docs/SHIPPING.md): stored as ["domestic"]
     * whatever is sent, so an older web draft or app build (regional, international, pickup, or none)
     * still saves and submits. Not used at approval (createStarterShipping switches on the zones that
     * reach where Yard delivers).
     */
    delivery: z
      .array(z.enum(["domestic", "regional", "international", "pickup"]))
      .max(8)
      .optional()
      .transform((): "domestic"[] => ["domestic"]),
    processingMin: z.number().int().min(0).max(60),
    processingMax: z.number().int().min(0).max(60),
    returnsDays: z.union([z.literal(14), z.literal(30)]),
  }),
} as const
export type OnboardingStep = keyof typeof onboardingStepSchemas

export const onboardingStepBody = z.strictObject({ data: z.unknown(), revision: z.number().int().min(0) })
export const onboardingSubmitBody = z.strictObject({ revision: z.number().int().positive(), ...humanCheckFields })
export const handleQuery = z.object({ handle: z.string().max(40) })

/* ---------- Public brand list ---------- */

export const publicBrandsQuery = z.object({
  /** Name, handle or city contains (case-insensitive). */
  q: safeLine({ max: 60 }).optional(),
  category: safeId().optional(),
  country: z.string().regex(/^[A-Z]{2}$/).optional(),
  founding: z.enum(["1", "0"]).optional(),
  /** Excluded from the list (a storefront's own brand in "Brands like this"). */
  exclude: safeId().optional(),
  sort: z.enum(["name", "new"]).default("name"),
  limit: z.coerce.number().int().min(1).max(60).default(24),
  offset: z.coerce.number().int().min(0).max(5000).default(0),
})
export type PublicBrandsQuery = z.output<typeof publicBrandsQuery>

/* ---------- Suggestions from Yard (src/lib/api/contracts/proposals.ts) ---------- */

/**
 * The product form's body as the editor sends it, without what only the brand sets (its address
 * and drop). Edits only: `stockDelta`, the change per existing variant from the count the form
 * opened with (applied as an adjustment, so sales since then are kept), and `expectedVersion`, the
 * product version the form loaded (a stale form is a 409, like the Studio editor's save).
 */
export const proposalProductBody = productCreateBody.omit({ slug: true, dropId: true }).extend({
  stockDelta: z.record(safeId(), z.number().int().min(-1_000_000).max(1_000_000)).optional(),
  expectedVersion: z.number().int().positive().optional(),
})
export type ProposalProductBody = z.output<typeof proposalProductBody>

const note = safeText({ max: 300, tooLong: "Keep the note to 300 characters." }).optional()

/** POST /api/admin/proposals. */
export const adminProposalCreateBody = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("new"), brandId: safeId(), product: proposalProductBody, note }),
  z.strictObject({ kind: z.literal("edit"), productId: safeId(), product: proposalProductBody, note }),
])
export type AdminProposalCreateBody = z.output<typeof adminProposalCreateBody>

/** POST /api/admin/proposals/{id}/revise: replaces a pending proposal (the old one is marked superseded). */
export const adminProposalReviseBody = z.strictObject({ product: proposalProductBody, note })
export type AdminProposalReviseBody = z.output<typeof adminProposalReviseBody>

export const adminProposalsQuery = z.object({
  status: z.enum([...PROPOSAL_STATUSES, "all"]).default("pending"),
  brandId: safeId().optional(),
  q: safeLine({ max: 80 }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
})

export const studioProposalsQuery = z.object({ status: z.enum(["pending", "all"]).default("pending") })

/** POST /api/studio/proposals/{id}/accept. `product`: the brand's own edit of it ("Edit before accepting"). */
export const studioProposalAcceptBody = z.strictObject({ product: proposalProductBody.optional() })
export const studioProposalDeclineBody = z.strictObject({ reason: safeText({ max: 300, tooLong: "Keep the reason to 300 characters." }).optional() })

/** An action key: the same key answers with the first run's result (a double tap never runs twice). */
export const actionKey = () => z.string().regex(/^[A-Za-z0-9_-]{8,80}$/, { error: "Send an action key of 8–80 letters, digits, - or _." })
/** POST /api/studio/proposals/accept-all: `ids` = the selected ones; no ids = every pending suggestion. */
export const studioProposalsAcceptAllBody = z.strictObject({ ids: z.array(safeId()).min(1).max(200).optional(), idempotencyKey: actionKey() })
/** POST /api/studio/proposals/decline-all: as accept-all, plus one optional reason for all. */
export const studioProposalsDeclineAllBody = studioProposalsAcceptAllBody.extend({ reason: safeText({ max: 300, tooLong: "Keep the reason to 300 characters." }).optional() })

/** GET /api/admin/proposals/context?brandId=… | ?productId=…: what the admin form needs. */
export const adminProposalContextQuery = z.object({ brandId: safeId().optional(), productId: safeId().optional() })

