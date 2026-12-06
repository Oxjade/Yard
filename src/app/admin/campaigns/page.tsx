import type { Metadata } from "next"
import { CampaignListView } from "@/components/admin/campaigns/campaign-list"

export const metadata: Metadata = { title: "Push campaigns" }

/** Admin › Push campaigns (comms.newsletter): pushes to opted-in shoppers by status, with their numbers. ?status= filters, ?campaign= opens one. */
export default function AdminCampaignsPage() {
  return <CampaignListView />
}
