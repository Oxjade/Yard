"use client"

import { useState } from "react"
import { ChatTextIcon, CheckIcon, DownloadSimpleIcon } from "@phosphor-icons/react"
import { toast } from "sonner"
import { AdminPageHead, PanelRail } from "@/components/admin/marketplace/page-head"
import { useSearchParam, writeParams } from "@/components/admin/marketplace/url-state"
import { formatDateTime } from "@/components/admin/marketplace/format"
import { Reveal } from "@/components/admin/ui/motion"
import { Panel } from "@/components/admin/ui/panel"
import { Segmented } from "@/components/admin/ui/segmented"
import { EmptyState } from "@/components/dashboard/empty-state"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { relativeTime } from "@/components/feedback/notification-bell"
import { ListSkeleton } from "@/components/feedback/skeletons"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { useAsyncAction } from "@/hooks/use-async-action"
import { adminKeys } from "@/lib/api/admin"
import { FEEDBACK_FILTERS, type AdminFeedbackResult, type AdminFeedbackRow, type FeedbackFilter } from "@/lib/api/contracts/feedback"
import { errorMessage } from "@/lib/api/errors"
import { listFeedback, markFeedbackRead } from "@/lib/api/feedback"
import { revalidatePrefix, useApi } from "@/lib/api/use-api"
import { byNewest, refreshedFeed, withOlderPage, type HeldFeed } from "@/lib/feedback-feed"
import { answerAboutLabels, feedbackKindLabels, orderAnswerLabels, type AnswerAbout, type FeedbackRowKind } from "@/lib/feedback"
import { cn } from "@/lib/utils"
import { LoadError, TrustGate } from "./shared"

/*
 * Control Center › Feedback: what shoppers said about delivered pieces and what anyone sent with
 * "Send feedback", newest first (GET /api/admin/feedback). Reading is all there is to do here:
 * nobody is answered from this page, so a person who needs help is in Support.
 */

const KIND_LABEL: Record<FeedbackRowKind, string> = { order: "Order", ...feedbackKindLabels }
const FILTER_LABEL: Record<FeedbackFilter, string> = { all: "All", order: "Orders", idea: "Ideas", problem: "Problems", praise: "Praise" }
const DEVICE_LABEL: Record<string, string> = { phone: "Phone", tablet: "Tablet", desktop: "Desktop", iphone_app: "iPhone app", android_app: "Android app" }
const isFilter = (v: string | null): v is FeedbackFilter => (FEEDBACK_FILTERS as readonly string[]).includes(v ?? "")

export function FeedbackView() {
  return (
    <Reveal ssrVisible className="@container grid gap-3">
      <TrustGate feature="Feedback" anyOf={["support.manage"]}>
        <FeedbackBody />
      </TrustGate>
    </Reveal>
  )
}

function FeedbackBody() {
  const linked = useSearchParam("kind")
  const kind: FeedbackFilter = isFilter(linked) ? linked : "all"
  const unread = useSearchParam("unread") === "1"
  const query = `kind=${kind}${unread ? "&unread=1" : ""}`
  return (
    <div className="grid gap-3">
      <AdminPageHead
        live
        title="Feedback"
        description="How shoppers find what they bought, and the ideas, problems and praise people send."
        actions={
          <Button asChild variant="secondary" size="sm" className="h-10 sm:h-8">
            <a href={`/api/admin/feedback?${query}&format=csv`} download>
              <DownloadSimpleIcon aria-hidden />
              CSV
            </a>
          </Button>
        }
      />
      <Feed key={query} kind={kind} unread={unread} />
    </div>
  )
}

