import { route } from "@/server/http/route"
import { payoutBanks } from "@/server/ledger/payout-banks"

/**
 * GET /api/studio/payouts/banks: the Nigerian banks a payout account can be at, and whether Yard
 * checks the account with the bank (`lookup`). Bachs' list, cached per process for 6 hours.
 */
export const GET = route({ rate: { key: "payouts.banks", limit: 30, windowSec: 60 }, auth: "brand", permission: "any_member" }, async ({ actor }) => payoutBanks(actor))
