import { z } from "zod"
import { isoDate } from "./common"
import { bothOrNeither, latitude, longitude, optionalCoords } from "./geo"
import type { CourierReadiness, ShopperPricing } from "../../courier-readiness"
import type { CityDefaultSkip, PickupSource } from "../../city-points"
import { COMPLAINT_KINDS, COMPLAINT_STATUSES, ESTIMATE_BASES, SHIPMENT_SOURCES, SHIPMENT_STATUSES, SHIPPING_SERVICES, ZONE_KINDS } from "./enums"

/**
 * Shipping and delivery contracts (cluster D, §6.5). Every date is a calendar date
 * ('YYYY-MM-DD') and every estimate is an estimate: `guaranteed` is always false in this build
 * (only a future carrier that guarantees dates could return true) and `isEstimate` always true.
 */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Use a date like 2026-11-06." })
const money = z.object({ amount: z.number().int(), currency: z.string().length(3) })
const country = z.string().regex(/^[A-Z]{2}$/, { error: "Use a two-letter country code." })
const currency = z.string().regex(/^[A-Z]{3}$/, { error: "Use a three-letter currency code." })

/**
 * Control characters (NUL above all: Postgres refuses it in text, which would surface as a 500 and
 * put the statement in the server log). Tabs and line breaks stay allowed for multi-line fields.
 */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
const LINE_BREAK = /[\r\n\t]/
/** Every free-text string this contract accepts goes through one of these two (ids through idText). */
const safeText = () => z.string().refine((s) => !CONTROL.test(s), { error: "Remove the hidden characters." })
const safeLine = () => z.string().refine((s) => !CONTROL.test(s) && !LINE_BREAK.test(s), { error: "Remove the hidden characters." })
/** An id-like value (product, variant, brand, row ids): letters, digits, `_` and `-` only. */
const idText = (max = 80) => z.string().min(1).max(max).regex(/^[\w-]+$/, { error: "That id isn't valid." })

export const holidayRefDto = z.object({ date, name: z.string(), country: z.string() })
export type HolidayRefDto = z.infer<typeof holidayRefDto>

export const estimateDto = z.object({
  basis: z.enum([...ESTIMATE_BASES, "quote"]),
  dispatchFrom: date.optional(),
  shipBy: date.optional(),
  arrivalFrom: date.optional(),
  arrivalTo: date.optional(),
  deliveredOn: date.optional(),
  late: z.boolean(),
  holidaysCrossed: z.array(holidayRefDto),
  guaranteed: z.literal(false),
  isEstimate: z.literal(true),
})
export type EstimateDto = z.infer<typeof estimateDto>

export const quoteOptionDto = z.object({
  methodId: z.string(),
  service: z.enum(SHIPPING_SERVICES),
  label: z.string(),
  available: z.boolean(),
  /** Why it isn't available: "Doesn't ship to Japan". */
  reason: z.string().optional(),
  /** In the shopper's currency. */
  price: money,
  /** In the brand's currency (what the brand set). */
  priceBrand: money.optional(),
  free: z.boolean(),
  /** The subtotal (shopper currency) above which this option ships free, from the brand's tiers. */
  freeOver: money.optional(),
  /** Business days in transit. */
  transit: z.tuple([z.number(), z.number()]),
  providerId: z.string(),
  guaranteed: z.literal(false),
  estimate: estimateDto.optional(),
  /** Pickup only: where the parcel is collected. */
  pickup: z.object({ name: z.string(), area: z.string() }).optional(),
  /**
   * What the shopper picks: the service for the brand's own rates, "c:{courier}:{service}" for a live
   * courier rate. Absent from older answers (the service is the key then).
   */
  key: z.string().optional(),
  /** A live courier rate (docs/SHIPPING.md): the courier, its own ETA words and until when the price is held. */
  courier: z.object({ name: z.string(), image: z.string().nullable(), eta: z.string().nullable(), expiresAt: z.string() }).optional(),
  /**
   * Yard's own courier price (docs/SHIPPING.md › When there's no live courier price): no live rate
   * for this address right now, so a flat Yard price by same state / other state; the courier is
   * confirmed when the order ships. A courier option like the others (its key is "c:auto:fallback");
   * no `courier` (none is named yet). Absent otherwise. Added 2026-12: older apps ignore it.
   */
  courierFallback: z.literal(true).optional(),
  /**
   * A courier brand before the address is known (product pages): `price` is a "from" price
   * (YARD_COURIER_FROM, converted), the courier prices delivery at checkout. No `freeOver`.
   * Absent otherwise. Added 2026-12: older apps ignore it.
   */
  priceFrom: z.literal(true).optional(),
})
export type QuoteOptionDto = z.infer<typeof quoteOptionDto>

/** Who ships it and from where (no addresses: the origin city only). */
export const shippingBrandDto = z.object({
  id: z.string(),
  name: z.string(),
  originCity: z.string(),
  originCountry: z.string(),
  timeZone: z.string(),
  cutoffLocal: z.string(),
  /** bit0 = Monday … bit6 = Sunday. */
  workdays: z.number().int(),
})
export type ShippingBrandDto = z.infer<typeof shippingBrandDto>

