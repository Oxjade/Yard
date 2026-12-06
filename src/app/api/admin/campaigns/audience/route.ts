import { campaignAudienceQuery } from "@/lib/api/contracts/campaigns"
import { campaignAudienceCount } from "@/server/promos"
import { route } from "@/server/http/route"

/** GET /api/admin/campaigns/audience?audience=&city= (comms.newsletter) → { count }: opted-in shoppers it would reach right now. */
export const GET = route({ auth: "admin", permission: "comms.newsletter", query: campaignAudienceQuery, rate: { key: "admin.campaigns.audience", limit: 240, windowSec: 60 } }, async ({ query }) => campaignAudienceCount(query))
