import { route } from "@/server/http/route"
import { orderMessages } from "@/server/orders"
import { pathId } from "@/server/orders/access"

/** GET /api/orders/admin/{id}/messages (admin, shipping.view): the emails about this order, to the buyer and the shop, addresses masked. */
export const GET = route({ auth: "admin", permission: "shipping.view", rate: { key: "admin.order", limit: 240, windowSec: 60 } }, async ({ params }) => ({ messages: await orderMessages(pathId(params.id)) }))