/* ---------- GET /api/shipping/estimate (milestone 1) ---------- */

export const estimateQuery = z.object({
  product: idText(),
  to: country,
  city: safeLine().trim().max(60).optional(),
  qty: z.coerce.number().int().min(1).max(20).optional(),
  cur: currency.optional(),
  /** An unreleased drop's release (ISO), as this browser's drop clock reads it. Ignored for pieces outside a drop. */
  release: z.string().datetime({ offset: true }).optional(),
})
export type EstimateQuery = z.infer<typeof estimateQuery>

export const estimateResponse = z.object({
  brand: shippingBrandDto,
  /** Business days to pack and hand over: the brand's handling time, or the piece's own when longer. */
  handling: z.tuple([z.number(), z.number()]),
  destination: z.object({ country: z.string(), city: z.string().nullable() }),
  options: z.array(quoteOptionDto),
  /** Every option unavailable (no zone covers the destination, or it's switched off). */
  unavailable: z.boolean(),
  reason: z.string().optional(),
  /**
   * Yard doesn't deliver to this destination at all (YARD_DELIVERY_COUNTRIES): the countries it
   * delivers to. `unavailable` is true and `reason` reads "Yard delivers within Nigeria only for
   * now." Show it as information ("Delivers within Nigeria only for now"), not as a broken brand.
   * Absent for a destination inside the area (a brand's own gap there keeps "Doesn't ship to …").
   */
  outsideDelivery: z.object({ countries: z.array(z.string()) }).optional(),
  /**
   * Today's order cutoff as an instant, when today is a working day at the origin and the cutoff
   * hasn't passed at `computedAt`: before it, an order counts from today. Null otherwise.
   */
  cutoffAt: z.string().nullable(),
  /** The holiday countries the estimate skips (origin and destination), for the footnote. */
  calendarCountries: z.array(z.string()),
  providerKind: z.enum(["manual", "carrier"]),
  computedAt: z.string(),
})
export type EstimateResponse = z.infer<typeof estimateResponse>

/* ---------- POST /api/shipping/quote ---------- */

export const quoteLine = z.object({ productId: idText(), variantId: idText(), qty: z.number().int().min(1).max(20) }).strict()

export const quoteBody = z
  .object({
    to: country,
    city: safeLine().trim().max(60).optional(),
    currency,
    groups: z.array(z.object({ brandId: idText(), lines: z.array(quoteLine).min(1).max(50) }).strict()).min(1).max(20),
    /** The full delivery address (checkout, signed in): live courier rates need it. Ignored otherwise. */
    address: z
      .object({
        name: safeLine().trim().min(1).max(80),
        /** Ignored: the signed-in shopper's account email is used. */
        email: z.string().trim().email().max(200).optional(),
        phone: safeLine().trim().min(6).max(30),
        line1: safeLine().trim().min(1).max(200),
        city: safeLine().trim().min(1).max(80),
        region: safeLine().trim().max(80).optional(),
        postcode: safeLine().trim().max(20).optional(),
        /**
         * The device location, when the shopper filled the address from it ("Use my current
         * location"): sent to the courier with the address so it places it exactly. Both or neither.
         */
        ...optionalCoords,
      })
      .strict()
      .superRefine(bothOrNeither)
      .optional(),
  })
  .strict()
export type QuoteBody = z.infer<typeof quoteBody>

export const quoteGroupDto = z.object({
  brandId: z.string(),
  brand: shippingBrandDto,
  handling: z.tuple([z.number(), z.number()]),
  subtotal: money,
  options: z.array(quoteOptionDto),
  unavailable: z.boolean(),
  reason: z.string().optional(),
  /**
   * Yard doesn't deliver to this destination at all (YARD_DELIVERY_COUNTRIES): the countries it
   * delivers to. `unavailable` is true and `reason` reads "Yard delivers within Nigeria only for
   * now." Show it as information ("Delivers within Nigeria only for now"), not as a broken brand.
   * Absent for a destination inside the area (a brand's own gap there keeps "Doesn't ship to …").
   */
  outsideDelivery: z.object({ countries: z.array(z.string()) }).optional(),
  /** Signed over brand, destination, lines, subtotal and the option prices; expires in 30 minutes. */
  quoteToken: z.string(),
  /** This brand ships with a live courier: its prices appear once the delivery address is in (checkout). */
  courierAtCheckout: z.boolean().optional(),
  /** Its parcel delivery is priced by the courier at checkout (no address yet): show "At checkout", not a number. */
  courierPending: z.boolean().optional(),
  /**
   * Information for the shopper about this brand's courier price, never an error: "Courier price
   * estimated; the courier is confirmed when your order ships." with Yard's own courier price.
   * `reason` stays for what blocks a brand. Added 2026-12: older apps ignore it.
   */
  courierNote: z.string().optional(),
})
export type QuoteGroupDto = z.infer<typeof quoteGroupDto>

