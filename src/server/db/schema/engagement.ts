import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core"
import { OFFERS_CONSENT_SOURCES, PROMO_CAMPAIGN_AUDIENCES, PROMO_CAMPAIGN_STATUSES, PROMO_KINDS, PROMO_SKIP_REASONS } from "../../../lib/api/contracts/enums"
import { brands } from "./brands"
import { orderRefs } from "./orders"
import { oneOf, raw, tsvector, tz } from "./columns"
import { users } from "./people"
import { SEND_PROBLEMS } from "../../email/failure"

/**
 * ENGAGEMENT (v3): email outbox, notification preferences, drops and draws, back-in-stock and
 * price watches, and the search index. Follows, wishlist and drop reminders stay in the existing
 * shopper_follows / shopper_wishlist / shopper_reminders tables (charts.ts) so signals ingest keeps
 * working unchanged; these tables only add what those don't hold.
 *
 * Product and variant ids are not foreign keys: the catalogue tables belong to CATALOG and are
 * reached only through its contract functions.
 */

const EMAIL_STATUSES = ["pending", "sending", "sent", "failed", "suppressed", "stub"] as const
const EMAIL_CATEGORIES = ["account", "orders", "payouts", "drops", "price_drops", "back_in_stock", "brand_news", "marketing", "service"] as const
const SUPPRESSION_REASONS = ["unsubscribe", "bounce", "complaint", "manual"] as const
const DROP_ACCESS = ["first_come", "draw", "early_access"] as const
const DROP_STATUSES = ["draft", "scheduled", "live", "ended", "cancelled"] as const
const DROP_ENTRY_STATUSES = ["entered", "won", "waitlisted", "purchased", "expired", "lost", "withdrawn"] as const
const DROP_CLAIM_STATUSES = ["pending", "confirmed", "released"] as const

/* ---------- Email ---------- */

/**
 * One row per email to send. `dedupe_key` makes enqueueEmail idempotent (a retried caller never
 * sends twice). The delivery worker claims rows with `locked_until`, retries with backoff and
 * records the provider's message id. `stub` means no provider is configured: the email was NOT sent.
 */
export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: text("id").primaryKey(),
    template: text("template").notNull(),
    category: text("category").notNull(),
    toEmail: text("to_email").notNull(),
    vars: jsonb("vars").$type<Record<string, string | number>>().notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tz("next_attempt_at").notNull().defaultNow(),
    lockedUntil: tz("locked_until"),
    lastError: text("last_error"),
    /** Why the last try didn't go out (src/server/email/failure.ts); null once it's sent, or when Yard itself stopped it. */
    problem: text("problem"),
    /** How many times the provider clearly refused it: the next try is a new request to the provider. After a try that got no answer it stops counting (so attempts > refusals from then on) and every next try is the same request, so it can't arrive twice. */
    refusals: integer("refusals").notNull().default(0),
    provider: text("provider"),
    providerMessageId: text("provider_message_id"),
    createdAt: tz("created_at").notNull().defaultNow(),
    sentAt: tz("sent_at"),
  },
  (t) => [
    uniqueIndex("email_outbox_dedupe_ux").on(t.dedupeKey),
    index("email_outbox_due_ix").on(t.status, t.nextAttemptAt),
    index("email_outbox_to_ix").on(raw("lower(to_email)"), t.createdAt.desc()),
    oneOf("email_outbox_status_ck", "status", EMAIL_STATUSES),
    oneOf("email_outbox_category_ck", "category", EMAIL_CATEGORIES),
    check("email_outbox_problem_ck", raw(`problem is null or problem in (${SEND_PROBLEMS.map((p) => `'${p}'`).join(", ")})`)),
    check("email_outbox_last_error_len_ck", raw("last_error is null or length(last_error) <= 500")),
  ],
)

/** Addresses that must not get a category of email (or 'all' optional email). Keyed by address so it works without an account. */
export const emailSuppressions = pgTable(
  "email_suppressions",
  {
    id: text("id").primaryKey(),
    emailLower: text("email_lower").notNull(),
    /** An EMAIL_CATEGORIES value, or 'all' for every optional category. Transactional mail (account, orders, payouts) is only stopped by bounce/complaint. */
    category: text("category").notNull(),
    reason: text("reason").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("email_suppressions_email_category_ux").on(t.emailLower, t.category),
    oneOf("email_suppressions_reason_ck", "reason", SUPPRESSION_REASONS),
    check("email_suppressions_category_ck", raw(`category in ('all', ${EMAIL_CATEGORIES.map((c) => `'${c}'`).join(", ")})`)),
  ],
)

