import { route } from "@/server/http/route"
import { sendMessageAgain } from "@/server/orders"
import { pathId } from "@/server/orders/access"
import { orderActor } from "@/server/orders/core"

/** POST /api/orders/admin/{id}/messages/{messageId} (admin, shipping.resolve): sends that email again. 409 while it is still on its way. Audited. */
export const POST = route({ auth: "admin", permission: "shipping.resolve", rate: { key: "admin.message_resend", limit: 10, windowSec: 60 } }, async ({ actor, params, ipHash }) => ({
  messages: await sendMessageAgain({ orderRefId: pathId(params.id), messageId: pathId(params.messageId), actor: orderActor(actor), ipHash }),
}))
