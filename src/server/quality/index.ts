import "server-only"
import { eq } from "drizzle-orm"
import type { QualityFrom, QualityStatus, QualityStatusResult } from "@/lib/api/contracts/quality"
import { problemTitle } from "@/lib/quality"
import { screenNamed } from "@/lib/screens"
import type { Db } from "../analytics/common"
import { writeAudit } from "../audit"
import type { AdminActor } from "../auth/dal"
import { db, withTx } from "../db"
import { qualityProblemDays, qualityProblems, users } from "../db/schema"
import { notFound } from "../http/errors"
import { publishCountsAfterCommit } from "../moderation/shared"
import { newestVersions } from "./core"
import { CSV_ROWS, qualityReportDb } from "./report"

/**
 * Faults and experience (docs/APP.md › Faults and experience; Control Center › Experience).
 *
 *  - POST /api/quality brings what a page or an app noticed; the server adds its own faults
 *    (collect.ts recordServerFault, from route() and instrumentation.ts).
 *  - Both are counted in memory (collect.ts) and written as sums every 15 seconds (store.ts), which
 *    also tells admins when enough people hit the same problem.
 *  - Nobody is named: no account, address, search, piece, shop or order is ever stored with either.
 *
 * Not memoised: "Mark as fixed" has to show at once, and only a few admins open the page.
 */
export const qualityReport = async (q: { days: number; from: QualityFrom }, long = false) => qualityReportDb((await db()) as unknown as Db, q, long ? CSV_ROWS : undefined)

/** Marks a problem fixed, or open again. The same status twice changes nothing and is audited once. */
export async function setProblemStatus(actor: AdminActor, id: string, status: QualityStatus, ipHash: string | null = null): Promise<QualityStatusResult> {
  return withTx(async (tx) => {
    const [row] = await tx.select().from(qualityProblems).where(eq(qualityProblems.id, id)).for("update")
    if (!row) throw notFound("That problem isn't kept any more.")
    if (row.status === status) {
      const [by] = row.fixedBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, row.fixedBy)) : []
      return { id, status, fixedAt: row.fixedAt?.toISOString() ?? null, fixedBy: by?.name ?? null }
    }
    const fixed = status === "fixed"
    const at = fixed ? new Date() : null
    await tx
      .update(qualityProblems)
      .set({ status, fixedAt: at, fixedBy: fixed ? actor.userId : null, fixedVersions: fixed ? newestVersions(row.versions) : null, backAt: null })
      .where(eq(qualityProblems.id, id))
    const devices = await tx.selectDistinct({ device: qualityProblemDays.device }).from(qualityProblemDays).where(eq(qualityProblemDays.problemId, id))
    const title = problemTitle({ kind: row.kind as Parameters<typeof problemTitle>[0]["kind"], screen: row.screen ? screenNamed(row.screen) : null, code: row.code, api: row.api, devices: devices.map((d) => d.device) })
    await writeAudit({ actor: { kind: "admin", id: actor.userId, name: actor.name, role: actor.role }, action: fixed ? "quality.problem_fixed" : "quality.problem_reopened", target: title, subjectType: "quality_problem", subjectId: id, ipHash, meta: { kind: row.kind, screen: row.screen, api: row.api } })
    publishCountsAfterCommit()
    return { id, status, fixedAt: at?.toISOString() ?? null, fixedBy: fixed ? actor.name : null }
  })
}

export { qualityCsv } from "./report"
export { flushQuality, openProblemCount, purgeQuality } from "./store"
