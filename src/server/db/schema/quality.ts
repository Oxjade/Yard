import { bigint, index, integer, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core"
import { FUNNEL_DEVICES } from "../../../lib/funnel"
import { QUALITY_KINDS } from "../../../lib/quality"
import { oneOf, raw, tz } from "./columns"
import { users } from "./people"

/**
 * How well every screen works, and what goes wrong (src/server/quality). Nothing here names a
 * person or says which piece, shop or order it was: screens are keys from src/lib/screens.ts, and a
 * person is an HMAC made only for this. Written in the background about every 15 seconds.
 */

/** Screen visits added up: one row per UTC day, screen and device. Kept 400 days. */
export const qualityVisits = pgTable(
  "quality_visits",
  {
    /** "YYYY-MM-DD" (UTC), like traffic_daily. */
    day: text("day").notNull(),
    screen: text("screen").notNull(),
    device: text("device").notNull(),
    visits: integer("visits").notNull().default(0),
    /** Nothing went wrong and the content was there within 4 seconds. */
    well: integer("well").notNull().default(0),
    /** In front for 5 seconds or less. */
    leftEarly: integer("left_early").notNull().default(0),
    /** Visits with at least one problem of each kind. */
    crash: integer("crash").notNull().default(0),
    error: integer("error").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    slow: integer("slow").notNull().default(0),
    frozen: integer("frozen").notNull().default(0),
    stuck: integer("stuck").notNull().default(0),
    photo: integer("photo").notNull().default(0),
    /** How many visits waited how long, by the steps in quality/core.ts WAIT_STEPS, for the typical wait. */
    waits: integer("waits").array().notNull().default(raw("'{}'::integer[]")),
  },
  (t) => [primaryKey({ columns: [t.day, t.screen, t.device] }), oneOf("quality_visits_device_ck", "device", FUNNEL_DEVICES)],
)

/** One problem, however many people hit it, on whatever device. Deleted 90 days after it was last seen. */
export const qualityProblems = pgTable(
  "quality_problems",
  {
    id: text("id").primaryKey(),
    /** A hash of the kind, screen, code, api, message and first frame (as it is in every build): the same six are the same problem. */
    groupKey: text("group_key").notNull().unique(),
    kind: text("kind").notNull(),
    /** Null for a fault behind an API address: the server doesn't know the screen. */
    screen: text("screen"),
    code: text("code"),
    api: text("api"),
    message: text("message"),
    /** Up to three frames of Yard's own code, from the newest report. */
    frames: text("frames"),
    firstAt: tz("first_at").notNull(),
    lastAt: tz("last_at").notNull(),
    times: bigint("times", { mode: "number" }).notNull().default(0),
    /** The app versions that reported it and the website's releases it was seen in, newest first: { iphone_app: ["1.4.0 (12)"], website: ["3f2c1ab90d12"] }. */
    versions: jsonb("versions").$type<Record<string, string[]>>().notNull().default({}),
    status: text("status").notNull().default("open"),
    fixedAt: tz("fixed_at"),
    fixedBy: text("fixed_by").references(() => users.id, { onDelete: "set null" }),
    /** The newest version of each app that had reported it when it was marked fixed: only a newer one opens it again. */
    fixedVersions: jsonb("fixed_versions").$type<Record<string, string>>(),
    /** Seen again after it was marked fixed. */
    backAt: tz("back_at"),
    /** When it reached the level admins are told about (quality/core.ts alertLevel). */
    alertAt: tz("alert_at"),
  },
  (t) => [
    index("quality_problems_last_ix").on(t.lastAt),
    // The check for new alerts reads only what nobody was told about yet.
    index("quality_problems_quiet_ix").on(t.lastAt).where(raw("status = 'open' and alert_at is null")),
    oneOf("quality_problems_kind_ck", "kind", QUALITY_KINDS),
    oneOf("quality_problems_status_ck", "status", ["open", "fixed"]),
  ],
)

/** How often a problem was reported, per UTC day and device. `other`: a payment or delivery company's server called Yard. */
export const qualityProblemDays = pgTable(
  "quality_problem_days",
  {
    problemId: text("problem_id")
      .notNull()
      .references(() => qualityProblems.id, { onDelete: "cascade" }),
    day: text("day").notNull(),
    device: text("device").notNull(),
    times: integer("times").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.problemId, t.day, t.device] }), oneOf("quality_problem_days_device_ck", "device", [...FUNNEL_DEVICES, "other"])],
)

/** Who hit a problem, as an HMAC that fits nothing else in Yard. The newest 1,000 per problem. */
export const qualityProblemPeople = pgTable(
  "quality_problem_people",
  {
    problemId: text("problem_id")
      .notNull()
      .references(() => qualityProblems.id, { onDelete: "cascade" }),
    person: text("person").notNull(),
    device: text("device").notNull(),
    lastAt: tz("last_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.problemId, t.person] }), index("quality_problem_people_newest_ix").on(t.problemId, t.lastAt)],
)
