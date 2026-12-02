import { changePasswordBody } from "@/server/auth/contracts"
import { metaOf } from "@/server/auth/http"
import { changePassword, credentialsOf } from "@/server/auth/identity"
import { reauthMethodsFor, requireRecentReauth } from "@/server/auth/reauth"
import { HttpError } from "@/server/http/errors"
import { route } from "@/server/http/route"

/**
 * POST /api/auth/password/change?as=shopper|brand { currentPassword?, newPassword }. The current
 * password is required when one is set. An account without one (Google/Apple, magic link, invite)
 * sets its first password here only after a recent re-auth (≤ 5 min: the OAuth `reauth` round
 * trip, or the fresh sign-in itself), so a borrowed session cookie can't plant a password and
 * lock the owner out. That 403 (fields.reauth = "required") also names how the account confirms
 * (fields.reauthWith: its providers), so Settings offers "Confirm with Google" rather than a
 * password field the account doesn't have. Ends the account's other sessions.
 */
export const POST = route({ rate: { key: "auth.password.change", limit: 20, windowSec: 600 }, auth: "multi", as: ["shopper", "brand"], body: changePasswordBody, maxBody: 2 * 1024 }, async ({ req, actor, body, ipHash }) => {
  // Demo accounts are refused by changePassword (422) either way.
  if (!actor.demo && !(await credentialsOf(actor.userId))?.passwordHash) {
    try {
      await requireRecentReauth(actor, 300)
    } catch (e) {
      if (e instanceof HttpError && e.fields?.reauth === "required") throw new HttpError(e.status, e.code, e.message, { ...e.fields, reauthWith: await reauthMethodsFor(actor) })
      throw e
    }
  }
  return changePassword({ userId: actor.userId, sessionId: actor.sessionId, current: body.currentPassword ?? null, next: body.newPassword }, metaOf(req, ipHash))
})
