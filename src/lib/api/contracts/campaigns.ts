import { z } from "zod"
import { PROMO_CAMPAIGN_AUDIENCES } from "./enums"
import { safeLine } from "./common"
import { CAMPAIGN_LIMITS, type CampaignAudienceType, type CampaignSkipReason, type CampaignStatus } from "../../campaigns"

/**
 * Admin › Push campaigns (comms.newsletter, like the Newsletter). Plain zod, no server-only import,
 * so the composer checks with the server's rules.
 *   GET  /api/admin/campaigns                          → { items, counts }
 *   POST /api/admin/campaigns { …fields? }             → { campaign } (a new draft)
 *   GET  /api/admin/campaigns/{id}                     → { campaign }
 *   PATCH /api/admin/campaigns/{id} { revision, …fields } → { campaign } (autosave; drafts only)
 *   DELETE /api/admin/campaigns/{id}                   → { ok } (drafts only)
 *   POST …/{id}/test { idempotencyKey }                → { devices, delivered, created }
 *   POST …/{id}/send { when, at?, expectedCount, confirmed, idempotencyKey } → { campaign }
 *   POST …/{id}/cancel                                 → { campaign } (scheduled only)
 *   GET  /api/admin/campaigns/audience?audience=&city= → { count }
 *   GET  /api/admin/campaigns/cities                   → { cities, total }
 */

const L = CAMPAIGN_LIMITS
const key = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/, { error: "Send an idempotency key of 8–80 letters, digits, - or _." })
/** A gazetteer city slug ("lagos", "port-harcourt"); the server checks it names a known city. */
const citySlug = z
  .string()
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: "Choose the city." })

/** The editable fields. Every one is optional in a PATCH (autosave sends what changed). */
export const campaignFields = z.strictObject({
  title: safeLine({ max: L.title, tooLong: `Keep the title to ${L.title} characters.` }),
  body: safeLine({ max: L.body, tooLong: `Keep the message to ${L.body} characters.` }),
  url: safeLine({ max: L.url }),
  audience: z.enum(PROMO_CAMPAIGN_AUDIENCES),
  city: citySlug.nullable(),
})
export type CampaignFields = z.infer<typeof campaignFields>

export const campaignCreateBody = campaignFields.partial()
export const campaignPatchBody = campaignFields.partial().extend({ revision: z.number().int().min(1) })
export type CampaignPatchBody = z.infer<typeof campaignPatchBody>
export const campaignTestBody = z.strictObject({ idempotencyKey: key })
export const campaignSendBody = z.strictObject({
  when: z.enum(["now", "later"]),
  /** For "later": an ISO time at least 5 minutes and at most 60 days out. */
  at: z.string().datetime({ offset: true }).optional(),
  /** The count the admin saw on the confirm step. Refused (409) if the audience changed since. */
  expectedCount: z.number().int().min(0),
  /** The audience the admin saw that count for. Refused (409) if the draft now says otherwise. */
  confirmed: z.strictObject({ audience: z.enum(PROMO_CAMPAIGN_AUDIENCES), city: citySlug.nullable() }),
  idempotencyKey: key,
})
export type CampaignSendBody = z.infer<typeof campaignSendBody>
export const campaignAudienceQuery = z.object({ audience: z.enum(PROMO_CAMPAIGN_AUDIENCES), city: citySlug.optional() })

export type CampaignAudienceDto = { type: CampaignAudienceType; city: string | null; cityName: string | null; label: string }

/**
 * Where the campaign's pushes are. `queued`: rows queuePromo created (one per opted-in shopper,
 * never more). Of those, `sent`, `skipped` (by reason) and `waiting` (not sent or skipped yet).
 * Live from the outbox while sending; copied onto the campaign when it finishes.
 */
export type CampaignCountsDto = { queued: number; sent: number; skipped: number; waiting: number; skippedBy: Partial<Record<CampaignSkipReason, number>> }

export type CampaignSummaryDto = {
  id: string
  title: string
  body: string
  url: string
  status: CampaignStatus
  audience: CampaignAudienceDto
  /** The time it was scheduled for, or when Send now queued it. */
  sendAt: string | null
  /** When the first pushes can really go out: sendAt moved past quiet hours (22:00–08:00 Lagos). */
  firstSendAt: string | null
  queuedAt: string | null
  finishedAt: string | null
  cancelledAt: string | null
  createdAt: string
  updatedAt: string
  updatedBy: string | null
  sentBy: string | null
  /** The count the admin confirmed ("This will go to N shoppers"). */
  confirmedCount: number | null
  counts: CampaignCountsDto | null
}

export type CampaignDetailDto = CampaignSummaryDto & {
  revision: number
  /** What still stops it from being tested or sent ({ field: message }); empty when ready. */
  problems: Record<string, string>
}

export type CampaignListDto = { items: CampaignSummaryDto[]; counts: Record<CampaignStatus, number> }
export type CampaignCityDto = { slug: string; name: string; count: number }
export type CampaignCitiesDto = { cities: CampaignCityDto[]; total: number }
export type CampaignTestDto = { devices: number; delivered: boolean; created: boolean }