export const quoteResponse = z.object({ groups: z.array(quoteGroupDto), computedAt: z.string(), expiresAt: z.string() })
export type QuoteResponse = z.infer<typeof quoteResponse>

/* ---------- GET /api/shipping/holidays ---------- */

export const holidaysQuery = z.object({ country, from: date.optional(), to: date.optional() })
export const holidayDto = holidayRefDto.extend({ kind: z.enum(["public", "carrier"]), estimated: z.boolean() })
export type HolidayDto = z.infer<typeof holidayDto>

/* ---------- POST /api/orders/register ---------- */

/** No ids, references, brand ids or customer ids: the server derives and mints them all (SEC-5). */
export const registerOrderBody = z
  .object({
    idempotencyKey: z.string().min(8).max(80).regex(/^[\w-]+$/, { error: "That key isn't valid." }),
    currency,
    shipTo: z.object({ country, city: safeLine().trim().max(60).optional() }).strict(),
    groups: z.array(z.object({ lines: z.array(quoteLine).min(1).max(50), service: z.enum(SHIPPING_SERVICES), quoteToken: z.string().min(1).max(4000).regex(/^[\w.-]+$/, { error: "That quote isn't valid." }) }).strict()).min(1).max(20),
  })
  .strict()
export type RegisterOrderBody = z.infer<typeof registerOrderBody>

/** The estimate as an order keeps it (matches DeliverySnapshot in lib/data/types). */
export const deliverySnapshotDto = estimateDto.omit({ holidaysCrossed: true, isEstimate: true }).extend({
  service: z.enum(SHIPPING_SERVICES).optional(),
  source: z.enum(["server", "browser"]),
  computedAt: z.string(),
})
export type DeliverySnapshotDto = z.infer<typeof deliverySnapshotDto>

export const registeredOrderDto = z.object({
  id: z.string(),
  reference: z.string(),
  brandId: z.string(),
  service: z.enum(SHIPPING_SERVICES),
  subtotal: z.number().int(),
  shipping: z.number().int(),
  total: z.number().int(),
  delivery: deliverySnapshotDto,
})
export const registerResponse = z.object({ groupId: z.string(), reference: z.string(), customerId: z.string(), placedAt: z.string(), currency: z.string(), orders: z.array(registeredOrderDto), duplicate: z.boolean() })
export type RegisterResponse = z.infer<typeof registerResponse>

/* ---------- Delivery: shopper and Studio ---------- */

export const shipmentEventDto = z.object({
  id: z.string(),
  status: z.enum(SHIPMENT_STATUSES),
  occurredAt: z.string(),
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  locationText: z.string().nullable(),
  note: z.string().nullable(),
  source: z.enum(SHIPMENT_SOURCES),
  /**
   * The brand's note scored like an Inbox message (§5.2). Held: Yard checks it first, so the
   * shopper never receives the text (Studio sees that it's held). Notice: delivered with the
   * "Keep payments on Yard" line above it.
   */
  noteHeld: z.boolean().optional(),
  noteNotice: z.boolean().optional(),
})
export type ShipmentEventDto = z.infer<typeof shipmentEventDto>

export const complaintKindLabels: Record<(typeof COMPLAINT_KINDS)[number], string> = {
  late: "It's late",
  not_received: "Marked delivered, but it hasn't arrived",
  damaged: "It arrived damaged",
  wrong_item: "Wrong item",
  wrong_address: "Going to the wrong address",
  other: "Something else",
}

export const complaintStatusLabels: Record<(typeof COMPLAINT_STATUSES)[number], string> = {
  open: "Sent to the brand",
  waiting_brand: "Waiting for the brand",
  brand_responded: "The brand replied",
  resolved: "Resolved",
  escalated: "With Yard's support team",
}

export const complaintDto = z.object({
  id: z.string(),
  kind: z.enum(COMPLAINT_KINDS),
  details: z.string(),
  status: z.enum(COMPLAINT_STATUSES),
  brandResponse: z.string().nullable(),
  /** As noteHeld / noteNotice on events: the brand's reply was held for Yard's review, or carries the payments notice. */
  responseHeld: z.boolean().optional(),
  responseNotice: z.boolean().optional(),
  resolution: z.string().nullable(),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
})
export type ComplaintDto = z.infer<typeof complaintDto>

export const currentEstimateDto = estimateDto.extend({ providerId: z.string(), reason: z.string().nullable(), computedAt: z.string() })
export type CurrentEstimateDto = z.infer<typeof currentEstimateDto>

