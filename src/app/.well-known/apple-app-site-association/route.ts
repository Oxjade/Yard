import { appleAppSiteAssociation } from "@/server/app-links"
import { route } from "@/server/http/route"

/**
 * GET /.well-known/apple-app-site-association: iOS Associated Domains for the Yard app, from
 * YARD_IOS_APP_IDS (TEAMID.bundleid, comma-separated; read per request, so a change needs only a
 * restart). `applinks` covers the admin sign-in callback /app/admin/complete*, `webcredentials`
 * the association ASWebAuthenticationSession's https callback needs. Unset: a valid empty document.
 * JSON with no file extension (Apple requires application/json), public, cached for an hour, never
 * redirected: outside src/proxy.ts's matcher and every gate. Apple's CDN fetches it, not the phone.
 */
export const GET = route({ auth: "public", cache: { public: 3600 } }, async () => Response.json(appleAppSiteAssociation(process.env.YARD_IOS_APP_IDS)))
