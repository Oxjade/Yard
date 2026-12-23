import { adminFeedbackQuery } from "@/lib/api/contracts/feedback"
import { csvResponse } from "@/server/csv"
import { feedbackCsv, listFeedback } from "@/server/feedback"
import { route } from "@/server/http/route"

/**
 * GET /api/admin/feedback?kind=all|order|idea|problem|praise&unread=1&cursor= → { items, nextCursor,
 * unread }: Control Center › Feedback, newest first. &format=csv downloads the newest 5,000 rows of
 * the same filter. Same permission as Admin › Support, which already shows names and emails.
 */
export const GET = route({ auth: "admin", permission: "support.manage", query: adminFeedbackQuery, rate: { key: "admin.feedback", limit: 120, windowSec: 60 } }, async ({ query }) => {
  if (query.format !== "csv") return listFeedback(query)
  return csvResponse(await feedbackCsv(query), `yard-feedback-${new Date().toISOString().slice(0, 10)}.csv`)
})
