import { adminAppCallbackHtml } from "@/lib/auth/admin-app-callback-page"
import { route } from "@/server/http/route"

/**
 * GET https://<site>/app/admin/complete: the admin app sign-in callback (src/lib/auth/admin-app.ts).
 * The real Yard app receives this address before a browser loads it: on iOS through
 * ASWebAuthenticationSession's https callback (Associated Domains), on Android as a verified App
 * Link (/.well-known/*). A browser gets this page only when that didn't happen (no app installed, a
 * computer, or the app's link isn't verified yet): "Open this on the phone where the Yard app is
 * installed." A fixed HTML document (admin-app-callback-page.ts) rather than a React page, so
 * nothing from the request, the code above all, is ever rendered or echoed in a framework payload;
 * its script drops the query from the address. noindex (meta, X-Robots-Tag, robots.txt), no
 * Referer, never cached.
 */
export const GET = route({ auth: "public" }, async () =>
  new Response(adminAppCallbackHtml(), {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    },
  }),
)
