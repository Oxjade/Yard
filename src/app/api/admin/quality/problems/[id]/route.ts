import { qualityStatusBody } from "@/lib/api/contracts/quality"
import { idParam } from "@/server/catalog/params"
import { route } from "@/server/http/route"
import { setProblemStatus } from "@/server/quality"

/**
 * POST /api/admin/quality/problems/{id} { status: "fixed" | "open" } → { id, status, fixedAt, fixedBy }:
 * marks a problem fixed, or open again. One that people hit again more than 10 minutes after it was
 * marked fixed opens by itself. Audited.
 */
export const POST = route({ auth: "admin", permission: "audit.view", body: qualityStatusBody, rate: { key: "admin.quality.status", limit: 60, windowSec: 60 } }, async ({ actor, params, body, ipHash }) => setProblemStatus(actor, idParam(params, "id"), body.status, ipHash))
