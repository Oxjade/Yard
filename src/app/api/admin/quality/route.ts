import { qualityReportQuery } from "@/lib/api/contracts/quality"
import { csvResponse } from "@/server/csv"
import { route } from "@/server/http/route"
import { qualityCsv, qualityReport } from "@/server/quality"

/**
 * GET /api/admin/quality?days=1|7|30&from=all|web|iphone_app|android_app: Control Center ›
 * Experience. How many visits went well, the problems people hit and a score per screen; counts of
 * people, never who they are. &format=csv downloads the problems and the screens as one table. Same
 * permission as What shoppers like.
 */
export const GET = route({ auth: "admin", permission: "audit.view", query: qualityReportQuery, rate: { key: "admin.quality", limit: 60, windowSec: 60 } }, async ({ query }) => {
  if (query.format !== "csv") return qualityReport(query)
  return csvResponse(qualityCsv(await qualityReport(query, true)), `yard-experience-${query.days}-days-${query.from}.csv`)
})
