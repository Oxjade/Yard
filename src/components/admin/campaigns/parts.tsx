"use client"

import { StatusBadge } from "@/components/dashboard/status-badge"
import { YardLogo } from "@/components/brand/yard-logo"
import type { CampaignSummaryDto } from "@/lib/api/contracts/campaigns"
import { CAMPAIGN_RULES, campaignHints, campaignStatusMeta, type CampaignStatus } from "@/lib/campaigns"
import { cn } from "@/lib/utils"

/* Small pieces shared by Admin › Push campaigns' list, composer and offer strip editor. */

export const CAMPAIGNS = "/admin/campaigns"
export const composeHref = (id: string) => `${CAMPAIGNS}/compose?id=${encodeURIComponent(id)}`

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  const m = campaignStatusMeta[status]
  return <StatusBadge tone={m.tone}>{m.label}</StatusBadge>
}

const fmt = (n: number) => n.toLocaleString("en-US")

export const shoppers = (n: number) => `${fmt(n)} ${n === 1 ? "shopper" : "shoppers"}`

/** "300 queued · 212 sent · 88 skipped", or the right words before anything was queued. */
export function statsLine(c: CampaignSummaryDto): string {
  if (c.status === "draft") return "Not sent yet"
  if (c.status === "scheduled") return c.confirmedCount != null ? `Waiting for its time · ${shoppers(c.confirmedCount)} when checked` : "Waiting for its time"
  if (c.status === "cancelled") return "Cancelled before it was queued"
  const n = c.counts
  if (!n) return ""
  const parts = [`${fmt(n.queued)} queued`, `${fmt(n.sent)} sent`]
  if (n.skipped) parts.push(`${fmt(n.skipped)} skipped`)
  if (c.status === "sending" && n.waiting) parts.push(`${fmt(n.waiting)} waiting`)
  return parts.join(" · ")
}

/** The date a row shows: when it went (or will go) out, else when it was last edited. */
export function campaignWhen(c: CampaignSummaryDto): { label: string; at: string } {
  if (c.status === "scheduled" && c.sendAt) return { label: "Goes out", at: c.firstSendAt ?? c.sendAt }
  if (c.status === "sending" && c.queuedAt) return { label: "Queued", at: c.queuedAt }
  if (c.status === "sent" && (c.finishedAt ?? c.queuedAt)) return { label: "Sent", at: (c.finishedAt ?? c.queuedAt)! }
  if (c.status === "cancelled" && c.cancelledAt) return { label: "Cancelled", at: c.cancelledAt }
  return { label: "Edited", at: c.updatedAt }
}

/** A text field in the composers and the offer strip's editor. */
export const fieldClass = "h-10 rounded-md border-white/10 bg-white/[0.02] text-[13px]"

/** A date for `<input type="datetime-local">`, in the admin's own time zone. */
export const toLocalInput = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** A radio choice drawn as a card: inside a `role="radiogroup"`. */
export function OptionCard({ on, onClick, title, body }: { on: boolean; onClick: () => void; title: string; body: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={cn(
        "grid min-h-11 content-start gap-1 rounded-[12px] border px-3 py-2.5 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-violet",
        on ? "border-violet/50 bg-purple/15" : "border-white/10 hover:bg-white/[0.03]",
      )}
    >
      <span className="flex items-center gap-2 text-[13px] text-ink">
        <span className={cn("grid size-3.5 place-items-center rounded-full border", on ? "border-violet" : "border-white/25")} aria-hidden>
          {on ? <span className="size-1.5 rounded-full bg-violet" /> : null}
        </span>
        {title}
      </span>
      <span className="text-[12px] leading-snug text-ink-3">{body}</span>
    </button>
  )
}

/** "12/120" beside a field's label. */
export function Count({ n, max }: { n: number; max: number }) {
  return (
    <span className={cn("text-xs tabular", n > max * 0.9 ? "text-ink-2" : "text-ink-3")}>
      {n}/{max}
    </span>
  )
}