/**
 * Per-user notification preferences. No row = defaults: every topic email on, except
 * `email_marketing` (news and offers from Yard, the Newsletter), which is consent-based per the
 * privacy policy ("With your consent, to send you marketing emails") and starts off.
 * `inapp_offers` (Offers & picks: promotional pushes, src/server/promos) is opt-in too, off for
 * everyone until switched on; `offers_consent_at` / `offers_consent_source` record when and where
 * it was switched on (settings, prompt or web) and are cleared when it is switched off.
 */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    emailDrops: boolean("email_drops").notNull().default(true),
    emailPriceDrops: boolean("email_price_drops").notNull().default(true),
    emailBackInStock: boolean("email_back_in_stock").notNull().default(true),
    emailBrandNews: boolean("email_brand_news").notNull().default(true),
    /** News and offers from Yard (Admin › Newsletter, marketing campaigns). Opt-in: off until the person switches it on. */
    emailMarketing: boolean("email_marketing").notNull().default(false),
    inappDrops: boolean("inapp_drops").notNull().default(true),
    inappPriceDrops: boolean("inapp_price_drops").notNull().default(true),
    inappBackInStock: boolean("inapp_back_in_stock").notNull().default(true),
    inappBrandNews: boolean("inapp_brand_news").notNull().default(true),
    /** Offers & picks: promotional pushes (and their in-app copies). Opt-in: off until the person switches it on. */
    inappOffers: boolean("inapp_offers").notNull().default(false),
    offersConsentAt: tz("offers_consent_at"),
    offersConsentSource: text("offers_consent_source"),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  () => [
    oneOf("notification_preferences_offers_source_ck", "offers_consent_source", OFFERS_CONSENT_SOURCES),
    // Consent is recorded exactly while offers are on.
    check("notification_preferences_offers_consent_ck", raw("inapp_offers = (offers_consent_at is not null and offers_consent_source is not null)")),
  ],
)

/**
 * Offers & picks outbox (src/server/promos): one promotional push for one shopper. Rows are
 * created only for users with `inapp_offers` on, and the 5-minute tick sends the due ones, after
 * checking again: offers still on, quiet hours (22:00–08:00 Africa/Lagos), at most 1 sent per
 * rolling 24 h and 3 per 7 days (campaigns included), and the claim still true (`subject` holds
 * what the re-check reads: ids and windows, never copy). Exactly one of `sent_at` and
 * `skipped_reason` ends a row; `expires_at` (24 h after it was first due) makes an unsent row stale.
 * `(user_id, dedupe_key)` is unique, so a job or campaign that runs twice queues nothing new.
 */
export const promoPushes = pgTable(
  "promo_pushes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** A same-origin path the push and its in-app copy open. */
    url: text("url").notNull(),
    subject: jsonb("subject").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: tz("created_at").notNull().defaultNow(),
    /** Not before this (already moved out of quiet hours when queued). */
    sendAfter: tz("send_after").notNull(),
    expiresAt: tz("expires_at").notNull(),
    sentAt: tz("sent_at"),
    skippedAt: tz("skipped_at"),
    skippedReason: text("skipped_reason"),
  },
  (t) => [
    uniqueIndex("promo_pushes_user_dedupe_ux").on(t.userId, t.dedupeKey),
    index("promo_pushes_due_ix").on(t.sendAfter).where(raw("sent_at is null and skipped_reason is null")),
    index("promo_pushes_user_sent_ix").on(t.userId, t.sentAt).where(raw("sent_at is not null")),
    index("promo_pushes_user_kind_ix").on(t.userId, t.kind, t.createdAt.desc()),
    // A campaign's rows (dedupe key `campaign:<id>`): its counts and the finish check.
    index("promo_pushes_campaign_ix").on(t.dedupeKey).where(raw("kind = 'campaign'")),
    // The daily 90-day purge (runDailyPromos › purge).
    index("promo_pushes_created_ix").on(t.createdAt),
    oneOf("promo_pushes_kind_ck", "kind", PROMO_KINDS),
    oneOf("promo_pushes_skipped_reason_ck", "skipped_reason", PROMO_SKIP_REASONS),
    check("promo_pushes_skipped_ck", raw("(skipped_reason is null) = (skipped_at is null)")),
    check("promo_pushes_done_ck", raw("sent_at is null or skipped_reason is null")),
    check("promo_pushes_url_ck", raw("url like '/%' and url not like '//%' and length(url) <= 500")),
    check("promo_pushes_text_len_ck", raw("length(title) between 1 and 160 and length(body) <= 300 and length(dedupe_key) between 1 and 200")),
  ],
)

