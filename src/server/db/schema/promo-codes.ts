import { bigint, boolean, check, date, index, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { PROMO_CODE_SCOPES, PROMO_CODE_TYPES, PROMO_USE_STATUSES } from "../../../lib/api/contracts/enums"
import { brands } from "./brands"
import { oneOf, raw, tz } from "./columns"
import { orderRefs } from "./orders"
import { users } from "./people"

/**
 * Promo codes (Studio › Promotions; docs/APP.md › Promo codes). A shop makes a code and pays for
 * the discount itself: it comes off the shop's pieces, so its sale, Yard's commission and its
 * earnings are on the lower price. The rules are pure and shared: src/lib/promos.ts. The server
 * module is src/server/promo-codes (src/server/promos is Yard's own push campaigns, not this).
 */
export const promoCodes = pgTable(
  "promo_codes",
  {
    id: text("id").primaryKey(),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    /** 3–20 of A–Z and 0–9, stored in capitals. */
    code: text("code").notNull(),
    /** For the shop only; shoppers never see it. */
    note: text("note").notNull().default(""),
    discountType: text("discount_type").notNull(),
    /** Percentage (1–90), or a fixed amount in `currency`'s minor units. */
    value: integer("value").notNull(),
    /** The brand's currency when the code was made: what a fixed amount is in. */
    currency: text("currency").notNull(),
    scope: text("scope").notNull().default("all"),
    collectionIds: text("collection_ids").array().notNull().default(raw("'{}'::text[]")),
    productIds: text("product_ids").array().notNull().default(raw("'{}'::text[]")),
    /** Calendar days in the brand's time zone, both included. */
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }),
    /** How many orders may use it in all; null = no limit. */
    usageLimit: integer("usage_limit"),
    oncePerCustomer: boolean("once_per_customer").notNull().default(false),
    paused: boolean("paused").notNull().default(false),
    /** Deleted codes keep their row: past orders and their uses point at it. */
    deletedAt: tz("deleted_at"),
    createdBy: text("created_by").references(() => users.id),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("promo_codes_brand_code_ux").on(t.brandId, t.code).where(raw("deleted_at is null")),
    index("promo_codes_code_ix").on(t.code),
    oneOf("promo_codes_discount_type_ck", "discount_type", PROMO_CODE_TYPES),
    oneOf("promo_codes_scope_ck", "scope", PROMO_CODE_SCOPES),
    check("promo_codes_code_ck", raw("code ~ '^[A-Z0-9]{3,20}$'")),
    check("promo_codes_value_ck", raw("value > 0 and (discount_type <> 'percentage' or value <= 90)")),
    check("promo_codes_limit_ck", raw("usage_limit is null or usage_limit > 0")),
    check("promo_codes_dates_ck", raw("ends_on is null or ends_on >= starts_on")),
    check("promo_codes_note_ck", raw("length(note) <= 80")),
  ],
)

/**
 * One order's use of a code. Taken in the checkout's own transaction with the code's row locked
 * (so the last use can't be taken twice), confirmed when the payment lands, released when the
 * checkout fails, expires or is replaced, or the whole order is cancelled. Released uses stay as
 * a record and count towards nothing.
 */
export const promoUses = pgTable(
  "promo_uses",
  {
    id: text("id").primaryKey(),
    promoId: text("promo_id")
      .notNull()
      .references(() => promoCodes.id),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    checkoutId: text("checkout_id").notNull(),
    orderRefId: text("order_ref_id")
      .notNull()
      .references(() => orderRefs.id, { onDelete: "cascade" }),
    /** The code as it was used (a code already used can't be renamed). */
    code: text("code").notNull(),
    /** What it took off this order, in the order's currency. */
    discountMinor: bigint("discount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    // One code per shop in a checkout, and an order belongs to one shop.
    uniqueIndex("promo_uses_order_ux").on(t.orderRefId),
    index("promo_uses_promo_status_ix").on(t.promoId, t.status),
    index("promo_uses_user_promo_ix").on(t.userId, t.promoId),
    index("promo_uses_checkout_ix").on(t.checkoutId),
    index("promo_uses_brand_ix").on(t.brandId),
    oneOf("promo_uses_status_ck", "status", PROMO_USE_STATUSES),
    check("promo_uses_discount_ck", raw("discount_minor > 0")),
  ],
)
