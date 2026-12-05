import { route } from "@/server/http/route"
import { lookupPayoutAccount } from "@/server/ledger/payout-banks"
import { payoutLookupBody } from "@/server/ledger/schemas"

/**
 * POST /api/studio/payouts/account/lookup { bankCode, accountNumber }: owner only. Checks the
 * account with the bank and answers the bank's name for it. Nothing is saved; audited; at most 10
 * checks in 10 minutes and 30 a day, so it can't be used to look people up.
 */
export const POST = route(
  { auth: "brand", permission: "any_member", body: payoutLookupBody, maxBody: 1024, rate: { key: "payouts.account.lookup", limit: 10, windowSec: 600, daily: 30 } },
  async ({ actor, body, ipHash }) => lookupPayoutAccount(actor, body, ipHash),
)
