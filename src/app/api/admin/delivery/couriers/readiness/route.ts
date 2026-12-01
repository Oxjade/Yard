import { route } from "@/server/http/route"
import { adminCourierReadiness } from "@/server/shipping/courier-readiness"

/**
 * GET /api/admin/delivery/couriers/readiness (shipping.view): every public brand with its courier
 * readiness (Ready, No pickup address, Address not verified, Ships from outside the provider's
 * area, Couriers off), pickup city, last verified date and last reminder. One database read, no
 * provider calls (docs/SHIPPING.md › Courier readiness).
 */
export const GET = route({ auth: "admin", permission: "shipping.view", rate: { key: "admin.delivery.readiness", limit: 60, windowSec: 60 } }, async () => adminCourierReadiness())
