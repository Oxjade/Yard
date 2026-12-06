import { campaignCreateBody } from "@/lib/api/contracts/campaigns"
import { createCampaign, listCampaigns } from "@/server/promos"
import { route } from "@/server/http/route"

/** GET /api/admin/campaigns (comms.newsletter) → { items, counts }: the newest 200 push campaigns with their numbers. */
export const GET = route({ auth: "admin", permission: "comms.newsletter", rate: { key: "admin.campaigns", limit: 240, windowSec: 60 } }, async () => listCampaigns())

/** POST /api/admin/campaigns { title?, body?, url?, audience?, city? } (comms.newsletter) → { campaign }: a new draft. Audited. */
export const POST = route(
  { auth: "admin", permission: "comms.newsletter", body: campaignCreateBody, rate: { key: "admin.campaigns.create", limit: 30, windowSec: 3600 } },
  async ({ actor, body }) => createCampaign(actor, body),
)
