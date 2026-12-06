import type { Metadata } from "next"
import { CampaignComposeRoute } from "@/components/admin/campaigns/campaign-composer"

export const metadata: Metadata = { title: "Compose push" }

/** Admin › Push campaigns › Compose (?id=<campaign>): the draft composer with the live phone preview. */
export default function AdminCampaignComposePage() {
  return <CampaignComposeRoute />
}
