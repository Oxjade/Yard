import { boolean, check, index, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { ANNOUNCEMENT_AUDIENCES } from "../../../lib/api/contracts/enums"
import { oneOf, raw, tz } from "./columns"
import { users } from "./people"

/**
 * The offer strip (src/server/announcement, src/lib/announcement.ts): the one line at the top of the
 * marketplace and the apps' Home. Append-only: every save in Admin › Push campaigns › Offer strip
 * inserts a version with a new id, so a strip someone dismissed comes back after an edit, and the
 * rows are the strip's history. Only the newest version (highest `seq`) counts: when it is off or
 * has ended, no strip shows. The first version is inserted by the migration that creates the table.
 */
export const announcements = pgTable(
  "announcements",
  {
    id: text("id").primaryKey(),
    /** Save order: the highest is the newest version. */
    seq: integer("seq").notNull().generatedAlwaysAsIdentity(),
    enabled: boolean("enabled").notNull(),
    /** Plain text, trimmed, one line. */
    message: text("message").notNull(),
    /** The link's words and where it goes (a path on Yard): both set or both null. */
    linkLabel: text("link_label"),
    linkPath: text("link_path"),
    audience: text("audience").notNull().default("everyone"),
    /** It stops showing at this moment; null for no end. */
    endsAt: tz("ends_at"),
    createdBy: text("created_by").references(() => users.id),
    createdByName: text("created_by_name"),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("announcements_seq_ux").on(t.seq),
    index("announcements_created_ix").on(t.createdAt.desc()),
    oneOf("announcements_audience_ck", "audience", ANNOUNCEMENT_AUDIENCES),
    check("announcements_message_ck", raw("length(message) between 1 and 120")),
    check("announcements_link_pair_ck", raw("(link_label is null) = (link_path is null)")),
    check("announcements_link_label_ck", raw("link_label is null or length(link_label) between 1 and 24")),
    check("announcements_link_path_ck", raw("link_path is null or (link_path like '/%' and link_path not like '//%' and length(link_path) <= 500)")),
  ],
)
