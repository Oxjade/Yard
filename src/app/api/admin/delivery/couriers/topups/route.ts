import { courierTopupSettingsBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { adminCourierTopups, saveTopupSettings } from "@/server/shipping/courier-topup"

/**
 * GET /api/admin/delivery/couriers/topups (Owner and Finance roles): the automatic courier wallet
 * top-ups from Yard's Bachs balance (docs/SHIPPING.md): on/off, the funding account, today's use
 * against the daily cap and the recent top-ups.
 */
export const GET = route({ auth: "admin", permission: "any_admin", cache: "no-store", rate: { key: "admin.courier.topups", limit: 120, windowSec: 60 } }, async ({ actor }) => adminCourierTopups(actor))

/**
 * PUT /api/admin/delivery/couriers/topups (Owner and Finance; recent re-authentication): saves the
 * confirmed funding account (read back from Bachs by its pd_ id) and/or turns top-ups on or off.
 * Audited.
 */
export const PUT = route(
  { auth: "admin", permission: "any_admin", body: courierTopupSettingsBody, maxBody: 1024, rate: { key: "admin.courier.topups.save", limit: 20, windowSec: 600 } },
  async ({ actor, body, ipHash }) => saveTopupSettings(actor, body, ipHash),
)
