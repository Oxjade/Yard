import { route } from "@/server/http/route"
import { storefrontColoursBody } from "@/server/catalog/contracts"
import { getShopColours, setShopColours } from "@/server/catalog/storefront"

/** GET /api/studio/storefront/colours (any member): the shop's colours now (the live version's, or the draft's before the first publish) and the looks to pick from, each with its complete palette. */
export const GET = route({ auth: "brand", permission: "any_member", rate: { key: "studio.storefront.read", limit: 120, windowSec: 60 } }, async ({ actor }) => getShopColours(actor))

/**
 * PUT /api/studio/storefront/colours (content.publish): sets only the accent and colours, at once.
 * A published shop gets a new version of what is live in the new colours (refused like Publish while
 * the brand is restricted or under review); one that isn't published yet has them in its draft
 * (`live: false`). A save that changes nothing is a 200 with nothing written.
 */
export const PUT = route(
  { auth: "brand", permission: "content.publish", body: storefrontColoursBody, rate: { key: "studio.storefront.colours", limit: 20, windowSec: 60, daily: 200 } },
  async ({ actor, body, ipHash }) => setShopColours(actor, body, ipHash),
)
