import { announcementSaveBody } from "@/lib/api/contracts/announcement"
import { adminAnnouncement, saveAnnouncement } from "@/server/announcement"
import { route } from "@/server/http/route"

/** GET /api/admin/announcement (comms.newsletter) → { announcement }: the offer strip's newest version, on or off, and whether shoppers see it now. */
export const GET = route({ auth: "admin", permission: "comms.newsletter", rate: { key: "admin.announcement", limit: 240, windowSec: 60 } }, async () => adminAnnouncement())

/**
 * PUT /api/admin/announcement { enabled, message, linkLabel, linkPath, audience, endsAt, expectedId } (comms.newsletter)
 * → { announcement, changed }: saves the strip as a new version (a new id). 400 with field messages,
 * 409 when another admin saved since `expectedId`. Audited with the strip before and after.
 */
export const PUT = route(
  { auth: "admin", permission: "comms.newsletter", body: announcementSaveBody, maxBody: 4 * 1024, rate: { key: "admin.announcement.save", limit: 60, windowSec: 3600 } },
  async ({ actor, body, ipHash }) => saveAnnouncement(actor, body, ipHash),
)