export const trackingDistanceDto = z.object({
  /** preparing: paid, not shipped yet · on_the_way: shipped / in transit · out_for_delivery. */
  stage: z.enum(["preparing", "on_the_way", "out_for_delivery"]),
  /** km to the shopper's address, rounded (under 10 km to 0.1, else whole km); null for "in your city" and out for delivery without a parcel position. */
  distanceKm: z.number().nonnegative().nullable(),
  distanceFrom: z.enum(["pickup", "parcel"]).nullable(),
  /** One end is a neighbourhood or city centre (Yard's gazetteer), not the courier's geocoded address: say "about". */
  approximate: z.boolean(),
  /** Same city at city level: show "in your city", not a number. */
  sameCity: z.boolean(),
  /** The courier's words for where the parcel was last reported (distanceFrom "parcel"). */
  parcelLocation: z.string().nullable(),
  /** The website's sentence ("Your order is about 12 km away, at Ada's pickup point"). */
  message: z.string(),
})
export type TrackingDistanceDto = z.infer<typeof trackingDistanceDto>

export const deliveryDto = z.object({
  orderId: z.string(),
  reference: z.string(),
  brand: z.object({ id: z.string(), name: z.string() }),
  service: z.enum(SHIPPING_SERVICES),
  shipTo: z.object({ country: z.string(), city: z.string().nullable() }),
  placedAt: z.string(),
  sample: z.boolean(),
  estimate: currentEstimateDto,
  /** The first estimate the order had, so a change can be shown against it. */
  placedEstimate: currentEstimateDto.nullable(),
  /** The day it shipped (origin calendar), when a shipped event exists. */
  shippedOn: date.nullable(),
  events: z.array(shipmentEventDto),
  complaint: complaintDto.nullable(),
  /**
   * "How far away is your order" (shopper view only; null for the brand, and whenever there's
   * nothing honest to show: not paid, store pickup, delivered, cancelled, or no place for an end).
   * A straight line, never a live position: `distanceFrom` "pickup" is the brand's pickup point,
   * "parcel" where the courier last reported it. Optional so older answers still parse.
   */
  tracking: trackingDistanceDto.nullable().optional(),
})
export type DeliveryDto = z.infer<typeof deliveryDto>

export const shipmentEventBody = z
  .object({
    status: z.enum(SHIPMENT_STATUSES),
    occurredAt: z.string().datetime({ offset: true }).optional(),
    carrier: safeLine().trim().max(60).optional(),
    trackingNumber: safeLine().trim().max(80).optional(),
    note: safeText().trim().max(280).optional(),
  })
  .strict()
export type ShipmentEventBody = z.infer<typeof shipmentEventBody>

export const complaintBody = z
  .object({
    kind: z.enum(COMPLAINT_KINDS),
    details: safeText().trim().max(1000, { error: "Keep it to 1,000 characters." }),
  })
  .strict()
export type ComplaintBody = z.infer<typeof complaintBody>

export const complaintResponseBody = z.object({ message: safeText().trim().min(1, { error: "Write a reply first." }).max(1000, { error: "Keep it to 1,000 characters." }) }).strict()

/* ---------- Studio Shipping & fulfilment ---------- */

const rowId = safeLine().max(80).optional()

export const rateInput = z.object({ id: rowId, minSubtotalMinor: z.number().int().min(0).max(2_000_000_000), amountMinor: z.number().int().min(0).max(2_000_000_000) }).strict()
export const methodInput = z
  .object({
    /** Ignored: the server replaces every row with a fresh id (§2.6). */
    id: rowId,
    service: z.enum(SHIPPING_SERVICES),
    label: safeLine().trim().min(1, { error: "Give it a name." }).max(40),
    enabled: z.boolean(),
    transitMin: z.number().int().min(0).max(60),
    transitMax: z.number().int().min(0).max(60),
    carrierLabel: safeLine().trim().max(40).nullable().optional(),
    rates: z.array(rateInput).min(1, { error: "Add a price." }).max(6),
  })
  .strict()
export const zoneInput = z
  .object({
    id: rowId,
    name: safeLine().trim().min(1, { error: "Name the zone." }).max(40),
    kind: z.enum(ZONE_KINDS),
    countries: z.array(z.string().regex(/^([A-Z]{2}|\*)$/)).min(1, { error: "Choose at least one country." }).max(60),
    enabled: z.boolean(),
    methods: z.array(methodInput).max(3),
  })
  .strict()

export const shippingProfileBody = z
  .object({
    originCountry: country,
    originCity: safeLine().trim().min(1, { error: "Enter the city you ship from." }).max(60),
    handlingMin: z.number().int().min(0).max(30),
    handlingMax: z.number().int().min(0).max(30),
    cutoffLocal: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: "Use a time like 14:00." }),
    workdays: z.number().int().min(1, { error: "Choose at least one day." }).max(127),
    localPickup: z.boolean(),
    pickupLocationId: idText().nullable(),
    zones: z.array(zoneInput).min(1).max(12),
    // isoDate refuses dates that don't exist (2027-02-30), so they're a field error here.
    closures: z.array(z.object({ id: rowId, dateFrom: isoDate, dateTo: isoDate, reason: safeLine().trim().max(80).nullable().optional() }).strict()).max(20),
  })
  .strict()
export type ShippingProfileBody = z.infer<typeof shippingProfileBody>

