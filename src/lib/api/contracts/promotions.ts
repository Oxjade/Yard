import { z } from "zod"
import { MAX_PROMO_CODES, MAX_PROMO_PERCENT, normalizePromoCode, PROMO_CODE_PATTERN, type PromoCodeScope, type PromoCodeStatus, type PromoCodeType } from "@/lib/promos"
import { isoDate, safeId, safeLine } from "./common"
import { PROMO_CODE_SCOPES, PROMO_CODE_TYPES } from "./enums"

/**
 * Promo codes (docs/APP.md › Promo codes; the rules are in src/lib/promos.ts).
 * Shopper: POST /api/checkout/promo prices the codes on the bag; POST /api/checkout takes `promoCodes`.
 * Studio: GET/POST /api/studio/promotions, PATCH/DELETE /api/studio/promotions/{id}.
 * Plain zod, no server-only import, so the screens validate with the server's rules and words.
 */

/* ---------- Checkout ---------- */

/** The codes a shopper typed: any case, spaces allowed (the server tidies them). A word that can't be a code is refused in the answer, not a 400. */
export const promoCodesInput = z.array(z.string().max(60, { error: "That code is too long." })).max(MAX_PROMO_CODES, { error: `Use at most ${MAX_PROMO_CODES} codes in one checkout.` })

export const promoPreviewBody = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/, { error: "Use a three-letter currency code." }),
  codes: promoCodesInput,
})
export type PromoPreviewRequest = z.infer<typeof promoPreviewBody>

export type AppliedPromoDto = {
  brandId: string
  brandName: string
  code: string
  /** "10% off", "₦2,500 off". */
  label: string
  /** What it takes off this shop's pieces, in the request's currency. */
  discountMinor: number
  /** Only the lines it takes something off. */
  lines: { variantId: string; discountMinor: number }[]
}

/** POST /api/checkout/promo. Nothing is taken or stored: the codes are checked again when the order is placed. */
export type PromoPreviewResponse = {
  applied: AppliedPromoDto[]
  /** `message` is a finished sentence for under the code. */
  refused: { code: string; message: string }[]
  /** All the applied codes together: subtract it from the items subtotal before the service fee. */
  discountMinor: number
}

/* ---------- Studio ---------- */

export const PROMO_NOTE_MAX = 80
export const PROMO_MAX_PRODUCTS = 500
/** Codes a shop can keep at once (deleted ones don't count). */
export const PROMO_MAX_PER_BRAND = 500

export const PROMO_FIELD_MESSAGES = {
  code: "Enter a code shoppers will type at checkout.",
  codeShape: "Use 3 to 20 letters or numbers, no spaces.",
  codeTaken: "You already have a promotion with this code.",
  note: `Keep the note to ${PROMO_NOTE_MAX} characters or fewer.`,
  percentage: `Enter a whole percentage from 1 to ${MAX_PROMO_PERCENT}.`,
  amount: "Enter an amount, more than 0.",
  value: "Enter a whole number, more than 0.",
  collection: "Choose a collection.",
  products: "Choose at least one product.",
  startsOn: "Choose a start date.",
  endsOn: "The end date can't be before the start date.",
  usageLimit: "Allow at least 1 use.",
} as const

const fields = {
  /** Capitals are added here; a space inside is refused, so the shop sees the code shoppers will type. */
  code: z
    .string({ error: PROMO_FIELD_MESSAGES.code })
    .transform((s) => s.trim())
    .pipe(z.string().min(1, { error: PROMO_FIELD_MESSAGES.code }))
    .refine((s) => !s || (!/\s/.test(s) && PROMO_CODE_PATTERN.test(normalizePromoCode(s))), { error: PROMO_FIELD_MESSAGES.codeShape })
    .transform(normalizePromoCode),
  /** For the shop only. */
  note: safeLine({ max: PROMO_NOTE_MAX, tooLong: PROMO_FIELD_MESSAGES.note }).transform((s) => s.trim()),
  discountType: z.enum(PROMO_CODE_TYPES),
  /** Percentage 1–90, or minor units of the brand's currency. */
  value: z.number({ error: PROMO_FIELD_MESSAGES.value }).int({ error: PROMO_FIELD_MESSAGES.value }).min(1, { error: PROMO_FIELD_MESSAGES.value }).max(2_000_000_000, { error: "That's too much for one code." }),
  scope: z.enum(PROMO_CODE_SCOPES),
  collectionIds: z.array(safeId()).max(1, { error: PROMO_FIELD_MESSAGES.collection }),
  productIds: z.array(safeId()).max(PROMO_MAX_PRODUCTS, { error: `Choose at most ${PROMO_MAX_PRODUCTS} products.` }),
  /** Calendar days where the shop is, both included. */
  startsOn: isoDate,
  endsOn: isoDate.nullable(),
  usageLimit: z
    .number({ error: PROMO_FIELD_MESSAGES.usageLimit })
    .int({ error: PROMO_FIELD_MESSAGES.usageLimit })
    .min(1, { error: PROMO_FIELD_MESSAGES.usageLimit })
    .max(1_000_000, { error: "Allow at most 1,000,000 uses, or leave it with no limit." })
    .nullable(),
  oncePerCustomer: z.boolean(),
  paused: z.boolean(),
}

