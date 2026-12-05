import { withTx } from "@/server/db"
import { getPreferences, updatePreferences } from "@/server/email"
import { preferencesPatchBody, prefsQuery } from "@/server/follows/contracts"
import { fromWebBrowser } from "@/server/http/human-check-core"
import { route } from "@/server/http/route"

/**
 * GET /api/notifications/preferences?as=shopper|brand|admin: the signed-in person's optional
 * notification settings (email: drops, price_drops, back_in_stock, brand_news, marketing; in-app
 * and push: drops, price_drops, back_in_stock, brand_news, offers). Account, order and payout
 * emails are service mail and always sent. `offers` (Offers & picks) is opt-in and off by default.
 */
export const GET = route({ auth: "multi", as: ["shopper", "brand", "admin"], query: prefsQuery, rate: { key: "prefs.read", limit: 120, windowSec: 60 } }, async ({ actor }) => ({
  preferences: await getPreferences(actor.userId),
}))

/**
 * PATCH /api/notifications/preferences?as= { email?: {…}, inApp?: {…}, offersSource? }: only the
 * flags sent change (a missing one, `offers` included, keeps its value). Turning an email category
 * back on lifts an earlier unsubscribe; switching offers on records when and from where.
 */
export const PATCH = route(
  { auth: "multi", as: ["shopper", "brand", "admin"], query: prefsQuery, body: preferencesPatchBody, maxBody: 2048, rate: { key: "prefs.write", limit: 30, windowSec: 60 } },
  async ({ actor, body, req }) => {
    const { offersSource, ...patch } = body
    return { preferences: await withTx(() => updatePreferences(actor.userId, patch, { offersSource: offersSource ?? (fromWebBrowser(req.headers) ? "web" : "settings") })) }
  },
)
