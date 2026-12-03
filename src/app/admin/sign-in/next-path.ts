import { ADMIN_APP_COMPLETE_PATH, isAdminAppReturnPath } from "../../../lib/auth/admin-app"

/**
 * The page to open after a Control Center sign-in: ?next= only when it is a path on this origin
 * inside /admin (never an external URL, a protocol-relative "//host" or the sign-in page itself),
 * or exactly the native app's admin hand-off (/api/auth/admin/app-complete, nothing appended),
 * else /admin.
 */
export function safeAdminNext(raw: string | null | undefined): string {
  const fallback = "/admin"
  if (isAdminAppReturnPath(raw)) return ADMIN_APP_COMPLETE_PATH
  if (!raw || raw.length > 2048 || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return fallback
  try {
    const base = "https://control.invalid"
    const url = new URL(raw, base)
    if (url.origin !== base) return fallback
    if (url.pathname !== "/admin" && !url.pathname.startsWith("/admin/")) return fallback
    if (url.pathname === "/admin/sign-in" || url.pathname.startsWith("/admin/sign-in/")) return fallback
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return fallback
  }
}
