import { z } from "zod"
import { ANSWER_ABOUT, ANSWER_NOTE_MAX, FEEDBACK_FROM, FEEDBACK_KINDS, FEEDBACK_MAX, FEEDBACK_ROW_KINDS, ORDER_ANSWERS } from "@/lib/feedback"
import { safeLine, safeText } from "./common"
import { humanCheckFields } from "./human-check"

/* ---------- "How is it?" on a delivered order ---------- */

/** What the shopper said about one delivered piece. */
export const orderAnswerDto = z.object({
  answer: z.enum(ORDER_ANSWERS),
  about: z.array(z.enum(ANSWER_ABOUT)),
  note: z.string(),
  /** When they first answered (ISO 8601). */
  answeredAt: z.string(),
})
export type OrderAnswerDto = z.infer<typeof orderAnswerDto>

export const orderFeedbackItem = z.object({
  /** The order line's id, as in GET /api/orders/{id}. */
  lineId: z.string(),
  productId: z.string(),
  title: z.string(),
  variantLabel: z.string(),
  image: z.object({ src: z.string(), alt: z.string(), width: z.number(), height: z.number() }),
  answer: orderAnswerDto.nullable(),
  /** Whether PUT is accepted now, and until when (ISO 8601). */
  canAnswer: z.boolean(),
  until: z.string(),
})
export type OrderFeedbackItem = z.infer<typeof orderFeedbackItem>

/** GET /api/orders/{id}/feedback. Empty until the order is delivered, and once there is nothing to ask or show. */
export const orderFeedbackResult = z.object({ items: z.array(orderFeedbackItem) })
export type OrderFeedbackResult = z.infer<typeof orderFeedbackResult>

/** PUT /api/orders/{id}/feedback → { item }. The whole answer each time: `about` and `note` left out are emptied. */
export const orderFeedbackBody = z
  .object({
    lineId: safeLine().min(1).max(80),
    answer: z.enum(ORDER_ANSWERS, { error: "Choose one of the three." }),
    about: z.array(z.enum(ANSWER_ABOUT)).max(ANSWER_ABOUT.length).default([]),
    note: safeText().trim().max(ANSWER_NOTE_MAX, { error: `Keep it to ${ANSWER_NOTE_MAX} characters.` }).default(""),
  })
  .strict()
export type OrderFeedbackBody = z.input<typeof orderFeedbackBody>
export const orderFeedbackSaved = z.object({ item: orderFeedbackItem })
export type OrderFeedbackSaved = z.infer<typeof orderFeedbackSaved>

/* ---------- "Send feedback" ---------- */

/** ?as=brand sends it from Studio, as the signed-in brand; left out, from the signed-in shopper, or nobody. */
export const feedbackQuery = z.object({ as: z.enum(["shopper", "brand"]).optional() })
/** POST /api/feedback. `email` only counts when signed out; the human-check fields too. */
export const feedbackBody = z
  .object({
    kind: z.enum(FEEDBACK_KINDS, { error: "Choose what this is about." }),
    message: safeText().trim().min(1, { error: "Write your message first." }).max(FEEDBACK_MAX, { error: "Keep it to 1,000 characters." }),
    email: z.union([z.literal(""), z.string().trim().toLowerCase().max(254).email({ error: "Enter an email like name@example.com, or leave it empty." })]).optional(),
    ...humanCheckFields,
  })
  .strict()
export type FeedbackBody = z.input<typeof feedbackBody>

/* ---------- Control Center › Feedback ---------- */

export const FEEDBACK_FILTERS = ["all", ...FEEDBACK_ROW_KINDS] as const
export type FeedbackFilter = (typeof FEEDBACK_FILTERS)[number]

/** GET /api/admin/feedback?kind=&unread=1&cursor= (&format=csv: the newest 5,000 of the same rows). */
export const adminFeedbackQuery = z.object({
  kind: z.enum(FEEDBACK_FILTERS).default("all"),
  unread: z.literal("1").optional(),
  cursor: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\|[A-Za-z0-9_-]{1,64}$/).optional(),
  format: z.enum(["json", "csv"]).optional(),
})
export type AdminFeedbackQuery = z.infer<typeof adminFeedbackQuery>

export const adminFeedbackRow = z.object({
  id: z.string(),
  kind: z.enum(FEEDBACK_ROW_KINDS),
  /** When it was sent, or when an order answer last changed. */
  at: z.string(),
  answer: z.enum(ORDER_ANSWERS).nullable(),
  about: z.array(z.string()),
  message: z.string(),
  /** Shopper: their name and email, as Admin › Support shows them. Brand: its name only. Signed out: the email they left, if any. */
  from: z.object({ kind: z.enum(FEEDBACK_FROM), id: z.string().nullable(), name: z.string().nullable(), email: z.string().nullable() }),
  brand: z.object({ id: z.string(), name: z.string(), handle: z.string() }).nullable(),
  piece: z.string().nullable(),
  orderReference: z.string().nullable(),
  device: z.string().nullable(),
  read: z.boolean(),
})
export type AdminFeedbackRow = z.infer<typeof adminFeedbackRow>

const unreadCounts = z.record(z.enum(FEEDBACK_FILTERS), z.number())
export const adminFeedbackResult = z.object({ items: z.array(adminFeedbackRow), nextCursor: z.string().nullable(), unread: unreadCounts })
export type AdminFeedbackResult = z.infer<typeof adminFeedbackResult>

/** POST /api/admin/feedback/read { ids, read? } → { unread }. */
export const feedbackReadBody = z.object({ ids: z.array(safeLine().min(1).max(64)).min(1).max(200), read: z.boolean().default(true) }).strict()
export const feedbackReadResult = z.object({ unread: unreadCounts })
export type FeedbackReadResult = z.infer<typeof feedbackReadResult>
