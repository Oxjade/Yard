"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { BellRingingIcon, CopyIcon, PencilSimpleIcon, PlusIcon, XCircleIcon } from "@phosphor-icons/react"
import { EmptyState } from "@/components/dashboard/empty-state"
import { MetricTile } from "@/components/dashboard/metric-tile"
import { ListSkeleton } from "@/components/feedback/skeletons"
import { AdminPageHead } from "@/components/admin/marketplace/page-head"
import { ActionBar, DetailSection, DetailSheet, Facts } from "@/components/admin/marketplace/detail-sheet"
import { useLast } from "@/components/admin/marketplace/use-last"
import { useSearchParam, writeParams } from "@/components/admin/marketplace/url-state"
import { Segmented } from "@/components/admin/ui/segmented"
import { LoadError, ServerActivity, TrustGate, useAdminSession } from "@/components/admin/trust/shared"
import { Button } from "@/components/ui/button"
import type { CampaignDetailDto, CampaignSummaryDto } from "@/lib/api/contracts/campaigns"
import { errorMessage } from "@/lib/api/errors"
import { campaignKeys, cancelCampaign, createCampaign, getCampaign, listCampaigns } from "@/lib/api/campaigns"
import { revalidatePrefix, useApi } from "@/lib/api/use-api"
import { campaignSkipLabels, type CampaignSkipReason, type CampaignStatus } from "@/lib/campaigns"
import { cn } from "@/lib/utils"
import { CampaignStatusBadge, campaignWhen, composeHref, localTime, PhonePreview, RulesNote, shoppers, statsLine } from "./parts"
import { OfferStripEditor } from "./offer-strip-editor"

/*
 * Admin › Push campaigns (comms.newsletter): every campaign by status, with its numbers. A draft
 * opens the composer; anything else opens the detail panel: the push as it went out, queued / sent
 * / skipped (with why), the activity log, Cancel for a scheduled one, and Copy to a new draft.
 * Under the list, the marketplace's offer strip (offer-strip-editor.tsx, /admin/campaigns#offer-strip).
 */

type Filter = CampaignStatus | "all"
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "draft", label: "Drafts" },
  { value: "scheduled", label: "Scheduled" },
  { value: "sending", label: "Sending" },
  { value: "sent", label: "Sent" },
]
const isFilter = (v: string | null): v is Filter => FILTERS.some((f) => f.value === v) || v === "cancelled"

export function CampaignListView() {
  const { can } = useAdminSession()
  const router = useRouter()
  const [creating, setCreating] = useState(false)
  const create = async () => {
    setCreating(true)
    try {
      const r = await createCampaign()
      revalidatePrefix(campaignKeys.list)
      router.push(composeHref(r.campaign.id))
    } catch (e) {
      toast.error(errorMessage(e, "The draft couldn't be created. Try again."))
      setCreating(false)
    }
  }
  return (
    <div className="@container grid gap-3">
      <AdminPageHead
        live
        title="Push campaigns"
        description="A push from Yard to shoppers who switched on Offers & picks: you write the title, the line under it and where it opens. It goes out through the same rules as Yard's own picks."
        note={<RulesNote />}
        actions={
          can("comms.newsletter") ? (
            <Button size="sm" variant="primary" className="h-10 sm:h-9" loading={creating} onClick={() => void create()}>
              <PlusIcon /> New push
            </Button>
          ) : undefined
        }
      />
      <TrustGate feature="Push campaigns" anyOf={["comms.newsletter"]}>
        <Workspace onCreate={() => void create()} creating={creating} />
        <OfferStripEditor />
      </TrustGate>
    </div>
  )
}

