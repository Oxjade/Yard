import { bigint, boolean, check, date, doublePrecision, index, integer, jsonb, pgTable, smallint, text, uniqueIndex } from "drizzle-orm/pg-core"
import { brands } from "./brands"
import { oneOf, raw, tz } from "./columns"
import { orderRefs } from "./orders"

/**
 * Courier aggregator shipping (docs/SHIPPING.md): a brand's pickup address and parcel defaults,
 * cached live rate quotes, booked courier shipments and the provider event log.
 *
 * Plain Node (no server-only, no @/ aliases): drizzle-kit and `tsx --test` load this file.
 * Money is integer minor units plus an ISO currency code.
 */

export const COURIER_PROVIDERS = ["shipbubble", "topship", "mock"] as const
/** `funding`: Yard is topping up its courier wallet for this pickup (courier_topups); it books itself once the wallet covers it. */
export const COURIER_SHIPMENT_STATES = ["booking", "booked", "in_transit", "delivered", "cancelled", "failed", "needs_review", "funding"] as const
/**
 * A courier wallet top-up (courier_topups.status): `creating` (row written, the Bachs payout not
 * confirmed yet), `unknown` (the payout call may have reached Bachs: reconciled by reference before
 * anything is sent again), `pending` / `processing` (Bachs has it), `completed`, `failed`,
 * `needs_review` (Bachs couldn't confirm it after the retries: a person checks).
 */
export const COURIER_TOPUP_STATES = ["creating", "unknown", "pending", "processing", "completed", "failed", "needs_review"] as const
export const COURIER_EVENT_KINDS = ["webhook", "quote_failed", "book_failed", "track_failed", "wallet_failed", "price_over_cap", "wallet_low", "unmatched", "topup_failed"] as const

/**
 * Who set a brand's pickup address (courier_settings.source): `brand` (Studio), `yard` (Admin, for
 * a founding brand nobody has claimed), `link` (the brand's one-time location link) or
 * `city_default` (a copy of Yard's pickup point for the brand's city, courier_city_points; never
 * written over a brand-set or Yard-set address, and replaced the moment the brand saves its own).
 */
export const PICKUP_SOURCES = ["brand", "yard", "link", "city_default"] as const

/**
 * Yard's pickup point per city (Admin › Delivery › City pickup points, docs/SHIPPING.md › City
 * pickup points): an address Yard runs (a postal or courier office) that brands in that city ship
 * from until they share their own spot, so their shoppers get live courier prices at once. Checked
 * with the courier service's address validation like any pickup address. `city_slug` is the
 * matching key (lib/city-points.ts cityKey: "Ikeja" and "Lagos" both read lagos). Typed in by an
 * admin; no address is built in.
 */
export const courierCityPoints = pgTable(
  "courier_city_points",
  {
    id: text("id").primaryKey(),
    citySlug: text("city_slug").notNull(),
    /** The city as shown ("Lagos"). */
    city: text("city").notNull(),
    contactName: text("contact_name").notNull(),
    phone: text("phone").notNull(),
    email: text("email").notNull(),
    address: text("address").notNull(),
    state: text("state").notNull().default(""),
    country: text("country").notNull().default("NG"),
    provider: text("provider"),
    providerAddressCode: text("provider_address_code"),
    formattedAddress: text("formatted_address"),
    verifiedAt: tz("verified_at"),
    pickupLat: doublePrecision("pickup_lat"),
    pickupLng: doublePrecision("pickup_lng"),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("courier_city_points_city_ux").on(t.country, t.citySlug),
    check("courier_city_points_slug_ck", raw("city_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'")),
    check("courier_city_points_country_ck", raw("country ~ '^[A-Z]{2}$'")),
    check("courier_city_points_coords_ck", raw("(pickup_lat is null) = (pickup_lng is null) and (pickup_lat is null or (pickup_lat between -90 and 90 and pickup_lng between -180 and 180))")),
    check("courier_city_points_len_ck", raw("length(city) between 1 and 80 and length(address) between 5 and 300 and length(contact_name) between 1 and 120 and length(phone) between 6 and 30 and length(email) between 3 and 200")),
  ],
)

