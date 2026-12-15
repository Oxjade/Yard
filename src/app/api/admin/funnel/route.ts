import { funnelQuery } from "@/lib/api/contracts/funnel"
import { funnelCsv, funnelReport } from "@/server/funnel"
import { route } from "@/server/http/route"

/**
 * GET /api/admin/funnel?month=YYYY-MM: checkout and seller-setup steps, errors and the month's
 * payments (Control Center › Checkout and seller steps). &format=csv downloads the same rows as a
 * CSV, one file a month, for reading in a spreadsheet or handing to an AI. Same permission as
 * Traffic by country.
 */
export const GET = route({ rate: { key: "admin.funnel", limit: 60, windowSec: 60 }, auth: "admin", permission: "audit.view", query: funnelQuery, cache: "no-store" }, async ({ query }) => {
  const report = await funnelReport(query.month)
  if (query.format !== "csv") return report
  return new Response(funnelCsv(report), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="yard-steps-${report.month}.csv"` },
  })
})