function Feed({ kind, unread }: { kind: FeedbackFilter; unread: boolean }) {
  const q = useApi(`admin:feedback:${kind}:${unread}`, () => listFeedback({ kind, unread }), { refreshInterval: 60_000 })
  // The first page refreshes on its own; the list takes it in without losing what it already shows.
  const [held, setHeld] = useState<(HeldFeed<AdminFeedbackRow> & { from: AdminFeedbackRow[] }) | null>(null)
  if (q.data && held?.from !== q.data.items) setHeld({ from: q.data.items, ...refreshedFeed(held, q.data) })
  // Marked here: a row stays where it is, even under "Unread only", until the page is opened again.
  const [marked, setMarked] = useState<Record<string, boolean>>({})
  const [kept, setKept] = useState<AdminFeedbackRow[]>([])

  const seen = new Set<string>()
  const rows = [...(held?.items ?? []), ...kept]
    .filter((r) => !seen.has(r.id) && !!seen.add(r.id))
    .map((r) => (r.id in marked ? { ...r, read: marked[r.id] } : r))
    .sort(byNewest)
  const next = held?.next ?? null
  const waiting = rows.filter((r) => !r.read).map((r) => r.id)

  const loadMore = useAsyncAction(async () => {
    const page = await listFeedback({ kind, unread, cursor: next! })
    setHeld((cur) => cur && { ...cur, ...withOlderPage(cur, next!, page) })
  })

  async function mark(ids: string[], read: boolean) {
    const now = Object.fromEntries(ids.map((id) => [id, read]))
    if (unread) setKept((cur) => [...cur, ...rows.filter((r) => ids.includes(r.id) && !cur.some((k) => k.id === r.id))])
    setMarked((m) => ({ ...m, ...now }))
    try {
      for (let i = 0; i < ids.length; i += 200) {
        const { unread: counts } = await markFeedbackRead(ids.slice(i, i + 200), read)
        q.mutate((cur) => ({ ...(cur as AdminFeedbackResult), unread: counts }))
      }
      void revalidatePrefix(adminKeys.counts)
    } catch (e) {
      setMarked((m) => ({ ...m, ...Object.fromEntries(ids.map((id) => [id, !read])) }))
      toast.error("That wasn't saved", { description: errorMessage(e) })
    }
  }
  const markAll = useAsyncAction(() => mark(waiting, true))

  return (
    <Panel title="What people said" description="Newest first. The numbers are unread." className="rounded-[20px]" bodyClassName="px-0 pb-0 md:px-0 md:pb-0">
      <PanelRail value={kind}>
        <Segmented size="sm" label="Kind" value={kind} onChange={(v) => writeParams({ kind: v === "all" ? null : v })} loading={!q.data} options={FEEDBACK_FILTERS.map((f) => ({ value: f, label: FILTER_LABEL[f], count: q.data?.unread[f] ?? 0 }))} />
      </PanelRail>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-3 px-4 pb-3 md:px-5">
        <div className="flex items-center gap-2.5">
          <Switch id="feedback-unread" checked={unread} onCheckedChange={(v) => writeParams({ unread: v ? "1" : null })} />
          <Label htmlFor="feedback-unread" className="text-[13px] font-normal text-ink-2">
            Unread only
          </Label>
        </div>
        {waiting.length ? (
          <Button type="button" variant="secondary" size="sm" className="h-10 sm:h-8" loading={markAll.pending} onClick={() => void markAll.run()}>
            <CheckIcon aria-hidden /> Mark {waiting.length === 1 ? "it" : `these ${waiting.length}`} as read
          </Button>
        ) : null}
      </div>
      <div className="border-t border-[var(--admin-hairline)] px-4 md:px-5">
        {q.error && !q.data ? (
          <div className="py-5">
            <LoadError error={q.error} onRetry={() => void q.revalidate()} what="the feedback" />
          </div>
        ) : !q.data ? (
          <div className="py-4">
            <ListSkeleton rows={5} />
          </div>
        ) : !rows.length ? (
          <div className="py-5">
            <EmptyState icon={ChatTextIcon} title={unread ? "Nothing unread" : "No feedback yet"} body={unread ? "Everything here has been read." : "Answers about delivered orders and feedback people send appear here."} />
          </div>
        ) : (
          <ul className="divide-y divide-[var(--admin-hairline)]">
            {rows.map((r) => (
              <Row key={r.id} r={r} onRead={(read) => void mark([r.id], read)} />
            ))}
          </ul>
        )}
      </div>
      {next ? (
        <div className="grid justify-items-center gap-2 border-t border-[var(--admin-hairline)] p-4">
          <Button size="sm" variant="secondary" className="h-10 sm:h-9" loading={loadMore.pending} onClick={() => void loadMore.run()}>
            Load more
          </Button>
          {loadMore.error ? (
            <p role="alert" className="text-center text-[12px] text-danger">
              {loadMore.error}
            </p>
          ) : null}
        </div>
      ) : null}
    </Panel>
  )
}

function Row({ r, onRead }: { r: AdminFeedbackRow; onRead: (read: boolean) => void }) {
  const about = r.about.map((a) => answerAboutLabels[a as AnswerAbout] ?? a).join(", ")
  const sender = r.from.kind === "brand" ? `${r.from.name ?? "A brand"} (brand)` : r.from.kind === "anon" ? "Signed out" : (r.from.name ?? "A shopper")
  return (
    <li className="flex items-start gap-3 py-4">
      <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", !r.read && "bg-violet")} />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-ink">
          <StatusBadge tone={r.kind === "problem" ? "attention" : "muted"}>{KIND_LABEL[r.kind]}</StatusBadge>
          {r.answer ? <span className="font-medium">{orderAnswerLabels[r.answer]}</span> : null}
          {r.piece ? <span className="min-w-0 break-words text-ink-2">{r.piece}{r.brand ? `, ${r.brand.name}` : ""}</span> : null}
          {r.read ? null : <span className="sr-only">Unread</span>}
        </p>
        {about ? <p className="mt-1.5 text-[13px] text-ink-2">{about}</p> : null}
        {r.message ? <p className="mt-1.5 max-w-prose text-[14px] leading-relaxed break-words whitespace-pre-line text-ink">{r.message}</p> : null}
        <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-ink-3">
          <time dateTime={r.at} title={formatDateTime(r.at)}>
            {relativeTime(r.at)}
          </time>
          <span className="min-w-0 break-words">{sender}</span>
          {r.from.email ? (
            <a href={`mailto:${r.from.email}`} className="min-w-0 break-all hover:text-ink hover:underline">
              {r.from.email}
            </a>
          ) : null}
          {r.orderReference ? <span className="tabular">{r.orderReference}</span> : null}
          {r.device ? <span>{DEVICE_LABEL[r.device] ?? r.device}</span> : null}
        </p>
      </div>
      <Button type="button" variant="ghost" size="sm" className="-mt-2 -mr-2 h-10 shrink-0 text-[12px] sm:-mt-1 sm:h-8" onClick={() => onRead(!r.read)}>
        {r.read ? "Mark unread" : "Mark read"}
      </Button>
    </li>
  )
}