export const rateDto = z.object({ id: z.string(), minSubtotalMinor: z.number(), amountMinor: z.number() })
export const methodDto = z.object({ id: z.string(), service: z.enum(SHIPPING_SERVICES), label: z.string(), enabled: z.boolean(), transitMin: z.number(), transitMax: z.number(), carrierLabel: z.string().nullable(), rates: z.array(rateDto) })
export const zoneDto = z.object({ id: z.string(), name: z.string(), kind: z.enum(ZONE_KINDS), countries: z.array(z.string()), enabled: z.boolean(), methods: z.array(methodDto) })
export type ZoneDto = z.infer<typeof zoneDto>
export type MethodDto = z.infer<typeof methodDto>

export const pickupOptionDto = z.object({ id: z.string(), name: z.string(), kind: z.string(), area: z.string(), citySlug: z.string() })

export const studioShippingDto = z.object({
  brand: z.object({ id: z.string(), name: z.string(), currency: z.string(), country: z.string() }),
  profile: z.object({
    originCountry: z.string(),
    originCity: z.string(),
    timeZone: z.string(),
    handlingMin: z.number(),
    handlingMax: z.number(),
    cutoffLocal: z.string(),
    workdays: z.number(),
    localPickup: z.boolean(),
    pickupLocationId: z.string().nullable(),
    providerId: z.string(),
    currency: z.string(),
    updatedAt: z.string(),
    /** Null until a brand member saves (the seed values stand until then). */
    updatedBy: z.string().nullable(),
  }),
  zones: z.array(zoneDto),
  closures: z.array(z.object({ id: z.string(), dateFrom: date, dateTo: date, reason: z.string().nullable() })),
  /** The origin country's holidays from today on (read-only here; Yard's team edits them). */
  holidays: z.array(holidayDto),
  /** Destination holidays the preview may need, keyed by country. */
  destinationHolidays: z.record(z.string(), z.array(holidayRefDto)),
  /** This brand's published, approved stores and showrooms. */
  pickupOptions: z.array(pickupOptionDto),
  provider: z.object({ id: z.string(), label: z.string(), kind: z.enum(["manual", "carrier"]) }),
  carriers: z.array(z.object({ id: z.string(), label: z.string(), configured: z.boolean() })),
  /**
   * Where Yard delivers (YARD_DELIVERY_COUNTRIES, default ["NG"], src/lib/delivery-area.ts): Studio
   * lets a zone be switched on only when it prices one of these. Missing (an older server): ["NG"].
   */
  deliveryCountries: z.array(z.string()).optional(),
})
export type StudioShippingDto = z.infer<typeof studioShippingDto>

/** Payloads this feature publishes (imported by contracts/realtime.ts). */
export const shippingRealtimeEvents = {
  "order.estimate": z.object({
    orderId: z.string(),
    estimate: estimateDto,
    /** When the estimate was stored, and the ship date (shipment events only). */
    computedAt: z.string().optional(),
    shippedOn: date.nullable().optional(),
  }),
}

/* ---------- Courier shipping (docs/SHIPPING.md) ---------- */

/** PUT /api/studio/shipping/courier: where couriers collect from, and the default parcel. */
/** A person's first and last name: letters (any script), spaces, apostrophes, hyphens and dots; at least two words. */
/** Who the courier calls and where it collects: shared by Studio's save and the brand's location link. */
const pickupAddressFields = {
    /** Who the rider asks for. Optional: left empty, the brand owner's name (then the brand's) is used. Any text: the server cleans it into the full name couriers want (shipbubble-core courierName). */
    contactName: z.union([z.literal(""), safeLine().trim().max(120)]).optional(),
    phone: safeLine()
      .trim()
      .regex(/^\+?[0-9 ()-]{6,24}$/, { error: "Enter a phone number the courier can call." }),
    /** Optional: left empty, the brand's account email (its owner's) is used. */
    email: z.union([z.literal(""), z.string().trim().email({ error: "Enter an email address." }).max(200)]).optional(),
    address: safeLine().trim().min(5, { error: "Add the street address." }).max(300),
    city: safeLine().trim().min(1, { error: "Add the city." }).max(80),
    state: safeLine().trim().max(80).optional(),
    country: country,
    /** The pickup point from the device's location ("Use my current location"), sent with address validation. Both or neither. */
    ...optionalCoords,
}

export const courierSettingsBody = z
  .object({
    ...pickupAddressFields,
    parcelWeightGrams: z.number().int().min(10, { error: "At least 10 g." }).max(70_000, { error: "At most 70 kg." }),
    parcelLengthCm: z.number().int().min(1).max(300),
    parcelWidthCm: z.number().int().min(1).max(300),
    parcelHeightCm: z.number().int().min(1).max(300),
  })
  .strict()
  .superRefine(bothOrNeither)
export type CourierSettingsBody = z.infer<typeof courierSettingsBody>

