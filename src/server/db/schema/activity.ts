import { bigint, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core"
import { ACTIVITY_DEVICES, ACTIVITY_KINDS, ACTIVITY_SOURCES } from "../../../lib/activity"
import { oneOf, raw, tz } from "./columns"

/**
 * What people look at, search for, save and buy (src/server/activity), used to put the pieces they
 * are likely to want first and to count what gets seen. Separate from chart_events: nothing here
 * changes a chart. Kept 180 days (purgeExpired); deleted with the account or by "Clear my activity".
 *
 * `person_id` is the account's id, or for someone signed out the yard_anon cookie's actor id
 * ("anon_…", an HMAC). Signing in moves the browser's rows to the account. Search words are kept;
 * nothing else a person types is, nor any address, IP or contact.
 */
export const activityEvents = pgTable(
  "activity_events",
  {
    seq: bigint("seq", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: tz("at").notNull().defaultNow(),
    personId: text("person_id").notNull(),
    kind: text("kind").notNull(),
    productId: text("product_id"),
    /** The piece's brand, the brand itself, or the brand a search names. */
    brandId: text("brand_id"),
    /** The piece's category, or the category a search names. */
    categorySlug: text("category_slug"),
    /** The piece's price band when it happened (activity/core.ts priceBand). */
    priceBand: integer("price_band"),
    query: text("query"),
    /** Searches: how many pieces were found (0 = nothing). */
    results: integer("results"),
    /** Views: seconds on screen, at most 600. */
    seconds: integer("seconds"),
    /** How many times (`seen` is one row per person, piece and UTC day, with `at` the start of that day). */
    count: integer("count").notNull().default(1),
    source: text("source"),
    /** Null when Yard can't tell (a payment confirmed by the bank). */
    device: text("device"),
  },
  (t) => [
    index("activity_events_person_at_ix").on(t.personId, t.at),
    index("activity_events_kind_at_ix").on(t.kind, t.at),
    index("activity_events_at_ix").on(t.at),
    uniqueIndex("activity_events_seen_ux").on(t.personId, t.productId, t.at).where(raw("kind = 'seen'")),
    // "You might also like": who liked a piece, then what else each of them liked (and took back).
    index("activity_events_liked_ix").on(t.productId, t.personId).where(raw("kind in ('save', 'bag_add', 'purchase')")),
    index("activity_events_person_liked_ix").on(t.personId, t.productId).where(raw("kind in ('save', 'unsave', 'bag_add', 'purchase', 'disliked')")),
    oneOf("activity_events_kind_ck", "kind", ACTIVITY_KINDS),
    oneOf("activity_events_source_ck", "source", ACTIVITY_SOURCES),
    oneOf("activity_events_device_ck", "device", ACTIVITY_DEVICES),
  ],
)

/**
 * What one person likes, worked out from their activity in the background (activity/likes.ts), so a
 * page reads one row and never adds anything up. `dirty_at` is set when new activity arrives and
 * cleared once `likes` includes it.
 */
export const personLikes = pgTable(
  "person_likes",
  {
    personId: text("person_id").primaryKey(),
    likes: jsonb("likes").$type<Record<string, unknown>>(),
    computedAt: tz("computed_at"),
    dirtyAt: tz("dirty_at"),
  },
  (t) => [index("person_likes_dirty_ix").on(t.dirtyAt).where(raw("dirty_at is not null"))],
)

/** Pieces a person marked "Not for me": never in their picks again until they undo it or clear their activity. */
export const hiddenPieces = pgTable(
  "hidden_pieces",
  {
    personId: text("person_id").notNull(),
    productId: text("product_id").notNull(),
    at: tz("at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.personId, t.productId] })],
)
