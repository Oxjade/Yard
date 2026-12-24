import type { Instrumentation } from "next"

/**
 * Warms the embedded server before the first request (§1.3): env, the production demo-auth
 * warning, then the database (boot, migrations, seeds, schedulers). Installs the SIGTERM/SIGINT
 * drain first (src/server/shutdown.ts). Next skips register() during
 * `next build`, and the Edge runtime never loads the database.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Graceful shutdown first, so the database boot below knows the server closes it (shutdown.ts).
    const { installShutdown } = await import("@/server/shutdown")
    installShutdown()
    const { warmUp } = await import("@/server/db")
    try {
      await warmUp()
    } catch (e) {
      // Logged loudly; the first request retries the boot (getDb() drops a failed promise).
      if (e instanceof Error && /Another Yard server/.test(e.message)) {
        // Two processes on one PGlite directory would corrupt it: refuse to start.
        console.error(`[yard] ${e.message}`)
        process.exit(1)
      }
      console.error("[yard] warm-up failed", e)
    }
  }
}

/**
 * A page that failed to render is noticed like any other fault (src/server/quality, Control Center ›
 * Experience). Only counted in memory. route() records its own, so API requests rarely come here.
 *
 * A fault while React writes the HTML (`server-rendering`) isn't a page that failed: the browser draws
 * that part again by itself and nobody sees it. A demo does this on Home, Brands and Categories, which
 * were prepared without the demo switch ("The tree doesn't match so React will fallback to client
 * rendering"). When the browser can't draw it either, it tells so itself, as a `crash`. A page whose own
 * data or server code failed says `react-server-components`: people see "Something broke", so it counts.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === "nodejs" && context.renderSource !== "server-rendering") {
    try {
      const { recordServerFault } = await import("@/server/quality/collect")
      const headers = new Headers()
      for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join("; ") : value)
      recordServerFault(error, { method: request.method, path: request.path, headers })
    } catch {
      /* noticing a fault must never add one */
    }
  }
}