export type CourierSettingsDto = {
  /** A courier aggregator is connected on this deployment. */
  available: boolean
  provider: { id: string; label: string; sandbox: boolean } | null
  /** Courier rates are offered only in this currency and from these countries. */
  currency: string
  originCountries: string[]
  settings:
    | (Omit<CourierSettingsBody, "state" | "lat" | "lng"> & {
        state: string
        lat: number | null
        lng: number | null
        verified: boolean
        formattedAddress: string | null
        verifiedAt: string | null
        updatedAt: string
        /** Who set it. "city_default": these are Yard's city pickup point's details, not the brand's (Studio shows them apart). */
        source: PickupSource
        cityPoint: { id: string; city: string; address: string } | null
      })
    | null
  /**
   * What stands between this brand and a rider collecting from its own spot, when something does.
   * Its shoppers may already get courier prices (`pricing`).
   */
  blocker: string | null
  /** The same, as a state (lib/courier-readiness.ts): "ready" when shoppers get live courier prices from the brand's own verified address. */
  readiness?: CourierReadiness
  /**
   * How checkout prices this brand's shoppers (lib/courier-readiness.ts shopperPricing): "live" from
   * its verified address or Yard's city point, "stand_in" from Yard's point in its state or Yard's
   * own courier price (no verified address of its own yet), "own_rates" its own Standard/Express.
   */
  pricing?: ShopperPricing
  /** After a save: something the brand should know (the address was saved but couldn't be verified yet). */
  notice?: string | null
}

/** GET /api/studio/orders/{id}/courier: the courier side of one order. */
export type StudioCourierDto = {
  /** The shopper paid a live courier rate on this order. */
  courierOrder: boolean
  choice: { name: string; amountMinor: number; currency: string; eta: string | null } | null
  /** Why "Book pickup" isn't offered (null when it is, or once booked). */
  refusal: string | null
  /**
   * What fixes the refusal, when the brand can fix it itself: no verified pickup address of its own
   * yet → { label: "Add pickup address", href: "/studio/shipping#courier-pickup" }. Booking is refused
   * (422 `fields.pickupAddress` "missing" or "unverified") until it has one.
   */
  refusalAction?: { label: string; href: string } | null
  /** A status line to show instead of the booking button (Yard arranging the courier payment: the pickup books itself). */
  notice?: string | null
  /**
   * The brand ships from Yard's city pickup point, not its own spot: the courier collects there, so
   * Studio shows the address and asks before booking. "Book pickup" sends `version` back as
   * `cityPoint`; without it (or with a stale one) the booking is refused (409).
   */
  pickupFrom?: { city: string; address: string; version: string } | null
  shipment: {
    id: string
    status: string
    courierName: string | null
    trackingCode: string | null
    trackingUrl: string | null
    labelUrl: string | null
    /** Yard's printable label for the parcel (always there once booked). */
    printUrl: string
    collectedMinor: number
    costMinor: number | null
    priceDiffMinor: number
    requoted: boolean
    currency: string
    error: string | null
    bookedAt: string | null
  } | null
}

/** POST /api/studio/orders/{id}/courier/book. `cityPoint`: the confirmed StudioCourierDto.pickupFrom.version, required while the brand ships from Yard's city point. */
export const bookPickupBody = z.object({ cityPoint: z.string().max(80).optional() }).strict()
export type BookPickupBody = z.infer<typeof bookPickupBody>

/** GET /api/admin/delivery/couriers: Admin › Delivery › Couriers. */
export type AdminCouriersDto = {
  provider: { id: string; label: string; sandbox: boolean } | null
  /** The provider's prepaid wallet, read-only (null when couriers are off). */
  wallet: { amountMinor: number; currency: string; low: boolean; lowAtMinor: number; readAt: string } | { error: string } | null
  absorbCapMinor: number
  /** Ledger, per currency: what shoppers paid for courier rates vs what the courier wallet spent. */
  totals: { currency: string; collectedMinor: number; spentMinor: number }[]
  counts: Record<string, number>
  shipments: {
    id: string
    orderId: string
    reference: string
    brand: string
    status: string
    courierName: string | null
    trackingCode: string | null
    trackingUrl: string | null
    labelUrl: string | null
    currency: string
    collectedMinor: number
    costMinor: number | null
    priceDiffMinor: number
    requoted: boolean
    overCap: boolean
    error: string | null
    bookedAt: string | null
    updatedAt: string
  }[]
  failures: { id: string; kind: string; detail: string | null; orderId: string | null; at: string }[]
}

/* ---------- Courier wallet top-ups (Admin › Delivery, Owner and Finance roles) ---------- */

