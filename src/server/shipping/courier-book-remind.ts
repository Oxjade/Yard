import "server-only"
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm"
import { dateIn, localHHMM } from "@/lib/shipping/calendar"
import { formatDay } from "@/lib/shipping/format"
import { db, withTx, type Executor, type Tx } from "../db"
import { deliveryEstimates, notifications, orderRefs } from "../db/schema"
import { courierSettings, courierShipments } from "../db/schema/courier"
import { log } from "../log"
import { notify } from "../notify"
import { emailBrandMembersWith } from "../orders/brand-email"
import { queueStudioPush } from "../push/studio"
import { bookNudgeDue, pickupStateFor, type PickupState } from "./courier-book-core"
import { loadBrandShipping } from "./profile"
import { getCourier } from "./providers"

/**
 * Telling a brand to book a courier order's pickup (docs/SHIPPING.md › Booking a pickup safely ›
 * Telling the brand). When the order is paid (orders/checkout.ts): the new-order push says so and
 * `brand_courier_book` ("paid") goes to the members who fulfil orders. When its ship-by date came and
 * no pickup is booked (checkLate, hourly): one Studio notification, push and `brand_courier_book`
 * ("due"). Each once per order: the email by its dedupe key, the reminder by its notification key.
 */

const NUDGE_KEY = (orderId: string) => `courier-book-due:${orderId}`
const studioOrder = (orderId: string) => `/studio/orders/${orderId}`

type CourierOrder = Pick<typeof orderRefs.$inferSelect, "id" | "brandId" | "reference" | "quoted">

/** Paid with a courier rate (orders/checkout.ts stores it in quoted.courier). */
export const isCourierOrder = (o: Pick<CourierOrder, "quoted">) => !!(o.quoted as { courier?: unknown } | null)?.courier

/** The order's ship-by date as promised when it was placed (its first estimate), yyyy-mm-dd. */
async function shipByOf(ex: Executor, orderId: string): Promise<string | null> {
  const [first] = await ex.select({ shipBy: deliveryEstimates.shipBy }).from(deliveryEstimates).where(eq(deliveryEstimates.orderRefId, orderId)).orderBy(asc(deliveryEstimates.computedAt)).limit(1)
  return first?.shipBy ?? null
}

/** Where the rider would collect for the connected courier service, read fresh (not the 30 s cache). */
async function pickupOf(ex: Executor, brandId: string): Promise<PickupState> {
  const provider = getCourier()
  const [row] = await ex.select().from(courierSettings).where(eq(courierSettings.brandId, brandId)).limit(1)
  return pickupStateFor(row ?? null, provider?.id ?? "")
}

/** Queues `brand_courier_book` to the brand's members who fulfil orders (once per order and variant each). */
export async function emailCourierBook(tx: Tx, order: CourierOrder, variant: "paid" | "due", known: { shipBy?: string | null } = {}): Promise<number> {
  const shipBy = known.shipBy !== undefined ? known.shipBy : await shipByOf(tx, order.id)
  const pickup = await pickupOf(tx, order.brandId)
  return emailBrandMembersWith(tx, order.brandId, "orders.fulfil", "brand_courier_book", { reference: order.reference, url: studioOrder(order.id), variant, pickup, ...(shipBy ? { shipBy: formatDay(shipBy) } : {}) }, `brand_courier_book:${variant}:${order.id}`)
}

/**
 * markCheckoutPaid's step for the courier orders it just paid: the "book the pickup" email. In a
 * savepoint and never throws: an email problem must not undo a captured payment.
 */
export async function emailCourierOrdersPaid(tx: Tx, paid: CourierOrder[]): Promise<void> {
  for (const o of paid.filter(isCourierOrder)) {
    try {
      await tx.transaction(async (sp) => {
        await emailCourierBook(sp as unknown as Tx, o, "paid")
      })
    } catch (e) {
      log.error(`[yard] couriers: "book the pickup" email for order ${o.id} failed (the payment stands)`, e)
    }
  }
}

