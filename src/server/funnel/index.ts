import "server-only"
import { lt } from "drizzle-orm"
import type { FunnelBody } from "@/lib/api/contracts/funnel"
import type { FunnelDevice } from "@/lib/funnel"
import type { Db, Guards } from "../analytics/common"
import { memo } from "../cache"
import { db } from "../db"
import { funnelEvents } from "../db/schema"
import { getEnv } from "../env"
import { cleanPath } from "./core"
import { funnelCsv, funnelReportDb, monthOf } from "./report"

/**
 * Funnel events (§ Control Center › Checkout and seller steps): POST /api/funnel stores one row
 * per step reached or error hit; GET /api/admin/funnel groups a month of them, with the month's
 * checkouts and payments, into rows and a CSV. No outside service: everything stays in Yard's
 * database. Events are kept KEEP_DAYS (purgeFunnelEvents, run hourly with the other purges).
 */
export const KEEP_DAYS = 400
const REPORT_TTL = 5 * 60_000

export async function recordFunnelEvent(body: FunnelBody, who: { visitorId: string; device: FunnelDevice }, at = new Date()) {
  await (await db()).insert(funnelEvents).values({ at, flow: body.flow, kind: body.kind, name: body.name, detail: body.detail ?? null, path: cleanPath(body.path), device: who.device, visitorId: who.visitorId })
}

const guards = (): Guards => (getEnv().seedDemo ? {} : { realUsersOnly: true })

/** One month's report (default: the current UTC month), memoised five minutes. */
export function funnelReport(month = monthOf(new Date())) {
  return memo(`funnel:report:${month}`, REPORT_TTL, async () => funnelReportDb((await db()) as unknown as Db, month, guards()))
}

export async function purgeFunnelEvents(now = new Date()) {
  const cut = new Date(now.getTime() - KEEP_DAYS * 86_400_000)
  return (await (await db()).delete(funnelEvents).where(lt(funnelEvents.at, cut)).returning({ seq: funnelEvents.seq })).length
}

export { funnelCsv, monthOf }
export { deviceFrom } from "./core"
export type { FunnelReport, FunnelRow } from "./report"
