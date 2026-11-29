import { courierTopupDestinationBody } from "@/lib/api/contracts/shipping"
import { route } from "@/server/http/route"
import { resolveTopupDestination } from "@/server/shipping/courier-topup"

/**
 * POST /api/admin/delivery/couriers/topups/destination (Owner and Finance; recent
 * re-authentication): checks the courier wallet's funding account with Bachs (creates the payout
 * destination) and answers the account name Bachs resolved. Nothing is saved: the admin confirms
 * it with PUT /api/admin/delivery/couriers/topups. Audited.
 */
export const POST = route(
  { auth: "admin", permission: "any_admin", body: courierTopupDestinationBody, maxBody: 1024, rate: { key: "admin.courier.topups.destination", limit: 10, windowSec: 600 } },
  async ({ actor, body, ipHash }) => resolveTopupDestination(actor, body, ipHash),
)
