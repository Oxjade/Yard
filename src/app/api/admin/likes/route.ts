import { likesReportQuery } from "@/lib/api/contracts/likes-report"
import { likesReport } from "@/server/activity/likes-report"
import { likesCsv } from "@/server/activity/report"
import { csvResponse } from "@/server/csv"
import { route } from "@/server/http/route"

/**
 * GET /api/admin/likes?days=7|30|90&from=all|web|apps: Control Center › What shoppers like. Counts
 * of people, never who they are. &format=csv downloads the same lists with up to 200 rows for each
 * count. Same permission as Checkout and seller steps.
 */
export const GET = route({ auth: "admin", permission: "audit.view", query: likesReportQuery, rate: { key: "admin.likes", limit: 60, windowSec: 60 } }, async ({ query }) => {
  if (query.format !== "csv") return likesReport(query)
  return csvResponse(likesCsv(await likesReport(query, true)), `yard-likes-${query.days}-days-${query.from}.csv`)
})
