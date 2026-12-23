"use client"

import { useState } from "react"
import { DownloadSimpleIcon, FunnelSimpleIcon, WarningIcon } from "@phosphor-icons/react"
import { EmptyState } from "@/components/dashboard/empty-state"
import { Bone } from "@/components/feedback/skeletons"
import { Panel } from "@/components/admin/ui/panel"
import { Segmented } from "@/components/admin/ui/segmented"
import { Button } from "@/components/ui/button"
import type { FunnelReportResult } from "@/lib/api/contracts/funnel"
import { api } from "@/lib/api/client"
import { useApi } from "@/lib/api/use-api"
import { FUNNEL_FLOWS, FUNNEL_FLOW_IDS } from "@/lib/funnel"
import { cn } from "@/lib/utils"

type Which = "this" | "last"

const STEP_LABEL: Record<string, string> = {
  bag: "Cart",
  sign_in: "Sign-in wall",
  contact: "Contact",
  address: "Delivery",
  shipping: "Shipping",
  payment: "Payment",
  review: "Review",
  account: "Account",
  brand: "Brand",
  storefront: "Storefront",
  business: "Business info",
  product: "First product",
  payments: "Payments and shipping",
  publish: "Review and submit",
  submitted: "Submitted",
}

const int = (n: number) => n.toLocaleString("en-US")

/** "YYYY-MM" for this UTC month, or the one before. */
function monthKey(which: Which) {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (which === "last" ? 1 : 0), 1)).toISOString().slice(0, 7)
}
const monthName = (key: string) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })

/**
 * Where shoppers and sellers stop (Yard's own funnel events, src/lib/funnel.ts): each checkout and
 * seller-setup step with how many visitors reached it, for this month or the last, and the month's
 * CSV (steps by device, errors, payments) to download for a spreadsheet or an AI.
 */
export function FunnelSteps({ className }: { className?: string }) {
  const [which, setWhich] = useState<Which>("this")
  const month = monthKey(which)
  const q = useApi(`admin:funnel:${month}`, () => api<FunnelReportResult>(`/api/admin/funnel?month=${month}`), { refreshInterval: 5 * 60_000 })
  const r = q.data
  const all = r?.rows.filter((x) => x.device === "all") ?? []
  const errors = all.filter((x) => x.section === "errors").reduce((n, x) => n + x.events, 0)
  const paid = all.find((x) => x.section === "payments" && x.name === "payment_succeeded")?.events ?? 0
  const failed = all.find((x) => x.section === "payments" && x.name === "payment_failed")?.events ?? 0
  const hasSteps = all.some((x) => x.section === "steps" && x.visitors > 0)

  return (
    <Panel
      id="funnel"
      title="Checkout and seller steps"
      description={`Where shoppers and sellers stop, ${monthName(month)}`}
      action={
        <div className="flex items-center gap-2">
          <Segmented size="sm" label="Month" value={which} onChange={setWhich} options={[{ value: "this", label: "This month" }, { value: "last", label: "Last month" }]} />
          <Button asChild variant="secondary" size="sm">
            <a href={`/api/admin/funnel?month=${month}&format=csv`} download={`yard-steps-${month}.csv`}>
              <DownloadSimpleIcon aria-hidden />
              CSV
            </a>
          </Button>
        </div>
      }
      className={cn("scroll-mt-24 rounded-[20px]", className)}
    >
      {q.error && !r ? (
        <EmptyState icon={WarningIcon} title="Couldn't load the steps" body="The funnel endpoint didn't answer. Try again in a few minutes." />
      ) : !r ? (
        <div className="grid gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Bone key={i} className="h-7 w-full" />
          ))}
        </div>
      ) : !hasSteps ? (
        <EmptyState icon={FunnelSimpleIcon} title="No steps counted yet" body="Checkout and seller-setup steps appear here as people reach them. Counting started with this update." />
      ) : (
        <div className="grid gap-6 @3xl:grid-cols-2">
          {FUNNEL_FLOW_IDS.map((flow) => {
            const rows = all.filter((x) => x.section === "steps" && x.flow === flow)
            const top = Math.max(1, ...rows.map((x) => x.visitors))
            return (
              <section key={flow} aria-label={FUNNEL_FLOWS[flow].label}>
                <h3 className="font-label text-[13px] text-ink-2">{FUNNEL_FLOWS[flow].label}</h3>
                <ol className="mt-2 grid gap-1.5">
                  {rows.map((x) => (
                    <li key={x.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
                      <div className="min-w-0">
                        <span className="block truncate text-[14px] text-ink">{STEP_LABEL[x.name] ?? x.name}</span>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--admin-hairline)]">
                          <div className="h-full rounded-full bg-violet" style={{ width: `${(x.visitors / top) * 100}%` }} />
                        </div>
                      </div>
                      <div className="text-right tabular-nums">
                        <p className="text-[14px] text-ink">{int(x.visitors)}</p>
                        <p className="text-[12px] text-ink-3">{x.ofStart === null ? "–" : `${Math.round(x.ofStart * 100)}%`} · {int(x.stoppedHere ?? 0)} stopped</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )
          })}
        </div>
      )}
      <p className="mt-4 text-[12px] text-ink-3">
        {r ? `${int(errors)} ${errors === 1 ? "error" : "errors"} · ${int(paid)} paid and ${int(failed)} failed ${paid + failed === 1 ? "payment" : "payments"} this month. ` : ""}
        Visitors are anonymous browser ids; no names, emails, phones or addresses are stored. Months are UTC. The CSV adds phone, tablet, desktop and both apps, every error and the payments.
      </p>
    </Panel>
  )
}
