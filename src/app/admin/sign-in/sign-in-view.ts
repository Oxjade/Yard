/**
 * What the Control Center sign-in page shows (pure, so admin-app.test.ts checks it).
 *
 * Normal mode (next inside /admin): the session check's skeleton, its error, the form, or, for an
 * admin already signed in here, "forward" (straight on to next).
 *
 * App hand-off mode (next = /api/auth/admin/app-complete): never "forward". The form is shown even
 * over an existing admin session, without waiting for the session check, and after a sign-in on
 * this page the "Open Yard Admin on your phone?" step, whose button is the only way to app-complete.
 */
export type AdminSignInView = "skeleton" | "error" | "form" | "forward" | "open_app"

export function adminSignInView(input: { appMode: boolean; status: "loading" | "ready" | "error"; signedIn: boolean; hold: boolean; signedInHere: boolean }): AdminSignInView {
  if (input.appMode) return input.signedInHere && !input.hold ? "open_app" : "form"
  if (input.status === "loading") return "skeleton"
  if (input.status === "error") return "error"
  if (input.signedIn && !input.hold) return "forward"
  return "form"
}