/** One row per brand: where couriers collect from, and the parcel used when a product has no weight. */
export const courierSettings = pgTable(
  "courier_settings",
  {
    brandId: text("brand_id")
      .primaryKey()
      .references(() => brands.id),
    contactName: text("contact_name").notNull(),
    phone: text("phone").notNull(),
    email: text("email").notNull(),
    /** One line, as the provider's address validation takes it ("12 Bode Thomas St, Surulere"). */
    address: text("address").notNull(),
    city: text("city").notNull(),
    state: text("state").notNull().default(""),
    country: text("country").notNull().default("NG"),
    /** The provider that validated the address and its code for it (Shipbubble: address_code). */
    provider: text("provider"),
    providerAddressCode: text("provider_address_code"),
    formattedAddress: text("formatted_address"),
    verifiedAt: tz("verified_at"),
    /** Where the provider's validation geocoded the pickup address (null when it didn't say): "how far away is your order". */
    pickupLat: doublePrecision("pickup_lat"),
    pickupLng: doublePrecision("pickup_lng"),
    /** Packed weight per piece for products with no weight of their own, and the box size. */
    parcelWeightGrams: integer("parcel_weight_grams").notNull().default(500),
    parcelLengthCm: smallint("parcel_length_cm").notNull().default(30),
    parcelWidthCm: smallint("parcel_width_cm").notNull().default(25),
    parcelHeightCm: smallint("parcel_height_cm").notNull().default(10),
    updatedBy: text("updated_by"),
    updatedAt: tz("updated_at").notNull().defaultNow(),
    /** Who set it (PICKUP_SOURCES). `city_default`: a copy of Yard's city pickup point `city_point_id`. */
    source: text("source").notNull().default("brand"),
    cityPointId: text("city_point_id").references(() => courierCityPoints.id),
  },
  (t) => [
    index("courier_settings_city_point_ix").on(t.cityPointId).where(raw("city_point_id is not null")),
    oneOf("courier_settings_source_ck", "source", PICKUP_SOURCES),
    check("courier_settings_city_point_ck", raw("(source = 'city_default') = (city_point_id is not null)")),
    check("courier_settings_weight_ck", raw("parcel_weight_grams between 10 and 70000")),
    check("courier_settings_dims_ck", raw("parcel_length_cm between 1 and 300 and parcel_width_cm between 1 and 300 and parcel_height_cm between 1 and 300")),
    check("courier_settings_country_ck", raw("country ~ '^[A-Z]{2}$'")),
    check("courier_settings_coords_ck", raw("(pickup_lat is null) = (pickup_lng is null) and (pickup_lat is null or (pickup_lat between -90 and 90 and pickup_lng between -180 and 180))")),
    check("courier_settings_len_ck", raw("length(address) between 5 and 300 and length(contact_name) between 1 and 120 and length(phone) between 6 and 30 and length(email) between 3 and 200")),
  ],
)

/**
 * A live rate request (one per brand group, destination and parcel), kept so the price the shopper
 * saw is the price checkout charges while it is fresh (`expires_at`), and so booking can reuse the
 * provider's request token. `options` holds the provider's couriers as Yard parsed them.
 */
export const courierQuotes = pgTable(
  "courier_quotes",
  {
    id: text("id").primaryKey(),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    provider: text("provider").notNull(),
    cacheKey: text("cache_key").notNull(),
    requestToken: text("request_token").notNull(),
    currency: text("currency").notNull(),
    options: jsonb("options").notNull(),
    /** Where the provider's validation geocoded the shopper's address for this request (null when it didn't say). */
    receiverLat: doublePrecision("receiver_lat"),
    receiverLng: doublePrecision("receiver_lng"),
    /** The pickup date the rates were asked for (yyyy-mm-dd, Lagos). */
    pickupDate: date("pickup_date", { mode: "string" }),
    /** Until when checkout charges these prices. */
    expiresAt: tz("expires_at").notNull(),
    /** Until when the provider honours the request token (Shipbubble: 7 days). */
    tokenExpiresAt: tz("token_expires_at").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("courier_quotes_key_ix").on(t.cacheKey, t.expiresAt),
    index("courier_quotes_created_ix").on(t.createdAt),
    oneOf("courier_quotes_provider_ck", "provider", COURIER_PROVIDERS),
    check("courier_quotes_coords_ck", raw("(receiver_lat is null) = (receiver_lng is null) and (receiver_lat is null or (receiver_lat between -90 and 90 and receiver_lng between -180 and 180))")),
  ],
)

