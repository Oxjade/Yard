"use client"

import { useRef, useState } from "react"
import { toast } from "sonner"
import { CheckCircleIcon, EnvelopeSimpleIcon, KeyIcon, WarningCircleIcon } from "@phosphor-icons/react"
import { ActionErrorNote, actionError, type ActionError } from "@/components/admin/finance/reauth"
import { useAdminSession } from "@/components/admin/trust/shared"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { Bone } from "@/components/feedback/skeletons"
import { Button } from "@/components/ui/button"
import { errorMessage } from "@/lib/api/errors"
import { actionKey } from "@/lib/api/founding"
import { getSignInHelp, sendAdminPasswordReset, signInHelpKey } from "@/lib/api/sign-in-help"
import { useApi } from "@/lib/api/use-api"
import { resetEmailStatusLabels, resetLinkStateLabels, sentLine, type AdminResetResult, type ResetEmailStatus, type ResetLinkState, type SignInHelpDto, durationWords } from "@/lib/sign-in-help"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"
import { DetailSection, EmptyLine, Facts, insetClass } from "./detail-sheet"
import { formatDate, formatDateTime } from "./format"

const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" })
const hhmm = (iso: string) => `${timeFmt.format(new Date(iso))} UTC`

const emailTone: Record<ResetEmailStatus, "success" | "danger" | "info" | "muted"> = { pending: "info", sending: "info", sent: "success", failed: "danger", suppressed: "danger", stub: "danger" }
const linkTone: Record<ResetLinkState, "success" | "info" | "muted" | "attention"> = { live: "info", used: "success", expired: "attention", replaced: "muted" }

/**
 * Admin › Users › account › Sign-in (support.manage): how the person signs in and why they
 * might not be able to change their password, then "Send password reset email" inline (no
 * dialog: it changes nothing until they open the link, and they choose the password themselves).
 * While a reset email is still in the outbox the section re-fetches every few seconds, so its
 * delivery (sent, failed, bounced) shows here without a reload. src/lib/sign-in-help.ts.
 */
export function SignInSection({ userId }: { userId: string }) {
  const session = useAdminSession()
  if (!session.can("support.manage")) return null
  return <Section key={userId} userId={userId} />
}

function Section({ userId }: { userId: string }) {
  const now = useNow(30_000)
  const [inFlight, setInFlight] = useState(false)
  const q = useApi(signInHelpKey(userId), () => getSignInHelp(userId), { refreshInterval: inFlight ? 3000 : 0, revalidateOnFocus: true })
  const help = q.data
  const [sent, setSent] = useState<AdminResetResult["sent"] | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ActionError | null>(null)
  // One key per press; a retry after a dropped connection reuses it (the server sends nothing twice).
  const key = useRef(actionKey())

  const pendingEmail = !!help?.emails.some((e) => e.status === "pending" || e.status === "sending")
  if (pendingEmail !== inFlight) setInFlight(pendingEmail)

  async function send() {
    if (busy || !help?.canSend.ok) return
    setBusy(true)
    setFailure(null)
    try {
      const r = await sendAdminPasswordReset(userId, key.current)
      q.mutate(r.help)
      setSent(r.sent)
      key.current = actionKey()
      toast.success(r.sent.created ? "Reset email sent" : "That reset email already went out", { description: r.sent.created ? `To ${r.sent.to}. Recorded in the audit log.` : "Nothing was sent twice." })
    } catch (cause) {
      key.current = actionKey()
      setFailure(actionError(cause, "The reset email couldn't be sent. Try again."))
      void q.revalidate()
    } finally {
      setBusy(false)
    }
  }

  return (
    <DetailSection title="Sign-in" aside={help ? <span className="text-[11px] text-ink-3 tabular">{help.adminSends.lastHour} of {help.adminSends.limit} resets this hour</span> : null}>
      {!help ? (
        q.error ? (
          <div role="alert" className={cn("grid gap-2 px-3 py-2.5 text-[12.5px] text-danger", insetClass)}>
            <p>{errorMessage(q.error, "Couldn't load how this account signs in.")}</p>
            <Button type="button" size="sm" variant="secondary" className="w-fit" onClick={() => void q.revalidate()}>
              Try again
            </Button>
          </div>
        ) : (
          <div aria-busy role="status" className="grid gap-2">
            <span className="sr-only">Loading how this account signs in</span>
            <Bone className="h-12 w-full rounded-[10px]" />
            <Bone className="h-24 w-full rounded-[10px]" />
          </div>
        )
      ) : (
        <Body help={help} now={now} sent={sent} busy={busy} failure={failure} onSend={() => void send()} />
      )}
    </DetailSection>
  )
}

