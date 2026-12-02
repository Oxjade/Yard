import { signInHelp } from "@/server/auth/sign-in-help"
import { idParam } from "@/server/catalog/params"
import { route } from "@/server/http/route"

/**
 * GET /api/admin/users/{id}/sign-in (support.manage) → SignInHelpDto: how the account signs in
 * (password, Google / Apple / Auth0), email verified, lock, its reset links of the last day and
 * the delivery of its last reset emails, with a plain-language summary (src/lib/sign-in-help.ts).
 */
export const GET = route({ auth: "admin", permission: "support.manage", rate: { key: "admin.users.sign_in", limit: 240, windowSec: 60 } }, async ({ params }) => signInHelp(idParam(params, "id")))