/** One courier booking per order. The unique order row is what makes "Book pickup" idempotent. */
export const courierShipments = pgTable(
  "courier_shipments",
  {
    id: text("id").primaryKey(),
    orderRefId: text("order_ref_id")
      .notNull()
      .references(() => orderRefs.id),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    provider: text("provider").notNull(),
    status: text("status").notNull().default("booking"),
    /** The provider's id for the shipment (Shipbubble: order_id). */
    providerOrderId: text("provider_order_id"),
    courierId: text("courier_id"),
    serviceCode: text("service_code"),
    courierName: text("courier_name"),
    trackingCode: text("tracking_code"),
    trackingUrl: text("tracking_url"),
    /** A printable waybill / label from the provider, when it gives one. */
    labelUrl: text("label_url"),
    currency: text("currency").notNull(),
    /** What the shopper paid for this courier rate. */
    collectedMinor: bigint("collected_minor", { mode: "number" }).notNull(),
    /** What the booking cost Yard's courier wallet (null until booked). */
    costMinor: bigint("cost_minor", { mode: "number" }),
    /** cost − collected when a re-quote changed the price (Yard absorbs it). */
    priceDiffMinor: bigint("price_diff_minor", { mode: "number" }).notNull().default(0),
    requoted: boolean("requoted").notNull().default(false),
    overCap: boolean("over_cap").notNull().default(false),
    providerStatus: text("provider_status"),
    /**
     * Where the courier last reported the parcel (tracking/webhook): its words, and a point for
     * them: the provider's own coordinates (`parcel_precise`), else the city its words name, from
     * Yard's gazetteer (approximate). Null until a report places it.
     */
    parcelLocation: text("parcel_location"),
    parcelLat: doublePrecision("parcel_lat"),
    parcelLng: doublePrecision("parcel_lng"),
    parcelPrecise: boolean("parcel_precise").notNull().default(false),
    parcelSeenAt: tz("parcel_seen_at"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    bookedBy: text("booked_by"),
    bookedAt: tz("booked_at"),
    lastEventAt: tz("last_event_at"),
    lastSyncedAt: tz("last_synced_at"),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("courier_shipments_order_ux").on(t.orderRefId),
    uniqueIndex("courier_shipments_provider_order_ux").on(t.provider, t.providerOrderId).where(raw("provider_order_id is not null")),
    index("courier_shipments_status_ix").on(t.status, t.updatedAt),
    index("courier_shipments_brand_ix").on(t.brandId, t.createdAt),
    oneOf("courier_shipments_provider_ck", "provider", COURIER_PROVIDERS),
    oneOf("courier_shipments_status_ck", "status", COURIER_SHIPMENT_STATES),
    check("courier_shipments_amounts_ck", raw("collected_minor >= 0 and (cost_minor is null or cost_minor >= 0)")),
    check("courier_shipments_parcel_ck", raw("(parcel_lat is null) = (parcel_lng is null) and (parcel_lat is null or (parcel_lat between -90 and 90 and parcel_lng between -180 and 180)) and (parcel_location is null or length(parcel_location) <= 120)")),
    check("courier_shipments_error_len_ck", raw("error is null or length(error) <= 300")),
  ],
)

/**
 * The provider log Admin › Delivery reads: every webhook (deduplicated by `event_key`), failed
 * quotes and bookings, re-quotes over the cap and low-wallet alerts. `detail` is Yard's own
 * wording or the provider's short message, never a whole payload.
 */
export const courierEvents = pgTable(
  "courier_events",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(),
    kind: text("kind").notNull(),
    eventKey: text("event_key"),
    orderRefId: text("order_ref_id"),
    shipmentId: text("shipment_id"),
    status: text("status"),
    detail: text("detail"),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("courier_events_key_ux").on(t.eventKey).where(raw("event_key is not null")),
    index("courier_events_kind_ix").on(t.kind, t.createdAt),
    index("courier_events_created_ix").on(t.createdAt),
    oneOf("courier_events_kind_ck", "kind", COURIER_EVENT_KINDS),
    check("courier_events_detail_len_ck", raw("detail is null or length(detail) <= 500")),
  ],
)

