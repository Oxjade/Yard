import { campaignTestBody } from "@/lib/api/contracts/campaigns"
import { CAMPAIGN_TESTS_PER_HOUR } from "@/lib/campaigns"
import { idParam } from "@/server/catalog/params"
import { testCampaign } from "@/server/promos"
import { route } from "@/server/http/route"

/**
 * POST /api/admin/campaigns/{id}/test { idempotencyKey } (comms.newsletter) → { devices, delivered, created }:
 * the push, marked [Test], straight to the admin's own devices (no caps, no outbox). 10 an hour. Audited.
 */
export const POST = route(
  { auth: "admin", permission: "comms.newsletter", body: campaignTestBody, rate: { key: "admin.campaigns.test", limit: CAMPAIGN_TESTS_PER_HOUR, windowSec: 3600 } },
  async ({ actor, params, body, ipHash }) => testCampaign(actor, idParam(params, "id"), body.idempotencyKey, ipHash),
)