/** GET /api/admin/delivery/couriers/topups: the automatic per-order top-ups of the courier wallet from Yard's Bachs balance. */
export type AdminCourierTopupsDto = {
  /** Bachs takes payments here and the courier service reports its wallet: top-ups can run. */
  available: boolean
  unavailableReason: string | null
  enabled: boolean
  /** The courier wallet's funding account, as Bachs resolved it (never the full number). */
  destination: { bankName: string | null; accountLast4: string | null; accountName: string | null } | null
  currency: "NGN"
  dailyMaxMinor: number
  todayUsedMinor: number
  /** Bachs' payout fee per top-up, charged on top from Yard's balance. */
  feeMinor: number
  /** Yard's courier handling charge on each live courier price (pays the fee). */
  handlingMinor: number
  absorbCapMinor: number
  updatedAt: string | null
  topups: {
    id: string
    reference: string
    orderId: string
    orderReference: string
    brand: string
    amountMinor: number
    feeMinor: number
    currency: string
    status: string
    shipmentStatus: string
    payoutId: string | null
    failureReason: string | null
    createdAt: string
    completedAt: string | null
  }[]
}

/** GET /api/admin/delivery/couriers/topups/banks: the Nigerian banks Bachs pays out to. */
export type CourierTopupBanksDto = { banks: { name: string; code: string }[] }

/** POST /api/admin/delivery/couriers/topups/destination: checks a funding account with Bachs (nothing is saved yet). */
export const courierTopupDestinationBody = z
  .object({
    bankCode: z.string().trim().min(1).max(40),
    accountNumber: z
      .string()
      .trim()
      .regex(/^\d{10}$/, { error: "Enter the 10-digit account number." }),
  })
  .strict()
export type CourierTopupDestinationBody = z.infer<typeof courierTopupDestinationBody>
export type CourierTopupDestinationDto = { destinationId: string; accountName: string | null; bankName: string | null; accountLast4: string | null; usable: boolean }

/** PUT /api/admin/delivery/couriers/topups: saves the confirmed funding account and/or turns top-ups on or off. */
export const courierTopupSettingsBody = z
  .object({
    enabled: z.boolean().optional(),
    destinationId: z
      .string()
      .regex(/^pd_[\w-]{1,80}$/)
      .optional(),
  })
  .strict()
  .refine((b) => b.enabled !== undefined || b.destinationId !== undefined, { error: "Nothing to save." })
export type CourierTopupSettingsBody = z.infer<typeof courierTopupSettingsBody>

/* ---------- Courier readiness (Admin › Delivery, docs/SHIPPING.md › Courier readiness) ---------- */

/** GET /api/admin/delivery/couriers/readiness: every public brand and whether its shoppers get live courier prices. */
export type AdminCourierReadinessDto = {
  provider: { id: string; label: string; sandbox: boolean } | null
  originCountries: string[]
  brands: CourierReadinessRowDto[]
}

export type CourierReadinessRowDto = {
  id: string
  name: string
  handle: string
  /** The brand's own city (its profile), and the pickup address's city when one is saved. */
  city: string
  pickupCity: string | null
  founding: boolean
  claimStatus: "none" | "unclaimed" | "claimed"
  status: CourierReadiness
  verifiedAt: string | null
  /** When Yard last emailed the brand about it (a reminder or a location link, the last 30 days), else null. One a day per brand. */
  remindedAt: string | null
  /**
   * How many people a location link email would reach: the owners and admins of a brand with an
   * owner; the claim-link address (and pickup contact email) of a founding brand nobody has claimed.
   */
  contacts: number
  /**
   * The brand ships from a country the courier service collects in (or has no shipping settings yet).
   * False: no pickup address can make it ready, so no location link is offered.
   */
  shipsFromArea: boolean
  /** The brand's latest location link, while Yard still keeps it (a day past use or expiry), else null. */
  link: PickupLinkStateDto | null
  /** Who set the saved pickup address (null: none saved). */
  pickupSource: PickupSource | null
  /** The city point the brand ships from ("city_default"), else null. */
  cityPoint: { id: string; city: string; address: string } | null
  /** The verified city point "Use … pickup point" would apply (only while the brand has no pickup address), else null. */
  cityMatch: { id: string; city: string } | null
}

/** POST /api/admin/delivery/couriers/readiness/{brandId}/remind {} → the reminder sent. */
export const remindPickupBody = z.object({}).strict()
export type CourierPickupRemindDto = { remindedAt: string; emailed: number }

/* ---------- Location links (docs/SHIPPING.md › Courier readiness › Location link) ---------- */

/** The brand's latest location link, as Admin shows it ("Link sent 2 Dec to 2 people · expires 9 Dec"). */
export type PickupLinkStateDto = {
  /** "email": Yard emailed it; "copy": an admin copied it to send another way (WhatsApp). */
  via: "email" | "copy"
  at: string
  /** People it was emailed to (0 for a copied link). */
  emailed: number
  expiresAt: string
  /** "active": still works; "used": the brand saved its address with it; "expired": expired or replaced by a newer link. */
  state: "active" | "used" | "expired"
  usedAt: string | null
}

/** POST /api/admin/delivery/couriers/readiness/{brandId}/link { via } → the new link. Any earlier link of the brand stops working. */
export const pickupLinkBody = z.object({ via: z.enum(["email", "copy"]) }).strict()
export type PickupLinkBody = z.infer<typeof pickupLinkBody>
export type PickupLinkSentDto = {
  via: "email" | "copy"
  at: string
  emailed: number
  expiresAt: string
  /** "copy" only: the link itself, shown once (only its hash is stored). */
  url?: string
}

