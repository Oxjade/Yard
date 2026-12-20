import { z } from "zod"
import { ANNOUNCEMENT_AUDIENCES } from "./enums"
import { safeLine } from "./common"
import { SAME_ORIGIN_PATH } from "./notifications"
import { ANNOUNCEMENT_LIMITS, type AnnouncementState } from "../../announcement"

/**
 * The offer strip (src/lib/announcement.ts): the one line at the very top of the marketplace and the
 * apps' Home. The web, iOS and Android all read the public route; only the admin routes write.
 *   GET /api/announcement                         → { announcement: AnnouncementDto | null }
 *       public, rate-limited, Cache-Control "public, max-age=60, stale-while-revalidate=300".
 *       Never an ended or switched-off strip. Clients ignore fields they don't know, and treat any
 *       non-200, network error or unreadable body as "no strip" (never an error on screen).
 *   GET /api/admin/announcement                   → { announcement: AdminAnnouncementDto | null } (comms.newsletter)
 *   PUT /api/admin/announcement { …fields, expectedId } → { announcement: AdminAnnouncementDto, changed } (comms.newsletter, audited)
 */

const L = ANNOUNCEMENT_LIMITS

/**
 * The public strip. `id` is opaque and changes on every save, so a strip someone dismissed comes back
 * after an edit. `linkLabel` and `linkPath` are both set or both null; `linkPath` is a path on Yard
 * ("/sell"), never "//host" or a scheme. `audience` "non_sellers": hide it for signed-in people who
 * own or run a brand. `endsAt`: clients also hide it once that time has passed.
 */
export const announcementDto = z
  .object({
    id: z.string().min(1).max(80),
    message: z.string().min(1).max(L.message),
    linkLabel: z.string().min(1).max(L.linkLabel).nullable(),
    linkPath: z.string().max(L.linkPath).regex(SAME_ORIGIN_PATH).nullable(),
    audience: z.enum(ANNOUNCEMENT_AUDIENCES),
    endsAt: z.string().datetime({ offset: true }).nullable(),
  })
  .refine((a) => (a.linkLabel == null) === (a.linkPath == null), { error: "linkLabel and linkPath are both set or both null." })
export type AnnouncementDto = z.infer<typeof announcementDto>

export const announcementResponse = z.object({ announcement: announcementDto.nullable() })
export type AnnouncementResponse = z.infer<typeof announcementResponse>

/**
 * PUT /api/admin/announcement: the whole strip. The server trims, then checks it with
 * announcementProblems (the editor's own rules, 400 with field messages). The caps here only stop
 * oversized input before that.
 */
export const announcementSaveBody = z.strictObject({
  enabled: z.boolean(),
  message: safeLine({ max: L.message * 2, tooLong: `Keep it to ${L.message} characters.`, message: "Keep it to one line." }),
  linkLabel: safeLine({ max: L.linkLabel * 2, tooLong: `Keep the link words to ${L.linkLabel} characters.`, message: "Keep it to one line." }).nullable(),
  linkPath: safeLine({ max: L.linkPath, message: "Use a path on Yard that starts with /, like /sell." }).nullable(),
  audience: z.enum(ANNOUNCEMENT_AUDIENCES),
  endsAt: z.string().datetime({ offset: true, error: "Choose a real date and time." }).nullable(),
  /** The version the editor started from (null when there was none). A save on top of a newer one is refused (409). */
  expectedId: z.string().max(80).nullable(),
})
export type AnnouncementSaveBody = z.infer<typeof announcementSaveBody>

/** The newest version as the editor shows it, with what shoppers see of it right now. */
export type AdminAnnouncementDto = {
  id: string
  enabled: boolean
  message: string
  linkLabel: string | null
  linkPath: string | null
  audience: (typeof ANNOUNCEMENT_AUDIENCES)[number]
  endsAt: string | null
  state: AnnouncementState
  createdAt: string
  createdByName: string | null
}
export type AdminAnnouncementResponse = { announcement: AdminAnnouncementDto | null }
/** `changed` is false when the save matched the newest version: nothing was written and the id stays. */
export type AnnouncementSaveResult = { announcement: AdminAnnouncementDto; changed: boolean }