/**
 * Admin › Push campaigns (src/server/promos/campaigns.ts, docs/APP.md › Admin campaigns): one push
 * an admin writes for shoppers with Offers & picks on (everyone opted in, or those in one city).
 * A draft is autosaved (`revision`); Send now, or the 5-minute promo tick once `send_at` has come,
 * freezes the audience and queues it into promo_pushes through queuePromo (dedupe key
 * `campaign:<id>`: at most once per shopper, however often it runs). From then on the outbox's
 * rules decide who gets it and when. Only a scheduled campaign can be cancelled. `sent_count`,
 * `skipped_count` and `skipped_reasons` are copied from the outbox when it finishes, so its numbers
 * outlive the outbox's 90-day purge.
 */
export const promoCampaigns = pgTable(
  "promo_campaigns",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull().default("draft"),
    title: text("title").notNull().default(""),
    body: text("body").notNull().default(""),
    /** A same-origin path the push opens (the outbox refuses anything else). */
    url: text("url").notNull().default("/"),
    audience: text("audience").notNull().default("opted_in"),
    /** A gazetteer city slug (src/lib/around/gazetteer.ts), for audience 'city'. */
    city: text("city"),
    /** Bumped by every save; a stale autosave (another tab) is refused. */
    revision: integer("revision").notNull().default(1),
    /** When it goes out: the time it was scheduled for, or when Send now queued it. */
    sendAt: tz("send_at"),
    /** The key of the Send request, so a retried Send changes nothing. */
    sendKey: text("send_key"),
    /** The count the admin confirmed. */
    confirmedCount: integer("confirmed_count"),
    /** The key of the last test push, so a retried "Send me a test" doesn't push twice. */
    testKey: text("test_key"),
    /** Rows queuePromo created when it was queued (shoppers still opted in at that moment). */
    queuedCount: integer("queued_count"),
    queuedAt: tz("queued_at"),
    finishedAt: tz("finished_at"),
    cancelledAt: tz("cancelled_at"),
    sentCount: integer("sent_count"),
    skippedCount: integer("skipped_count"),
    skippedReasons: jsonb("skipped_reasons").$type<Partial<Record<string, number>>>(),
    createdBy: text("created_by").references(() => users.id),
    createdByName: text("created_by_name"),
    updatedBy: text("updated_by").references(() => users.id),
    updatedByName: text("updated_by_name"),
    sentByName: text("sent_by_name"),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    // The tick's two reads: scheduled ones that are due, and sending ones to finish.
    index("promo_campaigns_status_ix").on(t.status, t.sendAt),
    index("promo_campaigns_updated_ix").on(t.updatedAt.desc()),
    oneOf("promo_campaigns_status_ck", "status", PROMO_CAMPAIGN_STATUSES),
    oneOf("promo_campaigns_audience_ck", "audience", PROMO_CAMPAIGN_AUDIENCES),
    check("promo_campaigns_text_len_ck", raw("length(title) <= 50 and length(body) <= 140 and length(url) <= 500")),
    // Queued exactly when it is (or was) in the outbox; a time once it left draft.
    check("promo_campaigns_queued_ck", raw("(status in ('sending', 'sent')) = (queued_count is not null)")),
    check("promo_campaigns_send_at_ck", raw("(status = 'draft') = (send_at is null)")),
  ],
)

/* ---------- Push devices ---------- */

export const PUSH_PLATFORMS = ["android", "ios"] as const

