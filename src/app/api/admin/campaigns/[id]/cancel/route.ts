import { idParam } from "@/server/catalog/params"
import { cancelCampaign } from "@/server/promos"
import { route } from "@/server/http/route"

/** POST /api/admin/campaigns/{id}/cancel (comms.newsletter) → { campaign }: a scheduled campaign cancelled before it is queued. Audited. */
export const POST = route({ auth: "admin", permission: "comms.newsletter", rate: { key: "admin.campaigns.cancel", limit: 30, windowSec: 60 } }, async ({ actor, params, ipHash }) => cancelCampaign(actor, idParam(params, "id"), ipHash))
