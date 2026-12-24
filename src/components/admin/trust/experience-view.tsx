"use client"

import { useEffect, useId, useState } from "react"
import { CaretDownIcon, CheckIcon, CopyIcon, DownloadSimpleIcon, GaugeIcon, SmileyIcon, TimerIcon, WarningIcon } from "@phosphor-icons/react"
import { toast } from "sonner"
import { formatDateTime } from "@/components/admin/marketplace/format"
import { AdminPageHead, StatRow } from "@/components/admin/marketplace/page-head"
import { InPageLinks, useSearchParam, writeParams } from "@/components/admin/marketplace/url-state"
import { Reveal, RevealItem } from "@/components/admin/ui/motion"
import { Panel } from "@/components/admin/ui/panel"
import { Segmented } from "@/components/admin/ui/segmented"
import { EmptyState } from "@/components/dashboard/empty-state"
import { StatCard } from "@/components/dashboard/insight/stat-card"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { Button } from "@/components/ui/button"
import { useAsyncAction } from "@/hooks/use-async-action"
import { useNow } from "@/hooks/use-now"
import { adminKeys } from "@/lib/api/admin"
import { api } from "@/lib/api/client"
import { qualityReportResult, qualityStatusResult, type QualityFrom, type QualityProblemRow, type QualityReport, type QualityScreenRow, type QualityStatusResult } from "@/lib/api/contracts/quality"
import { errorMessage } from "@/lib/api/errors"
import { revalidatePrefix, useApi } from "@/lib/api/use-api"
import { formatNumber } from "@/lib/money"
import { problemDetail, QUALITY_GOOD_SCORE, QUALITY_MIN_VISITS, QUALITY_SLOW_MS } from "@/lib/quality"
import { cn } from "@/lib/utils"
import { LoadError, PanelList, panelRow, TrustGate } from "./shared"

/*
 * Control Center › Experience: the problems people hit and how well each screen works, noticed by
 * the website and the apps themselves (GET /api/admin/quality). People are counted; nobody is named.
 */

type Days = "1" | "7" | "30"
/** Visits are kept a day at a time, so the shortest period is yesterday and today, not the last 24 hours. */
const DAYS: { value: Days; label: string }[] = [{ value: "1", label: "Since yesterday" }, { value: "7", label: "7 days" }, { value: "30", label: "30 days" }]
const FROM: { value: QualityFrom; label: string }[] = [{ value: "all", label: "All" }, { value: "web", label: "Website" }, { value: "iphone_app", label: "iPhone" }, { value: "android_app", label: "Android" }]

const people = (n: number) => `${formatNumber(n)} ${n === 1 ? "person" : "people"}`
const times = (n: number) => `${formatNumber(n)} ${n === 1 ? "time" : "times"}`
const of100 = (n: number | null | undefined) => (n == null ? "–" : `${n} of 100`)

const ago = new Intl.RelativeTimeFormat("en-GB")
/** "last 2 hours ago", or "just now". */
function lastSeen(iso: string, now: number) {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `last ${ago.format(-minutes, "minute")}`
  if (minutes < 24 * 60) return `last ${ago.format(-Math.round(minutes / 60), "hour")}`
  return `last ${ago.format(-Math.round(minutes / (24 * 60)), "day")}`
}

export function ExperienceView() {
  return (
    <Reveal ssrVisible className="@container grid gap-3">
      <TrustGate feature="Experience" anyOf={["audit.view"]}>
        <ExperienceBody />
      </TrustGate>
    </Reveal>
  )
}

