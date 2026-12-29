import "server-only"
import { and, eq, gt, inArray, notInArray, sql } from "drizzle-orm"
import { db, withTx } from "../db"
import { notifications } from "../db/schema"
import { emailOutbox } from "../db/schema/engagement"
import { getEnv } from "../env"
import { notifyAdmins } from "../notify"
import { NO_EMAIL_SERVICE, OUR_PROBLEMS, problemReason } from "./failure"
import { emailProvider } from "./provider"
import { TRANSACTIONAL } from "./templates"

/** An unanswered email is only an outage once it has waited this long: a short hiccup sorts itself out. */
const PATIENCE_MS = 60 * 60_000

/**
 * Why mail that has to arrive isn't going out right now, in plain words; null when it is. One email
 * the service refuses for what is in it (`content`) says nothing about the others, and neither does
 * one that gets no answer while others go out.
 */
export async function outageReason(now = new Date()): Promise<string | null> {
  const d = await db()
  const must = and(inArray(emailOutbox.category, [...TRANSACTIONAL]), notInArray(emailOutbox.template, ["newsletter", "service_notice"]))
  if (!emailProvider().live) {
    // Local work has no provider and needs none. A live server without one loses every email.
    if (getEnv().nodeEnv !== "production") return null
    const [lost] = await d
      .select({ id: emailOutbox.id })
      .from(emailOutbox)
      .where(and(eq(emailOutbox.status, "stub"), must, sql`${emailOutbox.createdAt} > ${new Date(now.getTime() - 24 * PATIENCE_MS).toISOString()}::timestamptz`))
      .limit(1)
    return lost ? NO_EMAIL_SERVICE : null
  }
  const waiting = await d
    .select({ problem: emailOutbox.problem, since: sql<string>`min(${emailOutbox.createdAt})::text` })
    .from(emailOutbox)
    .where(and(eq(emailOutbox.status, "pending"), must, inArray(emailOutbox.problem, [...OUR_PROBLEMS, "busy"])))
    .groupBy(emailOutbox.problem)
  const ours = OUR_PROBLEMS.find((p) => waiting.some((w) => w.problem === p))
  if (ours) return problemReason[ours]
  const anHourAgo = new Date(now.getTime() - PATIENCE_MS)
  if (!waiting.some((w) => new Date(w.since) < anHourAgo)) return null
  const [sent] = await d.select({ id: emailOutbox.id }).from(emailOutbox).where(and(eq(emailOutbox.status, "sent"), must, gt(emailOutbox.sentAt, anHourAgo))).limit(1)
  return sent ? null : problemReason.busy
}

/**
 * Tells the admins who watch the system (audit.view) that emails aren't going out: one notification
 * a day, however long it lasts and however often this runs (every minute, after the delivery run).
 */
export async function tellAboutOutage(now = new Date()): Promise<boolean> {
  const reason = await outageReason(now)
  if (!reason) return false
  const key = `email-outage:${now.toISOString().slice(0, 10)}`
  return withTx(async (tx) => {
    const [told] = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.recipientKind, "admin"), eq(notifications.eventKey, key)))
      .limit(1)
    if (told) return false
    return (await notifyAdmins("audit.view", { key, template: "email.outage", vars: { reason }, href: "/admin/health" })).length > 0
  })
}
