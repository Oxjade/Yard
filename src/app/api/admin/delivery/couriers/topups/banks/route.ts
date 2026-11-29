import { route } from "@/server/http/route"
import { adminTopupBanks } from "@/server/shipping/courier-topup"

/** GET /api/admin/delivery/couriers/topups/banks (Owner and Finance roles): the Nigerian banks Bachs pays out to, for the funding account picker. */
export const GET = route({ auth: "admin", permission: "any_admin", rate: { key: "admin.courier.topups.banks", limit: 30, windowSec: 60 } }, async ({ actor }) => adminTopupBanks(actor))
