/**
 * When Yard asks the provider about a payment nobody has confirmed (settle.ts; docs/BACHS.md › When
 * a payment is confirmed). No I/O and no "server-only", so tests run it as it is.
 */

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN

/** The first question comes this long after the payment page opened. */
export const FIRST_ASK_MS = 60 * SEC
/** Every minute this long, then every 5 minutes. */
const EAGER_MS = 15 * MIN
/** A checkout that ended without payment is asked about once an hour this long: a bank transfer can still land. */
export const ASK_CLOSED_MS = 24 * HOUR
/** A payment held for review is asked about once an hour this long: the provider may settle it. */
export const ASK_REVIEW_MS = 72 * HOUR
/** How long past its hold a checkout is kept while the provider says the money is on its way. */
export const MONEY_ON_THE_WAY_MS = 2 * HOUR
/** The job runs every minute give or take a little; this keeps "every 5 minutes" from slipping to every 6. */
const SLACK_MS = 10 * SEC

/**
 * `open`: the page is open and waiting (`since`: when it opened). `closed`: the checkout ended without
 * payment; `review`: held for a person (`since`: when that happened; it was asked about just then).
 */
export type Asking = { kind: "open" | "closed" | "review"; since: number }

/** Whether it is time to ask. `askedAt`: the last time this process did, null when it hasn't (a restart asks at once, never too early). */
export function askDue(a: Asking, askedAt: number | null, now: number): boolean {
  const age = now - a.since
  if (a.kind === "open") {
    if (age < FIRST_ASK_MS) return false
    return askedAt === null || now - askedAt >= (age < EAGER_MS ? MIN : 5 * MIN) - SLACK_MS
  }
  if (age >= (a.kind === "closed" ? ASK_CLOSED_MS : ASK_REVIEW_MS)) return false
  return now - Math.max(a.since, askedAt ?? 0) >= HOUR - SLACK_MS
}
