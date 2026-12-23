import { index, integer, pgTable, text } from "drizzle-orm/pg-core"
import { FUNNEL_DEVICES } from "../../../lib/funnel"
import { oneOf, tz } from "./columns"

/**
 * Yard's own funnel events (src/server/funnel): one row each time a shopper or seller reaches a
 * checkout or seller-setup step, or hits an error there. Read once a month into a CSV (Control
 * Center › Checkout and seller steps). Kept 400 days (purgeExpired).
 *
 * Nothing here names a person: `visitor_id` is the yard_anon cookie's actor id (an HMAC), or for a
 * signed-in browser without one an HMAC of the account id; `path` is the page's path without its
 * query; `device` is read from the user agent (the apps count as their own). Flow, kind and name come from src/lib/funnel.ts.
 */
export const funnelEvents = pgTable(
  "funnel_events",
  {
    seq: integer("seq").primaryKey().generatedAlwaysAsIdentity(),
    at: tz("at").notNull().defaultNow(),
    flow: text("flow").notNull(),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    detail: text("detail"),
    path: text("path"),
    device: text("device").notNull(),
    visitorId: text("visitor_id").notNull(),
  },
  (t) => [
    index("funnel_events_at_ix").on(t.at),
    oneOf("funnel_events_kind_ck", "kind", ["step", "error"]),
    oneOf("funnel_events_device_ck", "device", FUNNEL_DEVICES),
  ],
)