/**
 * Automatic courier wallet top-ups (docs/SHIPPING.md › Courier wallet top-ups): one row. Off until
 * an Owner or Finance admin turns it on. The Bachs payout destination is Shipbubble's funding bank
 * account; only Bachs' id for it (pd_…) and what an admin needs to recognise it are kept (bank
 * name, the account number's last 4 digits, the account name Bachs resolved), never the full number.
 */
export const courierTopupSettings = pgTable(
  "courier_topup_settings",
  {
    id: text("id").primaryKey(),
    enabled: boolean("enabled").notNull().default(false),
    destinationId: text("destination_id"),
    bankCode: text("bank_code"),
    bankName: text("bank_name"),
    accountLast4: text("account_last4"),
    accountName: text("account_name"),
    updatedBy: text("updated_by"),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  () => [
    check("courier_topup_settings_id_ck", raw("id = 'default'")),
    check("courier_topup_settings_last4_ck", raw("account_last4 is null or account_last4 ~ '^[0-9]{4}$'")),
    check("courier_topup_settings_enabled_ck", raw("not enabled or destination_id is not null")),
  ],
)

/**
 * One Bachs payout from Yard's Bachs balance to the courier wallet's funding account, for one
 * courier shipment: exactly the courier money collected on that order, never more (across every
 * attempt for the shipment). `reference` (also the Idempotency-Key) is derived from the shipment
 * id and the attempt number, so a retry after a timeout is the same payout at Bachs.
 */
export const courierTopups = pgTable(
  "courier_topups",
  {
    id: text("id").primaryKey(),
    shipmentId: text("shipment_id")
      .notNull()
      .references(() => courierShipments.id),
    orderRefId: text("order_ref_id")
      .notNull()
      .references(() => orderRefs.id),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    attempt: integer("attempt").notNull(),
    currency: text("currency").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    /** The Bachs payout fee: the documented ₦50 until Bachs reports its own figure. */
    feeMinor: bigint("fee_minor", { mode: "number" }).notNull(),
    reference: text("reference").notNull(),
    destinationId: text("destination_id").notNull(),
    payoutId: text("payout_id"),
    status: text("status").notNull().default("creating"),
    providerStatus: text("provider_status"),
    failureReason: text("failure_reason"),
    /** How many times the payout request was sent (a timeout leaves the outcome unknown). */
    sendAttempts: integer("send_attempts").notNull().default(0),
    /** The Lagos day it counts against (YARD_COURIER_TOPUP_DAILY_MAX_MINOR). */
    day: date("day", { mode: "string" }).notNull(),
    createdBy: text("created_by"),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
    sentAt: tz("sent_at"),
    completedAt: tz("completed_at"),
    failedAt: tz("failed_at"),
    lastCheckedAt: tz("last_checked_at"),
  },
  (t) => [
    uniqueIndex("courier_topups_reference_ux").on(t.reference),
    uniqueIndex("courier_topups_shipment_attempt_ux").on(t.shipmentId, t.attempt),
    index("courier_topups_status_ix").on(t.status, t.updatedAt),
    index("courier_topups_day_ix").on(t.day),
    index("courier_topups_created_ix").on(t.createdAt),
    oneOf("courier_topups_status_ck", "status", COURIER_TOPUP_STATES),
    check("courier_topups_amounts_ck", raw("amount_minor > 0 and fee_minor >= 0 and attempt >= 1 and send_attempts >= 0")),
    check("courier_topups_reference_ck", raw("reference ~ '^[A-Za-z0-9._-]{1,100}$'")),
    check("courier_topups_reason_len_ck", raw("failure_reason is null or length(failure_reason) <= 300")),
  ],
)