/** "Tue 18 Nov, 9:30 AM" in the admin's own time zone. */
export const localTime = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })

/** Whether a promo due at `at` would wait for the morning (22:00–08:00 Lagos). */
export function inQuietHours(at: Date): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: CAMPAIGN_RULES.timeZone, hour: "numeric", hourCycle: "h23" }).format(at)) % 24
  return hour >= CAMPAIGN_RULES.quietStart || hour < CAMPAIGN_RULES.quietEnd
}

/** The rules every campaign goes out under, in the screen's words. */
export function RulesNote({ className }: { className?: string }) {
  const r = CAMPAIGN_RULES
  return (
    <ul className={cn("grid gap-1 text-[12px] leading-snug text-ink-2", className)} aria-label="How campaigns go out">
      <li className="flex gap-2">
        <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-ink-3" aria-hidden /> Only shoppers who switched on Offers &amp; picks get it, checked again right before it goes out.
      </li>
      <li className="flex gap-2">
        <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-ink-3" aria-hidden /> At most {r.perDay} promo a day and {r.perWeek} a week per shopper, campaigns and Yard&apos;s own picks together: anyone already at the limit is skipped, not sent later.
      </li>
      <li className="flex gap-2">
        <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-ink-3" aria-hidden /> Never between {r.quietStart}:00 and 0{r.quietEnd}:00 Lagos time: quiet hours hold it until 0{r.quietEnd}:00. Anything not out within {r.staleHours} hours is dropped.
      </li>
      <li className="flex gap-2">
        <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-ink-3" aria-hidden /> No prices, discounts or stock in the words: a campaign isn&apos;t re-checked before it goes out, so it can only say what stays true.
      </li>
    </ul>
  )
}

/**
 * The push as a phone shows it on the lock screen: Yard's icon, the title in bold, the message under
 * it (a phone cuts long messages, so only the first lines show). A drawing, not a render of either OS.
 */
export function PhonePreview({ title, body, url, test = false, className }: { title: string; body: string; url: string; test?: boolean; className?: string }) {
  const t = title.trim()
  const b = body.trim()
  return (
    <figure className={cn("grid gap-2", className)}>
      <div className="mx-auto w-full max-w-[340px] overflow-hidden rounded-[36px] border border-white/10 bg-[radial-gradient(120%_80%_at_30%_0%,rgba(124,92,255,0.35),transparent_60%),linear-gradient(180deg,#141414,#080808)] p-3 pt-6">
        <p className="mb-6 text-center font-display text-[2.6rem] leading-none text-white/90 tabular" aria-hidden>
          9:41
        </p>
        <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-2.5 rounded-[18px] bg-white/[0.12] p-3 backdrop-blur-sm" role="img" aria-label={`Push notification from Yard. ${t || campaignHints.title}. ${b || campaignHints.body}`}>
          <span className="row-span-2 grid size-7 place-items-center rounded-[7px] bg-black" aria-hidden>
            <YardLogo decorative className="h-auto w-[22px]" />
          </span>
          <span className="flex items-baseline justify-between gap-2 text-[11px] text-white/60" aria-hidden>
            <span className="tracking-[0.04em] uppercase">Yard</span>
            <span>now</span>
          </span>
          <span className="min-w-0" aria-hidden>
            <span className={cn("block truncate text-[13px] font-semibold text-white", !t && "text-white/40")}>
              {test ? "[Test] " : ""}
              {t || campaignHints.title}
            </span>
            <span className={cn("line-clamp-4 text-[13px] leading-snug break-words text-white/85", !b && "text-white/40")}>{b || campaignHints.body}</span>
          </span>
        </div>
        <div className="h-24" aria-hidden />
      </div>
      <figcaption className="text-center text-[11.5px] text-ink-3">
        Tapping it opens <span className="font-mono text-ink-2">{url.trim() || "/"}</span> in the app.
      </figcaption>
    </figure>
  )
}