/** The calendar date furthest ahead anywhere (UTC+14): an order whose ship-by date has come in its brand's time zone is never left out. */
const LATEST_ZONE = "Pacific/Kiritimati"

/**
 * checkLate's step: a paid courier order with no live courier shipment (none, failed, or cancelled
 * by the courier) on or after its ship-by date gets one reminder to book, during the day in the
 * brand's time zone (courier-book-core.ts bookNudgeDue). The query itself leaves out orders already
 * reminded and orders whose ship-by date hasn't come anywhere yet, newest first, so old orders a
 * brand never books can't crowd new ones out of the 500 read per run. Returns how many brands were
 * reminded.
 */
export async function remindCourierBookings(now = Date.now()): Promise<number> {
  const d = await db()
  // The order's ship-by date as promised when it was placed (its first estimate), as shipByOf reads it.
  const firstShipBy = sql`(select ${deliveryEstimates.shipBy} from ${deliveryEstimates} where ${deliveryEstimates.orderRefId} = ${orderRefs.id} order by ${deliveryEstimates.computedAt} asc limit 1)`
  const due = await d
    .select({ id: orderRefs.id, brandId: orderRefs.brandId, reference: orderRefs.reference, quoted: orderRefs.quoted, status: orderRefs.status, paid: orderRefs.paid, shipment: courierShipments.status, shipBy: sql<string | null>`(${firstShipBy})::text` })
    .from(orderRefs)
    .leftJoin(courierShipments, eq(courierShipments.orderRefId, orderRefs.id))
    .where(
      and(
        inArray(orderRefs.status, ["paid", "processing"]),
        eq(orderRefs.paid, true),
        eq(orderRefs.source, "browser"),
        sql`jsonb_typeof(${orderRefs.quoted}->'courier') = 'object'`,
        or(isNull(courierShipments.id), inArray(courierShipments.status, ["failed", "cancelled"])),
        sql`${firstShipBy} <= ${dateIn(LATEST_ZONE, now)}::date`,
        sql`not exists (select 1 from ${notifications} where ${notifications.recipientKind} = 'brand' and ${notifications.recipientId} = ${orderRefs.brandId} and ${notifications.eventKey} = 'courier-book-due:' || ${orderRefs.id})`,
      ),
    )
    .orderBy(desc(orderRefs.placedAt))
    .limit(500)
  let reminded = 0
  for (const o of due) {
    const shipBy = o.shipBy
    if (!shipBy) continue
    const tz = (await loadBrandShipping(o.brandId))?.profile.timeZone ?? "Africa/Lagos"
    const hour = Number(localHHMM(now, tz).slice(0, 2))
    if (!bookNudgeDue({ status: o.status, paid: o.paid, courier: isCourierOrder(o), shipment: o.shipment, shipBy, today: dateIn(tz, now), hour })) continue
    const sent = await withTx(async (tx) => {
      // Once per order: the notification row is the marker (notify() itself would update and push again).
      const [orderLock] = await tx.select({ id: orderRefs.id }).from(orderRefs).where(eq(orderRefs.id, o.id)).for("update").limit(1)
      if (!orderLock) return false
      const [already] = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.recipientKind, "brand"), eq(notifications.recipientId, o.brandId), eq(notifications.eventKey, NUDGE_KEY(o.id))))
        .limit(1)
      if (already) return false
      const day = formatDay(shipBy)
      await notify({ kind: "brand", id: o.brandId }, { key: NUDGE_KEY(o.id), template: "delivery.courier_book_due", vars: { reference: o.reference, shipBy: day }, href: studioOrder(o.id) })
      queueStudioPush(o.brandId, "orders", { kind: "studio.order", key: NUDGE_KEY(o.id), title: `Book the courier for order ${o.reference}`, body: `It was due to ship by ${day}. Open the order and tap Book pickup.`, url: studioOrder(o.id), linkId: o.id })
      await emailCourierBook(tx, o, "due", { shipBy })
      return true
    }).catch((e) => {
      log.error(`[yard] couriers: book reminder for order ${o.id} failed`, e)
      return false
    })
    if (sent) reminded++
  }
  return reminded
}
