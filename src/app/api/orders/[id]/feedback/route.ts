import { orderFeedbackBody } from "@/lib/api/contracts/feedback"
import { answerOrder, orderFeedback } from "@/server/feedback"
import { deviceFrom } from "@/server/funnel"
import { route } from "@/server/http/route"
import { pathId } from "@/server/orders/access"

/**
 * GET /api/orders/{id}/feedback (shopper, owner only, else 404) → { items }: each delivered piece
 * with what the shopper said about it. Empty until the order is delivered.
 */
export const GET = route({ auth: "shopper", rate: { key: "orders.feedback", limit: 120, windowSec: 60 } }, async ({ actor, params }) => orderFeedback(actor.userId, pathId(params.id)))

/**
 * PUT /api/orders/{id}/feedback { lineId, answer, about?, note? } → { item }: "How is it?" for one
 * piece, whole each time. Open for 90 days after delivery; an answer can be changed for 30 days
 * after it was first given (then 422). Only Yard sees it: nothing here reaches the brand.
 */
export const PUT = route({ auth: "shopper", body: orderFeedbackBody, maxBody: 4 * 1024, rate: { key: "orders.feedback.save", limit: 30, windowSec: 60, daily: 200 } }, async ({ actor, params, body, req }) =>
  answerOrder(actor.userId, pathId(params.id), body, deviceFrom(req.headers)),
)
