/**
 * Yard's courier handling charge in the ledger (YARD_COURIER_HANDLING_MINOR, docs/SHIPPING.md):
 * part of an order's courier shipping that is Yard revenue (platform_courier_handling), not courier
 * money (shipping_collected). Pure (no server-only), so `tsx --test` checks it directly.
 */

/**
 * The part of a shipping refund that is the handling charge: shipping refunds take the courier
 * money (courierShipping − handling) first, then the handling charge.
 */
export function handlingRefundPart(om: { courierShippingMinor: number; courierShippingRefundedMinor: number; courierHandlingMinor?: number }, shippingBackMinor: number) {
  const handling = Math.max(0, Math.min(om.courierHandlingMinor ?? 0, om.courierShippingMinor))
  const courierPart = om.courierShippingMinor - handling
  const before = Math.max(0, om.courierShippingRefundedMinor - courierPart)
  const after = Math.max(0, Math.min(handling, om.courierShippingRefundedMinor + shippingBackMinor - courierPart))
  return Math.max(0, after - before)
}