function Workspace({ onCreate, creating }: { onCreate: () => void; creating: boolean }) {
  const router = useRouter()
  const statusParam = useSearchParam("status")
  const status: Filter = isFilter(statusParam) ? statusParam : "all"
  const open = useSearchParam("campaign")
  const list = useApi(campaignKeys.list, () => listCampaigns(), { refreshInterval: 5000 })
  const all = list.data?.items ?? []
  const items = status === "all" ? all : all.filter((c) => c.status === status)
  const counts = list.data?.counts

  return (
    <>
      <div className="grid gap-3 rounded-[20px] border border-[var(--admin-hairline)] p-3 sm:p-4 md:p-5">
        <div className="rail overflow-x-auto">
          <Segmented
            label="Campaign status"
            size="sm"
            value={status === "cancelled" ? "all" : status}
            onChange={(v) => writeParams({ status: v === "all" ? null : v, campaign: null })}
            loading={!counts}
            options={FILTERS.map((f) => ({ ...f, count: f.value === "all" ? undefined : counts?.[f.value as CampaignStatus], countTone: f.value === "sending" || f.value === "scheduled" ? ("attention" as const) : ("neutral" as const) }))}
          />
        </div>
        {list.isLoading && !list.data ? (
          <ListSkeleton rows={5} />
        ) : list.error && !list.data ? (
          <LoadError error={list.error} onRetry={() => void list.revalidate()} what="campaigns" />
        ) : !items.length ? (
          <EmptyState
            icon={BellRingingIcon}
            title={status === "all" ? "No push campaigns yet" : `No ${FILTERS.find((f) => f.value === status)?.label.toLowerCase() ?? "campaigns"}`}
            body={status === "all" ? "Start one: write the push, check who it reaches and send yourself a test first." : "Campaigns show up here as they move along."}
            action={
              status === "all" ? (
                <Button size="sm" variant="secondary" loading={creating} onClick={onCreate}>
                  <PlusIcon /> New push
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="hidden grid-cols-[minmax(0,1fr)_minmax(0,170px)_120px_minmax(0,220px)] gap-3 px-2.5 pb-1 text-[11px] tracking-[0.08em] text-ink-3 uppercase @3xl:grid" aria-hidden>
              <span>Push</span>
              <span>Audience</span>
              <span>Status</span>
              <span>Results</span>
            </div>
            <ul className="grid gap-0.5" aria-label="Campaigns">
              {items.map((c) => (
                <li key={c.id}>
                  <Row c={c} selected={c.id === open} onOpen={() => (c.status === "draft" ? router.push(composeHref(c.id)) : writeParams({ campaign: c.id }))} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <CampaignDetail id={open} onChanged={() => void list.revalidate()} />
    </>
  )
}

function Row({ c, selected, onOpen }: { c: CampaignSummaryDto; selected: boolean; onOpen: () => void }) {
  const when = campaignWhen(c)
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-lg px-2.5 py-2.5 text-left transition-colors focus-visible:bg-white/[0.05] focus-visible:outline-none @3xl:grid-cols-[minmax(0,1fr)_minmax(0,170px)_120px_minmax(0,220px)]",
        selected ? "bg-purple/15" : "hover:bg-white/[0.04]",
      )}
    >
      <span className="min-w-0">
        <span className="block truncate text-sm text-ink">{c.title || "Untitled push"}</span>
        <span className="mt-0.5 block truncate text-[12px] text-ink-3">
          {c.body ? `${c.body} · ` : ""}
          {when.label} <time dateTime={when.at}>{localTime(when.at)}</time>
        </span>
      </span>
      <span className="row-start-2 min-w-0 truncate text-[12px] text-ink-2 @3xl:row-start-auto">{c.audience.label}</span>
      <span className="col-start-2 row-start-1 justify-self-end @3xl:col-start-auto @3xl:row-start-auto @3xl:justify-self-start">
        <CampaignStatusBadge status={c.status} />
      </span>
      <span className="col-span-2 min-w-0 text-[12px] text-ink-3 tabular @3xl:col-span-1">{statsLine(c)}</span>
    </button>
  )
}

function CampaignDetail({ id, onChanged }: { id: string | null; onChanged: () => void }) {
  const router = useRouter()
  const q = useApi(id ? campaignKeys.one(id) : null, () => getCampaign(id!), { keepPrevious: false, refreshInterval: 5000 })
  const current = q.data?.campaign && q.data.campaign.id === id ? q.data.campaign : null
  const c = useLast(current)
  const { can } = useAdminSession()
  const [busy, setBusy] = useState<"cancel" | "copy" | null>(null)
  const close = () => writeParams({ campaign: null })

  const cancel = async () => {
    if (!c) return
    setBusy("cancel")
    try {
      const r = await cancelCampaign(c.id)
      q.mutate(() => r)
      onChanged()
      toast("Campaign cancelled", { description: "Nothing was queued, so nobody gets it." })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  /** A new draft with the same words and audience, to fix and send again. */
  const copy = async () => {
    if (!c) return
    setBusy("copy")
    try {
      const r = await createCampaign({ title: c.title, body: c.body, url: c.url, audience: c.audience.type, city: c.audience.city })
      revalidatePrefix(campaignKeys.list)
      router.push(composeHref(r.campaign.id))
    } catch (e) {
      toast.error(errorMessage(e, "The copy couldn't be made. Try again."))
      setBusy(null)
    }
  }

  const copyAction = { key: "copy", label: busy === "copy" ? "Copying…" : "Copy to a new draft", icon: CopyIcon, variant: "secondary" as const, onSelect: () => void copy() }

  return (
    <DetailSheet
      open={!!id}
      onOpenChange={(o) => !o && close()}
      title={c ? c.title || "Untitled push" : q.error ? "Campaign" : "Loading…"}
      recordKey={id ?? undefined}
      description={c ? `Push to ${c.audience.label.toLowerCase()}` : undefined}
      badges={c ? <CampaignStatusBadge status={c.status} /> : null}
      actions={
        c && can("comms.newsletter") ? (
          c.status === "scheduled" ? (
            <ActionBar
              note={c.firstSendAt ? `Goes out ${localTime(c.firstSendAt)}. Until then you can cancel it; once it's queued it can't be.` : undefined}
              actions={[{ key: "cancel", label: busy === "cancel" ? "Cancelling…" : "Cancel campaign", icon: XCircleIcon, variant: "destructive", onSelect: () => void cancel() }, copyAction]}
            />
          ) : c.status === "draft" ? (
            <ActionBar actions={[{ key: "edit", label: "Open the composer", icon: PencilSimpleIcon, variant: "secondary", onSelect: () => router.push(composeHref(c.id)) }]} />
          ) : (
            <ActionBar note={c.status === "sending" ? "It's in the outbox now, so it can't be cancelled." : undefined} actions={[copyAction]} />
          )
        ) : null
      }
    >
      {q.error && !c ? <LoadError error={q.error} onRetry={() => void q.revalidate()} what="this campaign" /> : !c || (id && !current && q.isLoading) ? <ListSkeleton rows={4} /> : <DetailBody c={c} />}
    </DetailSheet>
  )
}

function DetailBody({ c }: { c: CampaignDetailDto }) {
  const n = c.counts
  const fmt = (x: number) => x.toLocaleString("en-US")
  const reasons = n ? (Object.entries(n.skippedBy) as [CampaignSkipReason, number][]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]) : []
  return (
    <>
      {n ? (
        <div className="grid grid-cols-2 gap-2">
          <MetricTile density="dense" label="Sent" value={n.sent} format={fmt} hint={`of ${fmt(n.queued)} queued`} highlight />
          <MetricTile density="dense" label={c.status === "sending" ? "Waiting" : "Skipped"} value={c.status === "sending" ? n.waiting : n.skipped} format={fmt} hint={c.status === "sending" ? `${fmt(n.skipped)} skipped so far` : "Over a cap, opted out since, or too late"} />
        </div>
      ) : null}
      {c.status === "sending" && n ? (
        <div className="grid gap-1.5" role="status">
          <div className="flex items-center justify-between text-[12px] text-ink-2">
            <span>{c.firstSendAt && c.sendAt && c.firstSendAt !== c.sendAt ? `Held by quiet hours until ${localTime(c.firstSendAt)}` : "Going out with the 5-minute tick"}</span>
            <span className="tabular">
              {fmt(n.sent + n.skipped)} / {fmt(n.queued)}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
            <div className="h-full rounded-full bg-violet transition-[width] duration-500" style={{ width: `${n.queued ? Math.round(((n.sent + n.skipped) / n.queued) * 100) : 0}%` }} />
          </div>
          <p className="text-[11.5px] text-ink-3">Up to 2,000 shoppers go out every 5 minutes. Nobody gets it twice.</p>
        </div>
      ) : null}
      <PhonePreview title={c.title} body={c.body} url={c.url} />
      <Facts
        items={[
          { label: "Audience", value: c.audience.label },
          { label: "Opens", value: <span className="font-mono">{c.url}</span> },
          ...(c.sendAt ? [{ label: c.status === "scheduled" ? "Goes out" : c.status === "cancelled" ? "Was due" : "Sent from", value: localTime(c.firstSendAt ?? c.sendAt) }] : []),
          ...(c.confirmedCount != null ? [{ label: "Checked count", value: shoppers(c.confirmedCount) }] : []),
          ...(c.queuedAt ? [{ label: "Queued", value: localTime(c.queuedAt) }] : []),
          ...(c.finishedAt ? [{ label: "Finished", value: localTime(c.finishedAt) }] : []),
          ...(c.cancelledAt ? [{ label: "Cancelled", value: localTime(c.cancelledAt) }] : []),
          ...(c.sentBy ? [{ label: c.status === "scheduled" || c.status === "cancelled" ? "Scheduled by" : "Sent by", value: c.sentBy }] : []),
        ]}
      />
      {reasons.length ? (
        <DetailSection title="Why some didn't get it">
          <ul className="divide-y divide-white/[0.07] rounded-[12px] border border-white/[0.07]">
            {reasons.map(([k, v]) => (
              <li key={k} className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px]">
                <span className="text-ink-2">{campaignSkipLabels[k]}</span>
                <span className="text-ink tabular">{fmt(v)}</span>
              </li>
            ))}
          </ul>
        </DetailSection>
      ) : null}
      <DetailSection title="Activity">
        <ServerActivity subjectIds={[c.id]} empty="No activity recorded yet." />
      </DetailSection>
    </>
  )
}