/**
 * A phone that receives push notifications (Firebase Cloud Messaging for Android; APNs for iOS, whose
 * token is the APNs device token as hex). One row per token; a token registered by another account
 * is re-pointed to whoever registered it last.
 */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    token: text("token").notNull(),
    appVersion: text("app_version"),
    /**
     * The app on this device can open Studio (it sent `studio: true` when it registered). Only these
     * devices get Studio pushes (new orders, messages to the brand, low stock, payouts), so an older
     * shopper-only app never gets a Studio link it can't open (docs/APP.md › Studio in the app).
     */
    studio: boolean("studio").notNull().default(false),
    createdAt: tz("created_at").notNull().defaultNow(),
    lastSeenAt: tz("last_seen_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("push_devices_token_ux").on(t.token), index("push_devices_user_ix").on(t.userId, t.platform), oneOf("push_devices_platform_ck", "platform", PUSH_PLATFORMS)],
)

export const LIVE_ACTIVITY_TOKEN_KINDS = ["update", "start"] as const

/**
 * iOS Live Activity push tokens (docs/APP.md › Live Activity push; src/server/push/live-activity.ts).
 * - `update`: the ActivityKit push token of one running order-tracking activity on one phone
 *   (`order_ref_id` set). APNs `liveactivity` pushes update or end it when the order's delivery
 *   changes. Deleted when the activity ends, when APNs says the token is gone, or with the order.
 * - `start`: the phone's push-to-start token (iOS 17.2+, `order_ref_id` null). Used once, when an
 *   order first ships and no activity is running for it yet, to start one remotely.
 * One row per token: a token registered again moves to the caller and order. `time_zone` is the
 * phone's (IANA), so the ETA lands at 20:00 on the phone's clock as the app computes it.
 * `last_state` / `last_sent_at`: what was last pushed, so an unchanged state isn't sent twice.
 */
export const liveActivityTokens = pgTable(
  "live_activity_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    orderRefId: text("order_ref_id").references(() => orderRefs.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    token: text("token").notNull(),
    timeZone: text("time_zone"),
    appVersion: text("app_version"),
    lastState: jsonb("last_state"),
    lastSentAt: tz("last_sent_at"),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("live_activity_tokens_token_ux").on(t.token),
    index("live_activity_tokens_order_ix").on(t.orderRefId),
    index("live_activity_tokens_user_ix").on(t.userId, t.kind),
    oneOf("live_activity_tokens_kind_ck", "kind", LIVE_ACTIVITY_TOKEN_KINDS),
    check("live_activity_tokens_order_ck", raw("(kind = 'update') = (order_ref_id is not null)")),
  ],
)

/**
 * A brand member's Studio push choices, per brand (one person can be on several teams). No row =
 * every topic on. Topics: orders (a new paid order), messages (a shopper wrote to the brand), low
 * stock (a sale left a variant at 3 or fewer), payouts (a payout was sent). Push only: Studio's
 * in-app notifications and emails are unchanged.
 */
export const studioPushPreferences = pgTable(
  "studio_push_preferences",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    orders: boolean("orders").notNull().default(true),
    messages: boolean("messages").notNull().default(true),
    lowStock: boolean("low_stock").notNull().default(true),
    payouts: boolean("payouts").notNull().default(true),
    /** "New orders by email" (brand_new_order): not a push, but the same switches per member and brand. */
    ordersEmail: boolean("orders_email").notNull().default(true),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.brandId] }), index("studio_push_preferences_brand_ix").on(t.brandId)],
)

/* ---------- Drops ---------- */

/**
 * A drop with absolute UTC times. first_come: anyone may buy between starts_at and ends_at.
 * early_access: followers (who followed before early_access_at) may buy from early_access_at.
 * draw: shoppers enter between entry_opens_at and entry_closes_at; at draw_at the server draws
 * winners with a seed committed in advance (draw_seed_hash = sha256(draw_seed), the seed is revealed
 * after the draw); winners get a purchase window of purchase_window_minutes.
 */
