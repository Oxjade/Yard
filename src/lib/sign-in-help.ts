/**
 * Admin › Users › account › Sign-in: why someone can't sign in or change their password, and the
 * "Send password reset email" action (src/server/auth/sign-in-help.ts). Isomorphic and pure: the
 * server builds the DTO and its summary line with these, the tray renders them, and
 * src/lib/sign-in-help.test.ts checks the wording.
 *
 * Permission: support.manage (Owner, Trust & safety, Support). Helping a person back into their
 * own account is Yard Support's job; the admin never sees or sets the password, the email goes
 * to the address already on the account, and the person chooses the password on the same
 * /auth/reset page the Forgot password link uses.
 */

/* ---------- How long a reset link works (YARD_RESET_LINK_MINUTES) ---------- */

/** A reset link works this long unless YARD_RESET_LINK_MINUTES says otherwise: 2 hours. */
export const RESET_LINK_DEFAULT_MINUTES = 120
/** YARD_RESET_LINK_MINUTES is a whole number of minutes in this range (15 minutes to a day). */
export const RESET_LINK_MIN_MINUTES = 15
export const RESET_LINK_MAX_MINUTES = 1440

/** YARD_RESET_LINK_MINUTES → minutes, or the default and the boot check's complaint when it isn't usable. */
export function parseResetLinkMinutes(raw: string | undefined | null): { minutes: number; problem: string | null } {
  const v = raw?.trim()
  if (!v) return { minutes: RESET_LINK_DEFAULT_MINUTES, problem: null }
  const n = Number(v)
  if (!/^\d+$/.test(v) || !Number.isInteger(n) || n < RESET_LINK_MIN_MINUTES || n > RESET_LINK_MAX_MINUTES)
    return { minutes: RESET_LINK_DEFAULT_MINUTES, problem: `YARD_RESET_LINK_MINUTES must be a whole number of minutes from ${RESET_LINK_MIN_MINUTES} to ${RESET_LINK_MAX_MINUTES}` }
  return { minutes: n, problem: null }
}

/** A link's lifetime in words: "30 minutes", "2 hours", "90 minutes", "1 day". Used by the reset email, the reset page and Admin. */
export function durationWords(minutes: number): string {
  const m = Math.max(1, Math.round(minutes))
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`
  if (m % 1440 === 0) return plural(m / 1440, "day")
  if (m % 60 === 0) return plural(m / 60, "hour")
  return plural(m, "minute")
}

/**
 * POST /api/auth/password/reset/status { token }: what the /auth/reset page shows. `email` is the
 * address the link went to, masked ("j***@gmail.com"), when Yard still has the link's row.
 * "used" also covers a link a newer one replaced.
 */
export type ResetLinkStatusDto = { state: "ok" | "expired" | "used" | "invalid"; email: string | null; ttlMinutes: number; expiresAt?: string }

/** Reset emails admins may send one account in any rolling hour (on top of the person's own Forgot password limits). */
export const ADMIN_RESETS_PER_HOUR = 3

/** The audit action of an admin-sent reset email. */
export const ADMIN_RESET_AUDIT_ACTION = "users.password_reset_sent_by_admin"

export type ResetLinkState = "live" | "used" | "expired" | "replaced"
export type ResetEmailStatus = "pending" | "sending" | "sent" | "failed" | "suppressed" | "stub"

export type SignInHelpDto = {
  userId: string
  name: string
  email: string
  kind: string
  status: "active" | "restricted" | "suspended"
  demo: boolean
  adminRole: string | null
  deletionPending: boolean
  password: { set: boolean; updatedAt: string | null }
  /** Linked sign-in identities ("Google", "Apple", "Facebook" through Auth0, …). */
  providers: { provider: string; label: string; email: string | null; linkedAt: string; lastUsedAt: string | null }[]
  emailVerified: boolean
  /** Set while the account is locked after too many wrong passwords. */
  lockedUntil: string | null
  lastSignInAt: string | null
  /** Reset links of the last day (used and expired ones are purged after that), newest first. */
  resets: { id: string; requestedAt: string; expiresAt: string; usedAt: string | null; state: ResetLinkState; by: "person" | "admin"; adminName: string | null }[]
  /** Reset emails to the account's address from the outbox, newest first (at most 5). */
  emails: { id: string; at: string; status: ResetEmailStatus; sentAt: string | null; error: string | null; attempts: number }[]
  /** The address bounced or complained: account email (resets included) can't reach it. */
  bounced: { reason: string; at: string } | null
  adminSends: { lastHour: number; limit: number; nextAt: string | null }
  /** How long a reset link works, in minutes. */
  ttlMinutes: number
  /** Whether "Send password reset email" is offered, and why not. */
  canSend: { ok: true } | { ok: false; reason: string }
  summary: { tone: "ok" | "warn" | "danger"; text: string }
}

export type AdminResetResult = { help: SignInHelpDto; sent: { to: string; at: string; expiresAt: string; ttlMinutes: number; created: boolean } }

/** "jane.doe@gmail.com" → "j***@gmail.com": the confirmation names the mailbox without spelling it out. */
export function maskEmail(email: string) {
  const at = email.lastIndexOf("@")
  if (at < 1) return "***"
  return `${email[0]}***${email.slice(at)}`
}

/** "google" → "Google"; an Auth0 identity is named by its connection ("google-oauth2|…" → "Google"). */
export function providerLabel(provider: string, subject = "") {
  const conn = provider === "auth0" ? (subject.split("|")[0] ?? "") : provider
  const key = conn === "google-oauth2" ? "google" : conn
  const known: Record<string, string> = { google: "Google", apple: "Apple", facebook: "Facebook", windowslive: "Microsoft", github: "GitHub", twitter: "X", linkedin: "LinkedIn" }
  if (known[key]) return known[key]
  if (!key || key === "auth0") return "Social sign-in"
  return key.charAt(0).toUpperCase() + key.slice(1)
}

/** Why a reset email can't be sent from Admin, or null when it can. Checked by the server again on send. */
export function resetRefusal(x: Pick<SignInHelpDto, "name" | "email" | "kind" | "status" | "demo" | "adminRole" | "deletionPending" | "bounced" | "adminSends">): string | null {
  if (x.demo) return "This is a demo account: it has no real inbox or password."
  if (x.adminRole || x.kind === "admin") return "Admin accounts are managed under Security, not here."
  if (x.deletionPending) return `${x.name} asked to delete this account, so sign-in is off and no reset email goes out.`
  if (x.status === "suspended") return `${x.name}'s account is suspended: they can't sign in, so a reset email wouldn't help. Reinstate it first.`
  if (x.status === "restricted") return `${x.name}'s account is restricted, so Yard doesn't send resets from Admin. Reinstate it first, or they can still use Forgot password on the sign-in page.`
  if (x.bounced) return `Email to ${x.email} bounced, so a reset email can't reach it. Ask them for an address that works.`
  if (x.adminSends.lastHour >= x.adminSends.limit) return `${x.adminSends.limit} reset emails already went to ${x.name} from Admin in the last hour.`
  return null
}