function Body({ help, now, sent, busy, failure, onSend }: { help: SignInHelpDto; now: number | null; sent: AdminResetResult["sent"] | null; busy: boolean; failure: ActionError | null; onSend: () => void }) {
  const providers = [...new Set(help.providers.map((p) => p.label))]
  const locked = help.lockedUntil && (!now || Date.parse(help.lockedUntil) > now)
  const SummaryIcon = help.summary.tone === "ok" ? CheckCircleIcon : WarningCircleIcon
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5">
      <p role="status" className={cn("flex items-start gap-2.5 px-3 py-2.5 text-[13px] leading-snug", insetClass, help.summary.tone === "danger" ? "text-danger" : "text-ink")}>
        <SummaryIcon className={cn("mt-px size-4 shrink-0", help.summary.tone === "ok" ? "text-ink-2" : help.summary.tone === "warn" ? "text-violet" : "text-danger")} aria-hidden />
        <span className="min-w-0">{help.summary.text}</span>
      </p>

      <Facts
        items={[
          { label: "Password", value: help.password.set ? (help.password.updatedAt ? `Set · changed ${formatDate(help.password.updatedAt)}` : "Set") : "Not set" },
          { label: "Also signs in with", value: providers.length ? providers.join(", ") : "Nothing else" },
          { label: "Email", value: help.emailVerified ? "Verified" : "Not verified" },
          { label: "Account", value: locked ? `Locked until ${hhmm(help.lockedUntil!)}` : help.status === "active" ? (help.deletionPending ? "Deletion pending" : "Active") : help.status === "restricted" ? "Restricted" : "Suspended" },
        ]}
      />

      <div className="grid gap-1.5">
        <p className="text-[12px] text-ink-2">Reset links, last 24 hours</p>
        {help.resets.length ? (
          <ul className={cn("divide-y divide-white/[0.07]", insetClass)}>
            {help.resets.map((r) => (
              <li key={r.id} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2.5">
                <span className="flex min-w-0 items-center gap-2.5">
                  <KeyIcon className="size-4 shrink-0 text-ink-3" aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-[13px] text-ink">
                      <time dateTime={r.requestedAt}>{formatDateTime(r.requestedAt)}</time>
                    </span>
                    <span className="block text-[11px] text-ink-3">{r.by === "admin" ? `Sent by ${r.adminName ?? "an admin"}` : "They asked (Forgot password)"}</span>
                  </span>
                </span>
                <StatusBadge tone={linkTone[r.state]}>{resetLinkStateLabels[r.state]}</StatusBadge>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyLine icon={KeyIcon}>No reset links in the last 24 hours.</EmptyLine>
        )}
      </div>

      <div className="grid gap-1.5">
        <p className="text-[12px] text-ink-2">Reset emails</p>
        {help.emails.length ? (
          <ul className={cn("divide-y divide-white/[0.07]", insetClass)}>
            {help.emails.map((e) => (
              <li key={e.id} className="grid min-w-0 gap-1 px-3 py-2.5">
                <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <EnvelopeSimpleIcon className="size-4 shrink-0 text-ink-3" aria-hidden />
                    <time dateTime={e.at} className="text-[13px] text-ink">
                      {formatDateTime(e.at)}
                    </time>
                  </span>
                  <StatusBadge tone={emailTone[e.status]}>{resetEmailStatusLabels[e.status]}</StatusBadge>
                </span>
                {e.error && e.status !== "sent" ? <span className="pl-[26px] text-[11.5px] break-words text-ink-3">{e.status === "pending" ? `Retrying (attempt ${e.attempts}): ` : ""}{e.error}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyLine icon={EnvelopeSimpleIcon}>No reset emails to {help.email} in the outbox.</EmptyLine>
        )}
        {help.bounced ? <p className="text-[11.5px] text-danger">{help.email} is on the do-not-email list since {formatDate(help.bounced.at)} ({help.bounced.reason}).</p> : null}
      </div>

      <div className={cn("grid gap-2 px-3 py-2.5", insetClass)}>
        {sent ? (
          <p role="status" className="text-[12.5px] text-ink">
            {sentLine(sent, hhmm, Math.max(now ?? 0, Date.parse(sent.at)))}
          </p>
        ) : null}
        <p className="text-[11.5px] text-ink-3">
          Sends the same link as Forgot password, to {help.email}. It works once for {durationWords(help.ttlMinutes)} and replaces any older link. They choose the password themselves; you never see it.
        </p>
        {!help.canSend.ok ? <p className="text-[11.5px] text-ink-2">{help.canSend.reason}{help.adminSends.nextAt && help.adminSends.lastHour >= help.adminSends.limit ? ` You can send again at ${hhmm(help.adminSends.nextAt)}.` : ""}</p> : null}
        <ActionErrorNote error={failure} onReload={() => window.location.reload()} className="text-[12.5px]" />
        <Button type="button" size="sm" variant="secondary" className="h-10 w-full sm:h-8 sm:w-fit" loading={busy} disabled={busy || !help.canSend.ok} onClick={onSend}>
          <EnvelopeSimpleIcon /> {sent ? "Send another reset email" : "Send password reset email"}
        </Button>
      </div>
    </div>
  )
}
