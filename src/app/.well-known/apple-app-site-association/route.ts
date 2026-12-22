import { appleAppSiteAssociation, iosAppIdsFromEnv } from "@/server/app-links"
import { route } from "@/server/http/route"

/**
 * GET /.well-known/apple-app-site-association: iOS Associated Domains for the Yard app, from
 * YARD_IOS_APP_IDS (TEAMID.bundleid, comma-separated) and the Team IDs set for push, App Attest and
 * Sign in with Apple (read per request, so a change needs only a restart). `applinks` covers the
 * admin sign-in callback /app/admin/complete*, `webcredentials` the association
 * ASWebAuthenticationSession's https callback needs. None set: a valid empty document.
 * JSON with no file extension (Apple requires application/json), public, cached for an hour, never
 * redirected: outside src/proxy.ts's matcher and every gate. Apple's CDN fetches it, not the phone.
 */
export const GET = route({ auth: "public", cache: { public: 3600 } }, async () => Response.json(appleAppSiteAssociation(iosAppIdsFromEnv(process.env).join(","))))
