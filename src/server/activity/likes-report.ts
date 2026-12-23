import "server-only"
import type { LikesFrom } from "@/lib/api/contracts/likes-report"
import { SAMPLE_BRAND_IDS } from "@/lib/data/sample-ids"
import type { Db, Guards } from "../analytics/common"
import { memo } from "../cache"
import { db } from "../db"
import { getEnv } from "../env"
import { CSV_ROWS, likesReportDb } from "./report"

/** Counting once every five minutes at most per period, however many admins look. */
const TTL = 5 * 60_000
const guards = (): Guards => (getEnv().seedDemo ? {} : { sampleBrandIds: SAMPLE_BRAND_IDS })

export const likesReport = (q: { days: number; from: LikesFrom }, long = false) =>
  memo(`likes:report:${q.days}:${q.from}${long ? ":csv" : ""}`, TTL, async () => likesReportDb((await db()) as unknown as Db, q, guards(), long ? CSV_ROWS : undefined))