export const drops = pgTable(
  "drops",
  {
    id: text("id").primaryKey(),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** A media id or a /media path. */
    image: text("image"),
    access: text("access").notNull(),
    status: text("status").notNull().default("draft"),
    startsAt: tz("starts_at").notNull(),
    endsAt: tz("ends_at").notNull(),
    earlyAccessAt: tz("early_access_at"),
    entryOpensAt: tz("entry_opens_at"),
    entryClosesAt: tz("entry_closes_at"),
    drawAt: tz("draw_at"),
    purchaseWindowMinutes: integer("purchase_window_minutes").notNull().default(1440),
    winnersCount: integer("winners_count"),
    limitPerCustomer: integer("limit_per_customer").notNull().default(1),
    totalUnits: integer("total_units").notNull().default(0),
    reminderLeadMinutes: integer("reminder_lead_minutes").notNull().default(60),
    reminderSentAt: tz("reminder_sent_at"),
    earlyAccessSentAt: tz("early_access_sent_at"),
    startedAt: tz("started_at"),
    endedAt: tz("ended_at"),
    drawSeedHash: text("draw_seed_hash"),
    /** Secret until drawn_at; revealed afterwards so anyone can re-run the selection. */
    drawSeed: text("draw_seed"),
    drawnAt: tz("drawn_at"),
    sponsored: boolean("sponsored").notNull().default(false),
    createdBy: text("created_by"),
    /** The brand's Idempotency-Key for the create, so a retried POST returns the same draft. */
    idempotencyKey: text("idempotency_key"),
    version: integer("version").notNull().default(1),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("drops_slug_ux").on(t.slug),
    uniqueIndex("drops_brand_idempotency_ux").on(t.brandId, t.idempotencyKey).where(raw("idempotency_key is not null")),
    index("drops_status_starts_ix").on(t.status, t.startsAt),
    index("drops_brand_starts_ix").on(t.brandId, t.startsAt.desc()),
    oneOf("drops_access_ck", "access", DROP_ACCESS),
    oneOf("drops_status_ck", "status", DROP_STATUSES),
    check("drops_window_ck", raw("ends_at > starts_at")),
    check("drops_limit_ck", raw("limit_per_customer between 1 and 20")),
    check("drops_units_ck", raw("total_units >= 0")),
    check("drops_purchase_window_ck", raw("purchase_window_minutes between 5 and 10080")),
    check("drops_reminder_lead_ck", raw("reminder_lead_minutes between 0 and 10080")),
    check("drops_name_len_ck", raw("length(name) between 1 and 120")),
    check("drops_description_len_ck", raw("length(description) <= 2000")),
  ],
)

