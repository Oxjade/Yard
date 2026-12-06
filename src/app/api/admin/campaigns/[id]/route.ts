import { campaignPatchBody } from "@/lib/api/contracts/campaigns"
import { idParam } from "@/server/catalog/params"
import { deleteCampaign, getCampaign, updateCampaign } from "@/server/promos"
import { route } from "@/server/http/route"

/** GET /api/admin/campaigns/{id} (comms.newsletter) → { campaign }: copy, status, numbers and what still stops it from going out. */
export const GET = route({ auth: "admin", permission: "comms.newsletter", rate: { key: "admin.campaigns", limit: 240, windowSec: 60 } }, async ({ params }) => getCampaign(idParam(params, "id")))

/** PATCH /api/admin/campaigns/{id} { revision, …fields } (comms.newsletter): the composer's autosave. Drafts only; a stale revision is 409. */
export const PATCH = route(
  { auth: "admin", permission: "comms.newsletter", body: campaignPatchBody, maxBody: 8 * 1024, rate: { key: "admin.campaigns.save", limit: 240, windowSec: 60 } },
  async ({ actor, params, body }) => updateCampaign(actor, idParam(params, "id"), body),
)

/** DELETE /api/admin/campaigns/{id} (comms.newsletter): deletes a draft. Audited. */
export const DELETE = route({ auth: "admin", permission: "comms.newsletter", rate: { key: "admin.campaigns.delete", limit: 30, windowSec: 60 } }, async ({ actor, params }) => deleteCampaign(actor, idParam(params, "id")))
