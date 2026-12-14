import { route } from "@/server/http/route"
import { assertAdminFinance } from "@/server/ledger/access"
import { listPayouts } from "@/server/ledger/read"
import { adminPayoutsQuery } from "@/server/ledger/schemas"

/** GET /api/admin/finance/payouts?status=…&status=…&brandId&before&beforeId&limit: payouts across brands, newest first. Next page: nextBefore and nextBeforeId. */
export const GET = route({ rate: { key: "finance.read", limit: 240, windowSec: 60 }, auth: "admin", permission: "any_admin", query: adminPayoutsQuery }, async ({ actor, query }) => {
  assertAdminFinance(actor)
  const payouts = await listPayouts({ status: query.status, brandId: query.brandId, before: query.before, beforeId: query.before ? query.beforeId : undefined, limit: query.limit })
  const last = payouts.at(-1)
  return { payouts, nextBefore: last?.requestedAt ?? null, nextBeforeId: last?.id ?? null }
})