/** The variants a drop sells (product ids kept for display and joins). */
export const dropItems = pgTable(
  "drop_items",
  {
    dropId: text("drop_id")
      .notNull()
      .references(() => drops.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull(),
    variantId: text("variant_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.dropId, t.variantId], name: "drop_items_pk" }), index("drop_items_variant_ix").on(t.variantId), index("drop_items_product_ix").on(t.productId)],
)

/** Draw entries; after the draw `rank` is the shopper's place in the seeded order. */
export const dropEntries = pgTable(
  "drop_entries",
  {
    id: text("id").primaryKey(),
    dropId: text("drop_id")
      .notNull()
      .references(() => drops.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("entered"),
    rank: integer("rank"),
    windowOpensAt: tz("window_opens_at"),
    windowEndsAt: tz("window_ends_at"),
    createdAt: tz("created_at").notNull().defaultNow(),
    decidedAt: tz("decided_at"),
  },
  (t) => [
    uniqueIndex("drop_entries_drop_user_ux").on(t.dropId, t.userId),
    index("drop_entries_drop_status_ix").on(t.dropId, t.status, t.rank),
    index("drop_entries_user_ix").on(t.userId, t.createdAt.desc()),
    oneOf("drop_entries_status_ck", "status", DROP_ENTRY_STATUSES),
  ],
)

/**
 * Units a customer has claimed in a drop: pending while their checkout is open (expires_at),
 * confirmed once paid, released on failure. checkDropLimit counts pending + confirmed.
 */
export const dropClaims = pgTable(
  "drop_claims",
  {
    id: text("id").primaryKey(),
    dropId: text("drop_id")
      .notNull()
      .references(() => drops.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    variantId: text("variant_id").notNull(),
    qty: integer("qty").notNull(),
    checkoutId: text("checkout_id").notNull(),
    status: text("status").notNull().default("pending"),
    expiresAt: tz("expires_at").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("drop_claims_checkout_variant_ux").on(t.checkoutId, t.dropId, t.variantId),
    index("drop_claims_drop_user_ix").on(t.dropId, t.userId, t.status),
    index("drop_claims_pending_ix").on(t.status, t.expiresAt),
    oneOf("drop_claims_status_ck", "status", DROP_CLAIM_STATUSES),
    check("drop_claims_qty_ck", raw("qty between 1 and 100")),
  ],
)

/* ---------- Watches ---------- */

/** A shopper asking to hear when a sold-out variant is back. */
export const backInStockRequests = pgTable(
  "back_in_stock_requests",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull(),
    variantId: text("variant_id").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
    notifiedAt: tz("notified_at"),
  },
  (t) => [uniqueIndex("back_in_stock_user_variant_ux").on(t.userId, t.variantId), index("back_in_stock_pending_ix").on(t.variantId).where(raw("notified_at is null"))],
)

/** The last price/availability the watch job saw for a wishlisted product (price-drop and back-in-stock detection). */
export const productWatchState = pgTable("product_watch_state", {
  productId: text("product_id").primaryKey(),
  currency: text("currency").notNull(),
  minPriceMinor: integer("min_price_minor").notNull(),
  available: integer("available").notNull(),
  checkedAt: tz("checked_at").notNull().defaultNow(),
})

/* ---------- Search ---------- */

/**
 * The product search index, written only by reindexProduct(). `price_usd_minor` normalises prices
 * so filters and sorts work in any shopper currency; `visible` is false for unpublished or
 * moderation-hidden products (they stay indexed but never match).
 */
export const searchProducts = pgTable(
  "search_products",
  {
    productId: text("product_id").primaryKey(),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    brandHandle: text("brand_handle").notNull().default(""),
    brandName: text("brand_name").notNull(),
    country: text("country").notNull().default(""),
    slug: text("slug"),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    category: text("category"),
    subcategory: text("subcategory"),
    tagsText: text("tags_text").notNull().default(""),
    tags: text("tags").array().notNull().default(raw("'{}'::text[]")),
    priceMinor: integer("price_minor").notNull(),
    compareAtMinor: integer("compare_at_minor"),
    currency: text("currency").notNull(),
    priceUsdMinor: integer("price_usd_minor").notNull(),
    available: integer("available").notNull().default(0),
    variantIds: text("variant_ids").array().notNull().default(raw("'{}'::text[]")),
    sizes: text("sizes").array().notNull().default(raw("'{}'::text[]")),
    image: text("image"),
    visible: boolean("visible").notNull().default(true),
    publishedAt: tz("published_at"),
    indexedAt: tz("indexed_at").notNull().defaultNow(),
    tsv: tsvector("tsv").generatedAlwaysAs(
      raw(
        "setweight(to_tsvector('simple', coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(brand_name, '')), 'A') || setweight(to_tsvector('simple', coalesce(category, '') || ' ' || coalesce(subcategory, '') || ' ' || coalesce(tags_text, '')), 'B') || setweight(to_tsvector('simple', coalesce(description, '')), 'C')",
      ),
    ),
  },
  (t) => [
    index("search_products_tsv_ix").using("gin", t.tsv),
    index("search_products_brand_ix").on(t.brandId),
    index("search_products_country_ix").on(t.country),
    index("search_products_sizes_ix").using("gin", t.sizes),
    index("search_products_category_ix").on(t.category),
    index("search_products_price_ix").on(t.priceUsdMinor),
  ],
)

/** The brand search index (from the brands table plus the sample brand copy). */
export const searchBrands = pgTable(
  "search_brands",
  {
    brandId: text("brand_id")
      .primaryKey()
      .references(() => brands.id),
    handle: text("handle").notNull(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    country: text("country").notNull(),
    categoriesText: text("categories_text").notNull().default(""),
    tagline: text("tagline").notNull().default(""),
    visible: boolean("visible").notNull().default(true),
    indexedAt: tz("indexed_at").notNull().defaultNow(),
    tsv: tsvector("tsv").generatedAlwaysAs(
      raw(
        "setweight(to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(handle, '')), 'A') || setweight(to_tsvector('simple', coalesce(city, '') || ' ' || coalesce(categories_text, '')), 'B') || setweight(to_tsvector('simple', coalesce(tagline, '')), 'C')",
      ),
    ),
  },
  (t) => [index("search_brands_tsv_ix").using("gin", t.tsv)],
)