/** What has to be true of the whole code, whichever parts were sent: field → message. Shared by create, change and the form. */
export function promotionProblems(p: { discountType: PromoCodeType; value: number; scope: PromoCodeScope; collectionIds: readonly string[]; productIds: readonly string[]; startsOn: string; endsOn: string | null }): Record<string, string> {
  const out: Record<string, string> = {}
  if (p.discountType === "percentage" && (!Number.isInteger(p.value) || p.value < 1 || p.value > MAX_PROMO_PERCENT)) out.value = PROMO_FIELD_MESSAGES.percentage
  if (p.discountType === "fixed" && (!Number.isInteger(p.value) || p.value < 1)) out.value = PROMO_FIELD_MESSAGES.amount
  if (p.scope === "collection" && p.collectionIds.length !== 1) out.collectionIds = PROMO_FIELD_MESSAGES.collection
  if (p.scope === "products" && !p.productIds.length) out.productIds = PROMO_FIELD_MESSAGES.products
  if (p.endsOn && p.endsOn < p.startsOn) out.endsOn = PROMO_FIELD_MESSAGES.endsOn
  return out
}

export const promotionCreateBody = z
  .strictObject({
    ...fields,
    note: fields.note.default(""),
    scope: fields.scope.default("all"),
    collectionIds: fields.collectionIds.default([]),
    productIds: fields.productIds.default([]),
    endsOn: fields.endsOn.default(null),
    usageLimit: fields.usageLimit.default(null),
    oncePerCustomer: fields.oncePerCustomer.default(false),
    paused: fields.paused.default(false),
  })
  .superRefine((p, ctx) => {
    for (const [field, message] of Object.entries(promotionProblems(p))) ctx.addIssue({ code: "custom", path: [field], message })
  })
export type PromotionCreateBody = z.infer<typeof promotionCreateBody>
export type PromotionCreateRequest = z.input<typeof promotionCreateBody>

/** Only what changes. Pausing: `{ "paused": true }`. Once a code has been used, `code`, `discountType`, `value`, `scope`, `collectionIds` and `productIds` stay as they are (sending the same value is fine). */
export const promotionUpdateBody = z.strictObject(fields).partial()
export type PromotionUpdateBody = z.infer<typeof promotionUpdateBody>

export type PromotionDto = {
  id: string
  code: string
  note: string
  discountType: PromoCodeType
  /** Percentage (1–90), or minor units of `currency`. */
  value: number
  scope: PromoCodeScope
  collectionIds: string[]
  productIds: string[]
  /** Calendar days in the shop's time zone, both included. */
  startsOn: string
  endsOn: string | null
  usageLimit: number | null
  oncePerCustomer: boolean
  paused: boolean
  /** Orders that used it: paid ones, and the ones being paid right now. */
  used: number
  /** What it took off paid orders, and what those orders' pieces sold for after it (before refunds), in `currency`. */
  savedMinor: number
  salesMinor: number
  /** The shop's currency. */
  currency: string
  status: PromoCodeStatus
  createdAt: string
}

/** GET /api/studio/promotions: newest first. `canEdit`: whether this member may make and change codes (owner or admin). */
export type PromotionsResponse = { promotions: PromotionDto[]; canEdit: boolean }
/** POST (201) and PATCH. */
export type PromotionResponse = { promotion: PromotionDto }
