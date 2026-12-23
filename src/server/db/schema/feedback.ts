import { check, index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { ACTIVITY_DEVICES } from "../../../lib/activity"
import { FEEDBACK_FROM, FEEDBACK_ROW_KINDS, ORDER_ANSWERS } from "../../../lib/feedback"
import { brands } from "./brands"
import { oneOf, raw, tz } from "./columns"
import { orderRefs } from "./orders"
import { users } from "./people"

/**
 * What people tell Yard (src/server/feedback): one row per message sent with "Send feedback" (kind
 * idea, problem or praise) and one per delivered piece a shopper answered "How is it?" for (kind
 * order, unique per order and variant). Read only in the Control Center: a brand never sees either.
 * Kept two years (purgeExpired); deleted with the account.
 */
export const feedback = pgTable(
  "feedback",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    fromKind: text("from_kind").notNull(),
    /** The account it came from; null when signed out. */
    userId: text("user_id").references(() => users.id),
    /** Sent from Studio: the sender's brand. An order answer: the order's brand. */
    brandId: text("brand_id").references(() => brands.id, { onDelete: "cascade" }),
    /** Order answers: the order, the variant and the piece, all copied from the order. */
    orderRefId: text("order_ref_id").references(() => orderRefs.id, { onDelete: "cascade" }),
    variantId: text("variant_id"),
    productId: text("product_id"),
    productTitle: text("product_title"),
    answer: text("answer"),
    about: jsonb("about").$type<string[]>().notNull().default([]),
    /** The message, or an order answer's optional note. Plain text, always shown escaped. */
    message: text("message").notNull().default(""),
    /** Only what a signed-out sender typed to be written back to. */
    email: text("email"),
    device: text("device"),
    createdAt: tz("created_at").notNull().defaultNow(),
    /** The list's order: when it was sent, or when an answer last changed. */
    updatedAt: tz("updated_at").notNull().defaultNow(),
    readAt: tz("read_at"),
    readBy: text("read_by"),
  },
  (t) => [
    index("feedback_newest_ix").on(t.updatedAt.desc(), t.id.desc()),
    index("feedback_unread_ix").on(t.kind).where(raw("read_at is null")),
    index("feedback_user_ix").on(t.userId),
    index("feedback_brand_ix").on(t.brandId),
    uniqueIndex("feedback_order_item_ux").on(t.orderRefId, t.variantId).where(raw("kind = 'order'")),
    oneOf("feedback_kind_ck", "kind", FEEDBACK_ROW_KINDS),
    oneOf("feedback_from_ck", "from_kind", FEEDBACK_FROM),
    oneOf("feedback_answer_ck", "answer", ORDER_ANSWERS),
    oneOf("feedback_device_ck", "device", ACTIVITY_DEVICES),
    check("feedback_message_len_ck", raw("length(message) <= 1000")),
    check("feedback_order_ck", raw("(kind = 'order') = (order_ref_id is not null and variant_id is not null and answer is not null and user_id is not null)")),
  ],
)