const time = (iso: string) => new Date(iso).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC"

/** The plain-language line at the top of the Sign-in section: why they couldn't change their password, or that nothing is wrong. */
export function signInSummary(x: Omit<SignInHelpDto, "summary" | "canSend">, now = Date.now()): SignInHelpDto["summary"] {
  const providers = [...new Set(x.providers.map((p) => p.label))]
  const via = providers.length ? providers.join(" and ") : null
  if (x.demo) return { tone: "ok", text: "Demo account: it has no password and signs in from the demo button." }
  if (x.adminRole || x.kind === "admin") return { tone: "ok", text: "Admin account: its password and two-step verification are managed under Security." }
  if (x.deletionPending) return { tone: "danger", text: "Account deletion is pending, so sign-in is off." }
  if (x.status === "suspended") return { tone: "danger", text: "Suspended: they can't sign in at all until the account is reinstated." }
  if (x.bounced) return { tone: "danger", text: `Email to ${x.email} bounced, so reset emails never reach them. They need to sign in another way${via ? ` (${via})` : ""} or use a different address.` }
  // A link used after the last email went out means that email (or another) did its job.
  const usedSince = x.resets[0]?.state === "used" && !!x.emails[0] && Date.parse(x.resets[0].usedAt ?? "") >= Date.parse(x.emails[0].at)
  const last = usedSince ? undefined : x.emails[0]
  if (last?.status === "failed") return { tone: "danger", text: `Last reset email failed: ${last.error ?? "the email provider refused it"}.` }
  if (last?.status === "stub") return { tone: "danger", text: "Last reset email wasn't sent: no email provider is configured on this server." }
  if (last?.status === "suppressed") return { tone: "danger", text: `Last reset email was held back: ${last.error ?? "the address is on the do-not-email list"}.` }
  if (x.lockedUntil && Date.parse(x.lockedUntil) > now) return { tone: "warn", text: `Locked after too many wrong passwords until ${time(x.lockedUntil)}. A reset clears the lock.` }
  if (!x.password.set) {
    if (via) return { tone: "warn", text: `Signs in with ${via} only — no password set, so there's nothing to change yet. A reset email lets them create one.` }
    return { tone: "warn", text: "No password set: they've signed in with emailed sign-in links. A reset email lets them create one." }
  }
  const reset = x.resets[0]
  if (reset?.state === "expired") return { tone: "warn", text: `Their last reset link expired unused (it worked for ${durationWords(x.ttlMinutes)}). Send a fresh one.` }
  if (!x.emailVerified) return { tone: "warn", text: "Has a password, but the email isn't verified yet. Opening a reset link verifies it too." }
  return { tone: "ok", text: `Signs in with a password${via ? ` and ${via}` : ""}. Nothing looks wrong: a reset email lets them choose a new password.` }
}

/** "Reset email sent to j***@gmail.com at 10:42 · expires in 2 hours" (from the link's real expiry: "1 hour 45 minutes" later on). */
export function sentLine(sent: AdminResetResult["sent"], formatTime: (iso: string) => string, now = Date.now()) {
  const left = Math.round((Date.parse(sent.expiresAt) - now) / 60_000)
  const hours = Math.floor(left / 60)
  const rest = left % 60
  const expiry =
    left <= 0
      ? "expired"
      : left < 60 || left % 1440 === 0 || rest === 0
        ? `expires in ${durationWords(left)}`
        : `expires in ${hours} hour${hours === 1 ? "" : "s"} ${rest} minute${rest === 1 ? "" : "s"}`
  return `Reset email sent to ${sent.to} at ${formatTime(sent.at)} · ${expiry}`
}

export const resetEmailStatusLabels: Record<ResetEmailStatus, string> = {
  pending: "Waiting to send",
  sending: "Sending",
  sent: "Sent",
  failed: "Failed",
  suppressed: "Held back",
  stub: "Not sent (no email provider)",
}

export const resetLinkStateLabels: Record<ResetLinkState, string> = {
  live: "Waiting to be opened",
  used: "Used: password set",
  expired: "Expired unused",
  replaced: "Replaced or cancelled",
}
