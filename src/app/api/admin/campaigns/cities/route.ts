import { campaignCities } from "@/server/promos"
import { route } from "@/server/http/route"

/** GET /api/admin/campaigns/cities (comms.newsletter) → { cities, total }: the cities opted-in shoppers are in, with counts. */
export const GET = route({ auth: "admin", permission: "comms.newsletter", rate: { key: "admin.campaigns.cities", limit: 120, windowSec: 60 } }, async () => campaignCities())
