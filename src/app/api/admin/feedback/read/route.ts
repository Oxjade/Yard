import { feedbackReadBody } from "@/lib/api/contracts/feedback"
import { markFeedbackRead } from "@/server/feedback"
import { route } from "@/server/http/route"

/** POST /api/admin/feedback/read { ids, read? } → { unread }: marks rows read (or unread with read: false) for every admin. */
export const POST = route({ auth: "admin", permission: "support.manage", body: feedbackReadBody, maxBody: 20 * 1024, rate: { key: "admin.feedback.read", limit: 120, windowSec: 60 } }, async ({ actor, body }) => markFeedbackRead(actor.userId, body.ids, body.read))
