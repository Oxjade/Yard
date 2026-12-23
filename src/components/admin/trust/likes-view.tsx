"use client"

import { useState } from "react"
import Link from "next/link"
import { DownloadSimpleIcon, HeartIcon } from "@phosphor-icons/react"
import { AdminPageHead, PanelRail } from "@/components/admin/marketplace/page-head"
import { useSearchParam, writeParams } from "@/components/admin/marketplace/url-state"
import { Reveal } from "@/components/admin/ui/motion"
import { Panel } from "@/components/admin/ui/panel"
import { Segmented } from "@/components/admin/ui/segmented"
import { DataTable, type Column } from "@/components/dashboard/data-table"
import { EmptyState } from "@/components/dashboard/empty-state"
import { Bone } from "@/components/feedback/skeletons"
import { Button } from "@/components/ui/button"
import { api } from "@/lib/api/client"
import { likesReportResult, type LikedRow, type LikesFrom, type LikesReport, type SearchRow } from "@/lib/api/contracts/likes-report"
import { useApi } from "@/lib/api/use-api"
import { formatNumber } from "@/lib/money"
import { AdminImg, LoadError, TrustGate } from "./shared"

/*
 * Control Center › What shoppers like: what people look at, save, put in the cart, buy, turn down
 * and search for (GET /api/admin/likes). Every number is a count of people; nobody is named.
 */

type Days = "7" | "30" | "90"
const DAYS: { value: Days; label: string }[] = [{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }]
const FROM: { value: LikesFrom; label: string }[] = [{ value: "all", label: "All" }, { value: "web", label: "Website" }, { value: "apps", label: "Apps" }]
type What = "pieces" | "brands" | "categories"
const WHAT: { value: What; label: string }[] = [{ value: "pieces", label: "Pieces" }, { value: "brands", label: "Brands" }, { value: "categories", label: "Categories" }]

const people = (n: number) => `${formatNumber(n)} ${n === 1 ? "person" : "people"}`

export function LikesView() {
  return (
    <Reveal ssrVisible className="@container grid gap-3">
      <TrustGate feature="What shoppers like" anyOf={["audit.view"]}>
        <LikesBody />
      </TrustGate>
    </Reveal>
  )
}

function LikesBody() {
  const linkedDays = useSearchParam("days")
  const linkedFrom = useSearchParam("from")
  const days = DAYS.find((d) => d.value === linkedDays)?.value ?? "30"
  const from = FROM.find((f) => f.value === linkedFrom)?.value ?? "all"
  const query = `days=${days}&from=${from}`
  const q = useApi(`admin:likes:${query}`, () => api<LikesReport>(`/api/admin/likes?${query}`, { schema: likesReportResult }), { refreshInterval: 5 * 60_000 })
  const r = q.data
  return (
    <div className="grid gap-3">
      <AdminPageHead
        live
        title="What shoppers like"
        description="What people look at, save, put in the cart, buy and search for."
        actions={
          <>
            <Segmented size="sm" label="Period" value={days} onChange={(v) => writeParams({ days: v === "30" ? null : v })} options={DAYS} />
            <Segmented size="sm" label="Website or apps" value={from} onChange={(v) => writeParams({ from: v === "all" ? null : v })} options={FROM} />
            <Button asChild variant="secondary" size="sm" className="h-10 sm:h-8">
              <a href={`/api/admin/likes?${query}&format=csv`} download={`yard-likes-${days}-days-${from}.csv`}>
                <DownloadSimpleIcon aria-hidden />
                CSV
              </a>
            </Button>
          </>
        }
      />
      {q.error && !r ? (
        <LoadError error={q.error} onRetry={() => void q.revalidate()} what="what shoppers like" />
      ) : r && !r.people ? (
        <Panel className="rounded-[20px]">
          <EmptyState icon={HeartIcon} title="Nothing counted yet" body={`Nobody has looked at, saved or searched for anything here in the last ${days} days.`} />
        </Panel>
      ) : (
        <>
          <Liked r={r} />
          <div className="grid gap-3 @4xl:grid-cols-2">
            <PieceList title="Looked at a lot, rarely bought" description="At least 10 people looked and fewer than 1 in 50 bought it." rows={r?.rarelyBought} words={(x) => `${formatNumber(x.looked)} looked, ${x.bought ? formatNumber(x.bought) : "none"} bought`} empty="No piece like this in this period." />
            <PieceList title="Not for me" description="The pieces most people said this about." rows={r?.notForMe} words={(x) => people(x.notForMe)} empty="Nobody has said this in this period." />
            <SearchList title="Searches" description="What at least 3 people typed, the most people first." rows={r?.searches} few={r?.fewSearches} empty="No searches in this period." />
            <SearchList title="Searches that found nothing" description="The same, for words that match no piece." rows={r?.searchesEmpty} few={r?.fewSearchesEmpty} empty={r && !r.searches.length && !r.fewSearches ? "No searches in this period." : "Every search found something."} />
          </div>
        </>
      )}
      <p className="px-1 text-[12px] leading-relaxed text-ink-3">
        Numbers are people, not taps{r?.people ? `: ${people(r.people)} in all` : ""}. Demo accounts, admins, a brand&apos;s own team and anyone who turned Personal picks off are left out. Updates every 5 minutes.
      </p>
    </div>
  )
}

