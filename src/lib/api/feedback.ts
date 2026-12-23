import { api } from "./client"
import {
  adminFeedbackResult,
  feedbackReadResult,
  orderFeedbackResult,
  orderFeedbackSaved,
  type AdminFeedbackResult,
  type FeedbackBody,
  type FeedbackFilter,
  type FeedbackReadResult,
  type OrderFeedbackBody,
  type OrderFeedbackResult,
  type OrderFeedbackSaved,
} from "./contracts/feedback"

/** Typed wrappers over the feedback routes (docs/APP.md › Feedback). */

export const orderFeedbackKey = (orderId: string) => `orders:feedback:${orderId}`
export const getOrderFeedback = (orderId: string) => api<OrderFeedbackResult>(`/api/orders/${encodeURIComponent(orderId)}/feedback`, { schema: orderFeedbackResult })
export const saveOrderFeedback = (orderId: string, body: OrderFeedbackBody) => api<OrderFeedbackSaved>(`/api/orders/${encodeURIComponent(orderId)}/feedback`, { method: "PUT", body, schema: orderFeedbackSaved })

export const sendFeedback = (body: FeedbackBody, as?: "brand") => api<{ ok: true }>("/api/feedback", { query: { as }, body })

/* ---------------- admin */

export const listFeedback = (q: { kind: FeedbackFilter; unread: boolean; cursor?: string }) => api<AdminFeedbackResult>("/api/admin/feedback", { query: { kind: q.kind, unread: q.unread ? "1" : undefined, cursor: q.cursor }, schema: adminFeedbackResult })
export const markFeedbackRead = (ids: string[], read = true) => api<FeedbackReadResult>("/api/admin/feedback/read", { body: { ids, read }, schema: feedbackReadResult })
