import { route } from "@/server/http/route"
import { storefrontColoursPreviewQuery } from "@/server/catalog/contracts"
import { resolveShopPalette } from "@/lib/storefront/colours"

/** GET /api/studio/storefront/colours/preview?page=%23rrggbb&main=%23rrggbb (any member): the palette a pair of the brand's own colours would give, before it is saved. */
export const GET = route(
  { auth: "brand", permission: "any_member", query: storefrontColoursPreviewQuery, rate: { key: "studio.storefront.colours.preview", limit: 120, windowSec: 60 } },
  async ({ query: colours }) => ({ colours, palette: resolveShopPalette(colours) }),
)
