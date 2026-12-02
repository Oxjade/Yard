import { z } from "zod"
import { sendResetByAdmin } from "@/server/auth/sign-in-help"
import { idParam } from "@/server/catalog/params"
import { route } from "@/server/http/route"

const body = z.strictObject({ idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/, { error: "Send an idempotency key of 8–80 letters, digits, - or _." }) })

/**
 * POST /api/admin/users/{id}/password-reset { idempotencyKey } (support.manage) → { help, sent }:
 * emails the person the same reset link Forgot password sends (YARD_RESET_LINK_MINUTES, 2 hours by default; /auth/reset), so they
 * choose their own password. Older unused links stop working. 3 per account per hour across all
 * admins (429), refused for demo, admin, suspended, restricted, deleting and bounced accounts (422).
 * Audited as users.password_reset_sent_by_admin.
 */
export const POST = route(
  { auth: "admin", permission: "support.manage", body, maxBody: 1024, rate: { key: "admin.users.password_reset", limit: 30, windowSec: 3600 } },
  async ({ actor, params, body, ipHash }) => sendResetByAdmin(actor, idParam(params, "id"), body, ipHash),
)