function ExperienceBody() {
  const linkedDays = useSearchParam("days")
  const linkedFrom = useSearchParam("from")
  const days = DAYS.find((d) => d.value === linkedDays)?.value ?? "7"
  const from = FROM.find((f) => f.value === linkedFrom)?.value ?? "all"
  const query = `days=${days}&from=${from}`
  const q = useApi(`admin:quality:${query}`, () => api<QualityReport>(`/api/admin/quality?${query}`, { schema: qualityReportResult }), { refreshInterval: 60_000 })
  const { revalidate } = q
  // A problem marked in one period is asked for again when another one is opened.
  useEffect(() => void revalidate(), [revalidate])

  const r = q.data
  const f = r?.figures
  const period = days === "1" ? "since yesterday" : `in the last ${days} days`
  const judged = r?.screens.filter((s) => s.visits >= QUALITY_MIN_VISITS)
  const few = r && judged ? r.screens.length - judged.length : 0
  /** Titles more than one problem has: those rows say what tells them apart. */
  const shared = new Set(r?.problems.map((p) => p.title).filter((title, i, all) => all.indexOf(title) !== i))

  /** The row stays where it is; the next refresh puts it in its new place. */
  function saved(p: QualityProblemRow, s: QualityStatusResult) {
    q.mutate((cur) => {
      const c = cur as QualityReport
      const open = c.figures.open + (s.status === p.status ? 0 : s.status === "open" ? 1 : -1)
      return { ...c, figures: { ...c.figures, open }, problems: c.problems.map((x) => (x.id === p.id ? { ...x, ...s, chip: null } : x)) }
    })
    void revalidatePrefix(adminKeys.counts)
  }

  return (
    <div className="grid gap-3">
      <AdminPageHead
        live
        title="Experience"
        description="Where Yard works well, and where people run into trouble."
        actions={
          <>
            <Segmented size="sm" label="Period" value={days} onChange={(v) => writeParams({ days: v === "7" ? null : v })} options={DAYS} />
            <Segmented size="sm" label="Website or apps" value={from} onChange={(v) => writeParams({ from: v === "all" ? null : v })} options={FROM} />
            <Button asChild variant="secondary" size="sm" className="h-10 sm:h-8">
              <a href={`/api/admin/quality?${query}&format=csv`} download={`yard-experience-${days}-days-${from}.csv`}>
                <DownloadSimpleIcon aria-hidden />
                CSV
              </a>
            </Button>
          </>
        }
      />
      {q.error && !r ? (
        <LoadError error={q.error} onRetry={() => void q.revalidate()} what="how Yard is working" />
      ) : r && !r.figures.visits && !r.problems.length ? (
        <Panel className="rounded-[20px]">
          <EmptyState icon={GaugeIcon} title="Nothing counted yet" body={`Nobody has opened Yard here ${period}. Visits and problems appear by themselves.`} />
        </Panel>
      ) : (
        <>
          <InPageLinks>
            <StatRow label="Experience figures" columns={3}>
              <RevealItem className="min-w-0">
                <StatCard surface="admin" icon={SmileyIcon} label="Visits that went well" value={f?.score ?? 0} format={() => of100(f?.score)} hint={f ? `${formatNumber(f.visits)} visits ${period}` : "Counting visits"} href="#screens" hrefLabel="Go to the screens" ready={!!r} className="h-full" />
              </RevealItem>
              <RevealItem className="min-w-0">
                <StatCard surface="admin" variant={f?.open ? "brand" : "default"} icon={WarningIcon} label="Open problems" value={f?.open ?? 0} format={formatNumber} hint="Not marked as fixed" href="#problems" hrefLabel="Go to the problems" ready={!!r} className="h-full" />
              </RevealItem>
              <RevealItem className="min-w-0">
                <StatCard surface="admin" icon={TimerIcon} label="Slow visits" value={f?.slowShare ?? 0} format={() => of100(f?.slowShare)} hint={`Waited over ${QUALITY_SLOW_MS / 1000} seconds`} href="#screens" hrefLabel="Go to the screens" ready={!!r} className="h-full" />
              </RevealItem>
            </StatRow>
          </InPageLinks>
          <PanelList
            id="problems"
            title="Problems people hit"
            description="Open ones first, the most people first."
            count={r?.problems.length}
            empty={`Nobody ran into trouble ${period}.`}
            rest={r?.moreProblems ? `And ${formatNumber(r.moreProblems)} more in the CSV.` : undefined}
          >
            {r?.problems.map((p) => (
              <Problem key={p.id} p={p} detail={shared.has(p.title) ? problemDetail(p) : null} until={r.until} onSaved={(s) => saved(p, s)} />
            ))}
          </PanelList>
          <div className="grid gap-3">
            <div id="screens" className="grid scroll-mt-24 gap-3 @4xl:grid-cols-2">
              <ScreenList title="Needs work" description={`Fewer than ${QUALITY_GOOD_SCORE} of 100 visits went well. The lowest first.`} rows={judged?.filter((s) => s.score < QUALITY_GOOD_SCORE)} empty={judged?.length ? "No screen needs work." : `No screen has ${QUALITY_MIN_VISITS} visits yet.`} />
              <ScreenList title="Works best" description={`At least ${QUALITY_GOOD_SCORE} of 100 visits went well. The highest first.`} rows={judged?.filter((s) => s.score >= QUALITY_GOOD_SCORE).sort((a, b) => b.score - a.score || b.visits - a.visits)} empty={judged?.length ? "No screen works this well yet." : `No screen has ${QUALITY_MIN_VISITS} visits yet.`} />
            </div>
            {few && judged?.length ? <p className="px-1 text-[13px] text-ink-3">{few === 1 ? "1 more screen has" : `${few} more screens have`} too few visits to judge.</p> : null}
          </div>
        </>
      )}
      <p className="px-1 text-[12px] leading-relaxed text-ink-3">
        A visit went well when the screen was there within {QUALITY_SLOW_MS / 1000} seconds and nothing went wrong on it. Left out: visits of admins and demo accounts, and to pages that don&apos;t exist. {r ? `Counted from ${formatDateTime(r.since)}. ` : ""}Updates every minute.
      </p>
    </div>
  )
}

function ScreenList({ title, description, rows, empty }: { title: string; description: string; rows?: QualityScreenRow[]; empty: string }) {
  return (
    <PanelList title={title} description={description} count={rows?.length} empty={empty}>
      {rows?.map((s) => (
        <li key={s.key} className={panelRow}>
          <span className="min-w-0">
            <span className="block truncate text-ink">{s.name}</span>
            {s.reason ? <span className="block truncate text-[11.5px] text-ink-3">{s.reason}</span> : null}
          </span>
          <span className="shrink-0 text-ink-2 tabular">{of100(s.score)}</span>
        </li>
      ))}
    </PanelList>
  )
}