/** POST /api/admin/delivery/couriers/readiness/links {} → one email per not-ready brand with an email on file, cooldowns respected. */
export const pickupLinksBulkBody = z.object({}).strict()
export type PickupLinksBulkDto = {
  /** Brands emailed a link now, and how many people in all. */
  sent: number
  emailed: number
  /** Not-ready brands left out, by reason. */
  skipped: { cooldown: number; noEmail: number; notAllowed: number; failed: number }
}

/** The /pickup/{token} link's own token: 32 random bytes, base64url. */
const pickupToken = z.string().regex(/^[\w-]{40,64}$/, { error: "This link isn't complete. Open the whole link from Yard's email again." })

/** POST /api/pickup/reverse { token, lat, lng }: "Use my current location" on the location-link page. */
export const pickupReverseBody = z.object({ token: pickupToken, lat: latitude, lng: longitude }).strict().superRefine(bothOrNeither)

/** POST /api/pickup/save { token, ...address }: the brand saves its pickup address from the link. The parcel stays as saved (or Yard's default). */
export const pickupLinkSaveBody = z
  .object({ token: pickupToken, ...pickupAddressFields })
  .strict()
  .superRefine(bothOrNeither)
export type PickupLinkSaveBody = z.infer<typeof pickupLinkSaveBody>

/** What /pickup/{token} shows: the link's state, and while it works the brand's name and its own saved pickup details. */
export type PickupLinkViewDto =
  | { state: "invalid" | "expired" | "used"; brand: string | null }
  | {
      state: "ok"
      brand: string
      expiresAt: string
      /** The courier service's name, or null when none is connected (the address is saved, checked later). */
      provider: string | null
      country: string
      originCountries: string[]
      prefill: { contactName: string; phone: string; email: string; address: string; city: string; state: string }
      /** The brand ships from Yard's city pickup point until it saves here (the page says so). */
      cityPoint?: { city: string; address: string } | null
    }

export type PickupLinkSavedDto = {
  brand: string
  /** The link was used up: the address is saved (and verified, when a courier service is connected). */
  done: boolean
  verified: boolean
  /** Shoppers now get live courier prices for this brand. */
  ready: boolean
  /** Saved but not verified yet (the courier service didn't answer): the link still works, try again shortly. */
  notice: string | null
}

/* ---------- City pickup points (Admin › Delivery, docs/SHIPPING.md › City pickup points) ---------- */

/** One of Yard's city pickup points, as Admin shows it. `brands`: how many brands ship from it now. */
export type CityPointDto = {
  id: string
  city: string
  citySlug: string
  country: string
  contactName: string
  phone: string
  email: string
  address: string
  state: string
  lat: number | null
  lng: number | null
  verified: boolean
  formattedAddress: string | null
  verifiedAt: string | null
  updatedAt: string
  brands: number
}

/** GET /api/admin/delivery/couriers/city-points (shipping.view). */
export type AdminCityPointsDto = {
  provider: { id: string; label: string; sandbox: boolean } | null
  originCountries: string[]
  points: CityPointDto[]
  /** Brands with no pickup address that "Use city pickup points" would set up now, per point. */
  pending: { pointId: string; city: string; brands: number }[]
  /** Brands with no pickup address and no verified point for their city (left as they are). */
  unmatched: number
}

/**
 * POST /api/admin/delivery/couriers/city-points (new) and PUT …/{id} (brands.founding): a city's
 * pickup point. `city` is any city in the courier area; one point per city. The address is checked
 * with the courier service like a brand's (a refusal is a 400 on `address`; the service down saves
 * it unverified with a notice, and no brand is put on it until it's verified).
 */
export const cityPointBody = z
  .object({ ...pickupAddressFields })
  .strict()
  .superRefine(bothOrNeither)
export type CityPointBody = z.infer<typeof cityPointBody>
/** `moved`: brands already on this point whose pickup address followed the change. */
export type CityPointSavedDto = { point: CityPointDto; notice: string | null; moved: number }

/** POST /api/admin/delivery/couriers/city-points/apply {} (brands.founding): put every brand with no pickup address on its city's point. */
export const cityPointsApplyBody = z.object({}).strict()
export type CityPointsAppliedDto = {
  /** Brands put on a city point now, and how many people were emailed. */
  applied: number
  emailed: number
  perCity: { city: string; brands: number }[]
  /** Brands left as they were, by reason; `noEmail`: applied, but nobody to email. */
  skipped: Partial<Record<CityDefaultSkip | "failed", number>>
  noEmail: number
}

/** POST /api/admin/delivery/couriers/readiness/{brandId}/city-point {} (brands.founding): one brand. */
export const cityPointApplyOneBody = z.object({}).strict()
export type CityPointAppliedDto = { city: string; address: string; emailed: number }