function Name({ row, phoneLine }: { row: LikedRow; /** The columns a phone has no room for. */ phoneLine?: string }) {
  const words = (
    <span className="block min-w-0">
      <span className="block max-w-[40vw] truncate font-medium text-ink sm:max-w-[280px]">{row.name}</span>
      {row.brand ? <span className="block max-w-[40vw] truncate text-[11.5px] text-ink-3 sm:max-w-[280px]">{row.brand}</span> : null}
      {phoneLine ? <span className="block text-[11.5px] text-ink-3 tabular sm:hidden">{phoneLine}</span> : null}
    </span>
  )
  const inner = (
    <>
      {row.image ? <AdminImg src={row.image} alt="" className="h-10 w-8 shrink-0 rounded-md" /> : null}
      {words}
    </>
  )
  return row.href ? (
    <Link href={row.href} target="_blank" className="flex min-w-0 items-center gap-3 hover:underline">
      {inner}
    </Link>
  ) : (
    <span className="flex min-w-0 items-center gap-3">{inner}</span>
  )
}

const number = (key: "looked" | "saved" | "bag" | "bought", header: string, hideBelow?: "sm"): Column<LikedRow> => ({ key, header, hideBelow, align: "right", sortValue: (x) => x[key], cell: (x) => <span className="text-ink tabular">{formatNumber(x[key])}</span> })
const NUMBERS = [number("looked", "Looked at"), number("saved", "Saved", "sm"), number("bag", "In cart", "sm"), number("bought", "Bought", "sm")]

function Liked({ r }: { r?: LikesReport }) {
  const [what, setWhat] = useState<What>("pieces")
  const label = WHAT.find((w) => w.value === what)!.label
  const columns: Column<LikedRow>[] = [{ key: "name", header: what === "pieces" ? "Piece" : what === "brands" ? "Brand" : "Category", cell: (x) => <Name row={x} phoneLine={`${formatNumber(x.saved)} saved, ${formatNumber(x.bag)} in cart, ${formatNumber(x.bought)} bought`} /> }, ...NUMBERS]
  return (
    <Panel title="Most liked" description="How many people did each." className="rounded-[20px]" bodyClassName="px-0 pb-0 md:px-0 md:pb-0">
      <PanelRail value={what}>
        <Segmented size="sm" label="Show" value={what} onChange={setWhat} options={WHAT} />
      </PanelRail>
      <div className="border-t border-[var(--admin-hairline)] p-3 sm:p-4 md:p-5">
        <DataTable key={what} label={label} rows={r?.[what] ?? []} columns={columns} getId={(x) => x.id} loading={!r} initialSort={{ key: "looked", dir: "desc" }} minWidth={300} density="dense" empty={{ title: `No ${label.toLowerCase()} yet` }} />
      </div>
    </Panel>
  )
}

const row = "flex min-h-11 items-center justify-between gap-3 py-2 text-[13px]"

function PieceList({ title, description, rows, words, empty }: { title: string; description: string; rows?: LikedRow[]; words: (r: LikedRow) => string; empty: string }) {
  return (
    <List title={title} description={description} count={rows?.length} empty={empty}>
      {rows?.map((x) => (
        <li key={x.id} className={row}>
          <Name row={x} />
          <span className="shrink-0 text-right text-ink-2 tabular">{words(x)}</span>
        </li>
      ))}
    </List>
  )
}

function SearchList({ title, description, rows, few = 0, empty }: { title: string; description: string; rows?: SearchRow[]; /** Searches too few people made to show. */ few?: number; empty: string }) {
  const others = few === 1 ? "1 search made by one or two people" : `${formatNumber(few)} searches made by one or two people`
  return (
    <List title={title} description={description} count={rows?.length} empty={few ? `Only ${others}.` : empty} rest={few ? `And ${others}.` : undefined}>
      {rows?.map((x) => (
        <li key={x.query} className={row}>
          <span className="min-w-0 truncate text-ink">{x.query}</span>
          <span className="shrink-0 text-ink-2 tabular">{people(x.people)}</span>
        </li>
      ))}
    </List>
  )
}

const FEW = 8

function List({ title, description, count, empty, rest, children }: { title: string; description: string; count?: number; empty: string; /** What isn't in the list, in a line under it. */ rest?: string; children: React.ReactNode }) {
  const [all, setAll] = useState(false)
  const rows = Array.isArray(children) ? (children as React.ReactNode[]) : []
  return (
    <Panel title={title} description={description} className="rounded-[20px]">
      {count === undefined ? (
        <div className="grid gap-2">
          {Array.from({ length: 4 }, (_, i) => (
            <Bone key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : !count ? (
        <p className="py-2 text-[13px] text-ink-2">{empty}</p>
      ) : (
        <>
          <ol className="divide-y divide-[var(--admin-hairline)]">{all ? rows : rows.slice(0, FEW)}</ol>
          {count > FEW ? (
            <Button type="button" variant="ghost" size="sm" className="mt-2 -ml-3 h-10 sm:h-8" onClick={() => setAll((v) => !v)}>
              {all ? "Show fewer" : `Show all ${count}`}
            </Button>
          ) : null}
          {rest ? <p className="mt-2 text-[13px] text-ink-3">{rest}</p> : null}
        </>
      )}
    </Panel>
  )
}
