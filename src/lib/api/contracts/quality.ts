import { z } from "zod"
import { QUALITY_KINDS } from "../../quality"

/**
 * POST /api/quality: how screen visits went and the problems people hit (src/lib/quality.ts), sent
 * with navigator.sendBeacon (text/plain JSON) by the website and as application/json by the apps.
 * Every visit and problem is read on its own by the server (src/server/quality/core.ts): one it
 * doesn't know, or can't use, is skipped and the rest still count, so this never refuses a report
 * from an older or newer app. Answers 204 whatever was kept.
 */
export const qualityBody = z.object({ app: z.unknown().optional(), visits: z.array(z.unknown()).catch([]), problems: z.array(z.unknown()).catch([]) }).catch({ visits: [], problems: [] })
export type QualityReceived = z.infer<typeof qualityBody>

/** GET /api/admin/quality?days=1|7|30&from=all|web|iphone_app|android_app: today and yesterday, or 7 or 30 calendar days with today (Control Center › Experience; &format=csv downloads the same lists, longer). */
export const QUALITY_DAYS = [1, 7, 30] as const
export type QualityDays = (typeof QUALITY_DAYS)[number]
export const QUALITY_FROM = ["all", "web", "iphone_app", "android_app"] as const
export type QualityFrom = (typeof QUALITY_FROM)[number]
export const qualityReportQuery = z.object({
  days: z.coerce.number().pipe(z.union([z.literal(1), z.literal(7), z.literal(30)])).default(7),
  from: z.enum(QUALITY_FROM).default("all"),
  format: z.enum(["json", "csv"]).optional(),
})

export const QUALITY_STATUSES = ["open", "fixed"] as const
export type QualityStatus = (typeof QUALITY_STATUSES)[number]

const screen = z.object({ key: z.string(), name: z.string() })

const problemRow = z.object({
  id: z.string(),
  /** Plain words: "Adding to the bag failed on the Product page". */
  title: z.string(),
  status: z.enum(QUALITY_STATUSES),
  /** The chip: seen again after it was marked fixed, or seen for the first time in the last 24 hours. */
  chip: z.enum(["back", "new"]).nullable(),
  kind: z.enum(QUALITY_KINDS),
  /** Null only for a fault of the server's that no screen is known for. */
  screen: screen.nullable(),
  code: z.string().nullable(),
  /** "GET /api/orders/[id]" */
  api: z.string().nullable(),
  message: z.string().nullable(),
  /** "src/lib/cart.ts:41, …"; a built file with its whole name and the column: "0-gkyjtqxe_9r.js:1:2345". */
  where: z.string().nullable(),
  /** `failed` only: what the server itself reported for the same request, the newest one. */
  reason: z.object({ id: z.string(), code: z.string().nullable(), message: z.string().nullable(), where: z.string().nullable() }).nullable(),
  /** Different people and times in the period, from the chosen place. */
  people: z.number(),
  times: z.number(),
  /** Ever, not only in the period. */
  firstAt: z.string(),
  lastAt: z.string(),
  /** In plain words: "Phone", "iPhone app". */
  devices: z.array(z.string()),
  /** App versions that reported it and the website's releases it was seen in, newest first: "iPhone app 1.4.0 (12)", "Website 3f2c1ab90d12". */
  versions: z.array(z.string()),
  fixedAt: z.string().nullable(),
  /** The admin's name. */
  fixedBy: z.string().nullable(),
})
export type QualityProblemRow = z.infer<typeof problemRow>

const screenRow = screen.extend({
  visits: z.number(),
  /** How many of 100 visits went well. */
  score: z.number(),
  /** How many of 100 visits were slow, and how many left within QUALITY_LEFT_EARLY_SECONDS seconds. */
  slow: z.number(),
  leftEarly: z.number(),
  /** The typical wait (half of the visits waited less) in milliseconds, to about a quarter of a second; null when nobody's was known. */
  waitMs: z.number().nullable(),
  /** The main reason the score isn't 100: "Slow for 1 in 5 visits". */
  reason: z.string().nullable(),
})
export type QualityScreenRow = z.infer<typeof screenRow>

export const qualityReportResult = z.object({
  days: z.number(),
  from: z.enum(QUALITY_FROM),
  /** Sums are kept a UTC day at a time, so a period starts at the beginning of its first day. */
  since: z.string(),
  until: z.string(),
  figures: z.object({
    visits: z.number(),
    /** Visits that went well, of 100; null without visits. */
    score: z.number().nullable(),
    /** Open problems seen in the period. */
    open: z.number(),
    slow: z.number(),
    /** Slow visits, of 100; null without visits. */
    slowShare: z.number().nullable(),
  }),
  /** Open ones first, then most people. */
  problems: z.array(problemRow),
  /** How many more problems there were than `problems` lists. */
  moreProblems: z.number(),
  /** Every screen visited, the lowest score first; pages nobody named and addresses that don't exist are left out, here and in the figures. One with fewer than QUALITY_MIN_VISITS visits is too little to judge. */
  screens: z.array(screenRow),
})
export type QualityReport = z.infer<typeof qualityReportResult>

/** POST /api/admin/quality/problems/{id} { status } → { id, status, fixedAt, fixedBy } */
export const qualityStatusBody = z.object({ status: z.enum(QUALITY_STATUSES) }).strict()
export const qualityStatusResult = z.object({ id: z.string(), status: z.enum(QUALITY_STATUSES), fixedAt: z.string().nullable(), fixedBy: z.string().nullable() })
export type QualityStatusResult = z.infer<typeof qualityStatusResult>
