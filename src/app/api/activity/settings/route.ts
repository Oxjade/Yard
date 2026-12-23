import { activitySettingsBody } from "@/lib/api/contracts/activity"
import { personalPicks, setPersonalPicks } from "@/server/activity"
import { route } from "@/server/http/route"

/** GET /api/activity/settings → { personalPicks }: whether Yard uses what the shopper looks at and saves to choose what they see. */
export const GET = route({ auth: "shopper", rate: { key: "activity.settings.read", limit: 60, windowSec: 60 } }, async ({ actor }) => personalPicks(actor.userId))

/** PATCH /api/activity/settings { personalPicks }: off keeps nothing new and shows the plain order. */
export const PATCH = route({ auth: "shopper", body: activitySettingsBody, maxBody: 512, rate: { key: "activity.settings", limit: 30, windowSec: 60 } }, async ({ actor, body }) => setPersonalPicks(actor.userId, body.personalPicks))
