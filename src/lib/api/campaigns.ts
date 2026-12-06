import { api } from "./client"
import type { CampaignCitiesDto, CampaignDetailDto, CampaignFields, CampaignListDto, CampaignPatchBody, CampaignSendBody, CampaignTestDto } from "./contracts/campaigns"
import type { CampaignAudienceType } from "../campaigns"

/** Typed wrappers over /api/admin/campaigns (comms.newsletter). */

const BASE = "/api/admin/campaigns"
const one = (id: string) => `${BASE}/${encodeURIComponent(id)}`

export const campaignKeys = { list: "admin.campaigns.list", one: (id: string) => `admin.campaigns.one:${id}`, cities: "admin.campaigns.cities" }

export const listCampaigns = () => api<CampaignListDto>(BASE)
export const createCampaign = (fields: Partial<CampaignFields> = {}) => api<{ campaign: CampaignDetailDto }>(BASE, { body: fields })
export const getCampaign = (id: string) => api<{ campaign: CampaignDetailDto }>(one(id))
export const saveCampaign = (id: string, body: CampaignPatchBody) => api<{ campaign: CampaignDetailDto }>(one(id), { method: "PATCH", body })
export const deleteCampaign = (id: string) => api<{ ok: true }>(one(id), { method: "DELETE" })
export const testCampaign = (id: string, idempotencyKey: string) => api<CampaignTestDto>(`${one(id)}/test`, { body: { idempotencyKey } })
export const sendCampaign = (id: string, body: CampaignSendBody) => api<{ campaign: CampaignDetailDto }>(`${one(id)}/send`, { body })
export const cancelCampaign = (id: string) => api<{ campaign: CampaignDetailDto }>(`${one(id)}/cancel`, { method: "POST" })
export const campaignAudienceCount = (q: { audience: CampaignAudienceType; city?: string | null }, signal?: AbortSignal) =>
  api<{ count: number }>(`${BASE}/audience`, { query: { audience: q.audience, city: q.audience === "city" ? (q.city ?? undefined) : undefined }, signal })
export const campaignCities = () => api<CampaignCitiesDto>(`${BASE}/cities`)
