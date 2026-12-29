/**
 * Why a provider didn't take an email, and what happens to the row then (docs/DEPLOY.md › Email).
 * No server-only import, so `tsx --test` can load it.
 *
 *  - "address": the recipient is wrong or can't get mail. Nothing will change that: it fails at once.
 *  - "account": our key or account was refused. "sender": the address we send from isn't verified.
 *    "quota": today's or this month's sending limit is used up. None of these is the recipient's
 *    fault and someone at Yard can fix them, so an order, payout or account email waits for it.
 *  - "content": the provider refused what we sent, and doesn't say the address is why.
 *  - "busy": no answer, or one that says try again (a timeout, 5xx, a rate limit).
 */
export const SEND_PROBLEMS = ["address", "content", "account", "sender", "quota", "busy"] as const
export type SendProblem = (typeof SEND_PROBLEMS)[number]
export const isSendProblem = (x: unknown): x is SendProblem => (SEND_PROBLEMS as readonly unknown[]).includes(x)

/** Problems with Yard's own side of the email service: every email meets them, not one address. */
export const OUR_PROBLEMS: readonly SendProblem[] = ["account", "sender", "quota"]

const HOUR = 3600_000
/** How long a transactional email is kept for a problem that isn't its recipient's fault. */
export const KEEP_MS = 72 * HOUR
/** Other email (reminders, drops, campaigns): this many tries, then it fails. */
export const MAX_ATTEMPTS = 6
/** Minutes to the next try, by tries so far. The last one repeats. */
const WAIT_MIN = [1, 5, 15, 30, 60]
const OPTIONAL_WAIT_MIN = [1, 5, 30, 120, 720]

/** What a row does after a try that didn't go out: fail, or wait this long and try again. */
export function afterFailure(x: { problem: SendProblem; transactional: boolean; attempts: number; ageMs: number }): { fail: true } | { fail: false; waitMs: number } {
  if (x.problem === "address") return { fail: true }
  if (!x.transactional) {
    if (x.attempts >= MAX_ATTEMPTS || x.problem === "content") return { fail: true }
    return { fail: false, waitMs: OPTIONAL_WAIT_MIN[Math.min(x.attempts, OPTIONAL_WAIT_MIN.length) - 1] * 60_000 }
  }
  if (x.ageMs >= KEEP_MS) return { fail: true }
  return { fail: false, waitMs: WAIT_MIN[Math.min(x.attempts, WAIT_MIN.length) - 1] * 60_000 }
}

const text = (v: unknown) => (typeof v === "string" ? v : "")

const RESEND_ACCOUNT = new Set(["missing_api_key", "restricted_api_key", "invalid_api_key", "suspended_api_key", "invalid_access", "invalid_permission"])
const RESEND_QUOTA = new Set(["monthly_quota_exceeded", "daily_quota_exceeded", "email_above_quota", "run_quota_exceeded"])
/** "Invalid `to` field", "the recipient address…": the address is what's wrong. */
const ABOUT_TO = /(?:[`'"]to[`'"]|\brecipients?\b|\bto (?:field|address)\b)/i
/** "The x.com domain is not verified", "verify a domain", "Invalid `from` field": our sender is what's wrong. */
const ABOUT_FROM = /(?:domain is not verified|verify (?:a|your) domain|[`'"]from[`'"]|\bfrom (?:field|address)\b|sender signature)/i

/** A Resend answer that isn't a success: { statusCode, name, message }. */
export function resendProblem(status: number, body: { name?: unknown; message?: unknown } | null): SendProblem {
  const name = text(body?.name).toLowerCase()
  const message = text(body?.message)
  if (status === 408 || status >= 500 || status < 400) return "busy"
  if (RESEND_QUOTA.has(name)) return "quota"
  if (RESEND_ACCOUNT.has(name) || status === 401) return "account"
  if (name === "invalid_from_address" || ABOUT_FROM.test(message)) return "sender"
  if (status === 403) return "account"
  if (status === 429) return /quota|daily|monthly/i.test(message) ? "quota" : "busy"
  if (name === "concurrent_idempotent_requests") return "busy"
  if ((status === 400 || status === 422) && ABOUT_TO.test(message)) return "address"
  return "content"
}

/** A Postmark answer that isn't a success: { ErrorCode, Message } (their API error codes). */
export function postmarkProblem(status: number, body: { ErrorCode?: unknown; Message?: unknown } | null): SendProblem {
  const code = Number(body?.ErrorCode)
  const message = text(body?.Message)
  if (status === 408 || status === 429 || status >= 500 || status < 400) return "busy"
  if (code === 406) return "address" // inactive: it bounced or complained before
  if (code === 405) return "quota" // the account can't send any more this month
  if (code === 400 || code === 401) return "sender" // the sender signature isn't there, or isn't confirmed
  if (status === 401 || status === 403 || [10, 412, 413].includes(code)) return "account"
  if (ABOUT_FROM.test(message)) return "sender"
  if (code === 300 && ABOUT_TO.test(message)) return "address"
  return "content"
}

/** The problem in plain words for Yard's team (the bell, an order's Messages). */
export const problemReason: Record<SendProblem, string> = {
  address: "The address doesn't accept email.",
  content: "The email service refused this email.",
  account: "The email service didn't accept Yard's account or key.",
  sender: "The address Yard sends from isn't verified with the email service.",
  quota: "The email service's sending limit is used up.",
  busy: "The email service isn't answering.",
}
export const NO_EMAIL_SERVICE = "No email service is set up on the server."

/** Written while no email service was set up, and not too old to go out once there is one (index.ts requeueStubbed). */
export const waitsForService = (row: { status: string; createdAt: Date }, now = Date.now()) => row.status === "stub" && now - row.createdAt.getTime() < KEEP_MS

/** Why an email didn't go out (or is waiting), in plain words. Rows from before `problem` was kept are read from the error text of that time ("resend 403: …"). */
export function whyNotSent(row: { status: string; problem: string | null; lastError: string | null }): string | null {
  if (row.status === "sent") return null
  if (isSendProblem(row.problem)) return problemReason[row.problem]
  const waiting = row.status === "pending" || row.status === "sending"
  const e = row.lastError ?? ""
  if (row.status === "stub" || /^No email provider is configured/i.test(e)) return NO_EMAIL_SERVICE
  if (row.status === "suppressed") return "An earlier email to this address bounced or was reported as spam, so Yard stopped sending to it."
  const said = /^(resend|postmark)(?: (\d{3}))?: ([\s\S]*)$/.exec(e)
  if (said) {
    const [, provider, status, message] = said
    if (!status) return problemReason.busy
    return problemReason[provider === "resend" ? resendProblem(Number(status), { message }) : postmarkProblem(Number(status), { Message: message })]
  }
  if (waiting) return null
  if (/recipient address isn't valid/i.test(e)) return "The address isn't a valid email address."
  return "Yard couldn't write this email."
}

/** Addresses in a provider's own words, masked: its errors can quote the account owner's or the recipient's. */
export const maskAddresses = (s: string) => s.replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, "$1•••@$2")

/** "a•••@gmail.com", for screens that must show whom an email went to without giving the address away. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@")
  return at < 1 ? "•••" : `${[...email][0]}•••${email.slice(at)}`
}