/** What a developer needs, in one line. */
const technical = (p: { kind?: string; code: string | null; api?: string | null; message: string | null; where: string | null }) => [p.kind, p.code, p.api, p.message, p.where].filter(Boolean).join(" · ")

/** A tidy text to hand to a developer or an AI. */
function details(p: QualityProblemRow) {
  const lines: [string, string | null | undefined][] = [
    ["Problem", p.title],
    ["Who", `${people(p.people)}, ${times(p.times)}`],
    ["First seen", formatDateTime(p.firstAt)],
    ["Last seen", formatDateTime(p.lastAt)],
    ["State", p.status === "fixed" ? "marked as fixed" : p.chip === "back" ? "open, back after it was marked as fixed" : "open"],
    ["Kind", p.kind],
    ["Screen", p.screen?.name],
    ["Code", p.code],
    ["Request", p.api],
    ["Message", p.message],
    ["Where in the code", p.where],
    ["What the server said", p.reason && technical(p.reason)],
    ["Devices", p.devices.join(", ")],
    ["Versions", p.versions.join(", ")],
    ["Id", p.id],
  ]
  return lines.flatMap(([label, value]) => (value ? [`${label}: ${value}`] : [])).join("\n")
}

function Problem({ p, detail, until, onSaved }: { p: QualityProblemRow; detail: string | null; until: string; onSaved: (s: QualityStatusResult) => void }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const now = useNow(60_000) ?? Date.parse(until)
  const fixed = p.status === "fixed"
  const copy = useAsyncAction(() => navigator.clipboard.writeText(details(p)), { error: "Couldn't copy it. Select the text and copy it by hand." })
  const mark = useAsyncAction(
    async () => onSaved(await api<QualityStatusResult>(`/api/admin/quality/problems/${encodeURIComponent(p.id)}`, { body: { status: fixed ? "open" : "fixed" }, schema: qualityStatusResult })),
    { errorToast: false, onError: (e) => toast.error("That wasn't saved", { description: errorMessage(e) }) },
  )
  const facts: [string, string][] = [
    ["First seen", formatDateTime(p.firstAt)],
    ["Devices", p.devices.join(", ")],
    ["Versions", p.versions.join(", ")],
    ["Marked as fixed", p.fixedAt ? `${formatDateTime(p.fixedAt)}${p.fixedBy ? ` by ${p.fixedBy}` : ""}` : ""],
  ]
  return (
    <li>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="flex min-h-11 w-full items-center justify-between gap-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-violet">
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("text-[14px] font-medium", fixed ? "text-ink-2" : "text-ink")}>{p.title}</span>
            {fixed ? <StatusBadge tone="muted">Fixed</StatusBadge> : p.chip ? <StatusBadge tone={p.chip === "back" ? "attention" : "neutral"}>{p.chip === "back" ? "Back again" : "New"}</StatusBadge> : null}
          </span>
          {detail ? <span className="mt-1 line-clamp-2 text-[12px] text-ink-2 sm:line-clamp-1">{detail}</span> : null}
          <span className="mt-1 block text-[12px] text-ink-3 tabular">
            {p.people ? `${people(p.people)} · ` : ""}
            {times(p.times)} · {lastSeen(p.lastAt, now)}
          </span>
        </span>
        <CaretDownIcon aria-hidden className={cn("size-4 shrink-0 text-ink-3 transition-transform motion-reduce:transition-none", open && "rotate-180")} />
      </button>
      <div id={id} hidden={!open} className="pb-4">
        <div className="admin-inset grid gap-3 p-3.5">
          <p className="font-mono text-[12px] leading-relaxed break-words text-ink-2">{technical(p)}</p>
          {p.reason ? (
            <div className="text-[12px] leading-relaxed">
              <p className="text-ink-3">What the server said</p>
              <p className="font-mono break-words text-ink-2">{technical(p.reason) || "Nothing more"}</p>
            </div>
          ) : null}
          <dl className="grid gap-1 text-[12px]">
            {facts.map(([label, value]) =>
              value ? (
                <div key={label} className="flex flex-wrap gap-x-2">
                  <dt className="text-ink-3">{label}</dt>
                  <dd className="min-w-0 break-words text-ink">{value}</dd>
                </div>
              ) : null,
            )}
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" className="h-10 sm:h-8" onClick={() => void copy.run()}>
              {copy.succeeded ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              {copy.succeeded ? "Copied" : "Copy details"}
            </Button>
            <Button type="button" variant="secondary" size="sm" className="h-10 sm:h-8" loading={mark.pending} onClick={() => void mark.run()}>
              {fixed ? "Reopen" : "Mark as fixed"}
            </Button>
          </div>
        </div>
      </div>
    </li>
  )
}
