"use client"

import { AdminPageHead } from "@/components/admin/marketplace/page-head"
import { Segmented } from "@/components/admin/ui/segmented"
import { api } from "@/lib/api/client"
import { errorMessage } from "@/lib/api/errors"
import { useApi } from "@/lib/api/use-api"
import { formatMoney } from "@/lib/money"
import { currencies, type CurrencyCode } from "@/config/markets"
import { useSearchParam, writeParams } from "./table"
import { PayoutsLiveTab } from "./payouts-live-tab"
import { FinanceOperations } from "./finance-live-operations"
import { FinanceControls } from "./finance-live-controls"
import { BachsLiveTab } from "./bachs-live-tab"
import { CommissionLiveTab } from "./commission-live-tab"
import { PayoutAccountsTab } from "./payout-accounts-tab"

type Tab = "overview" | "payouts" | "accounts" | "batches" | "ledger" | "adjustments" | "brands" | "reconciliation" | "bachs" | "commission"
const options: { value: Tab; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "payouts", label: "Payouts" },
  { value: "accounts", label: "Payout accounts" },
  { value: "batches", label: "Batches" },
  { value: "ledger", label: "Ledger" },
  { value: "adjustments", label: "Adjustments" },
  { value: "brands", label: "Brand settings" },
  { value: "reconciliation", label: "Reconciliation" },
  { value: "bachs", label: "Bachs" },
  { value: "commission", label: "Commission" },
]
type Overview = {
  currencies: { currency: string; providerClearingMinor: number; commissionMinor: number; adjustmentsMinor: number; brandPendingMinor: number; brandAvailableMinor: number; brandReserveMinor: number; brandInPayoutMinor: number; shippingCollectedMinor?: number; shippingSpentMinor?: number; vatPayableMinor?: number; serviceFeesMinor?: number; courierHandlingMinor?: number; courierTransferFeesMinor?: number }[]
  payoutQueue: { status: string; currency: string; n: number; total: number }[]
}

export function FinanceLiveView() {
  const linkedTab = useSearchParam("tab")
  const focus = useSearchParam("focus")
  const tab: Tab = options.some((option) => option.value === linkedTab) ? linkedTab as Tab : "overview"
  const overview = useApi<Overview>("admin.finance.overview", () => api<Overview>("/api/admin/finance/overview"), { keepPrevious: false })

  function changeTab(next: Tab) {
    writeParams({ tab: next === "overview" ? null : next, focus: null, status: null, type: null, provider: null })
  }

  return (
    <div className="@container grid gap-3">
      <AdminPageHead live title="Finance" description="Live balances, payout controls and ledger activity from the finance service." note="All amounts remain in their ledger currency. Sensitive finance actions require recent authenticator verification." />
      <div className="rail overflow-x-auto"><Segmented label="Finance sections" value={tab} onChange={(value) => changeTab(value as Tab)} options={options} /></div>
      {tab === "overview" ? (
        <section className="grid gap-3" aria-label="Finance overview">
          {overview.error ? <div role="alert" className="admin-inset grid gap-2 p-3"><p className="text-sm text-danger">{errorMessage(overview.error, "Couldn't load finance overview.")}</p><button className="text-left text-sm text-ink-2" type="button" onClick={() => void overview.revalidate()}>Retry</button></div> : null}
          {(overview.data?.currencies ?? []).map((row) => <div key={row.currency} className="admin-panel grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
            <h2 className="col-span-2 text-sm font-medium text-ink sm:col-span-4">{row.currency}</h2>
            {[["Provider clearing", row.providerClearingMinor], ["Brand pending", row.brandPendingMinor], ["Brand available", row.brandAvailableMinor], ["Payouts in flight", row.brandInPayoutMinor], ["Brand reserve", row.brandReserveMinor], ["Commission", row.commissionMinor], ["Adjustments", row.adjustmentsMinor], ...(row.shippingCollectedMinor || row.shippingSpentMinor ? [["Courier shipping collected", row.shippingCollectedMinor ?? 0], ["Courier shipping spent", row.shippingSpentMinor ?? 0]] : []), ...(row.courierHandlingMinor || row.courierTransferFeesMinor ? [["Courier handling", row.courierHandlingMinor ?? 0], ["Courier top-up fees", row.courierTransferFeesMinor ?? 0]] : []), ...(row.vatPayableMinor || row.serviceFeesMinor ? [["Service fees", row.serviceFeesMinor ?? 0], ["VAT payable", row.vatPayableMinor ?? 0]] : [])].map(([label, amount]) => <p key={label} className="min-w-0 text-[11px] text-ink-3">{label}<span className="mt-1 block truncate text-sm tabular text-ink">{formatMoney(Number(amount), (row.currency in currencies ? row.currency : "USD") as CurrencyCode)}</span></p>)}
          </div>)}
          {overview.isLoading && !overview.data ? <div className="skeleton h-32 rounded-lg" aria-label="Loading finance overview" /> : null}
          {!overview.isLoading && !overview.error && !overview.data?.currencies.length ? <p className="text-sm text-ink-3">No ledger balances have been recorded yet.</p> : null}
        </section>
      ) : null}
      {tab === "payouts" ? <PayoutsLiveTab focus={focus} ready={!overview.isLoading} queue={overview.data?.payoutQueue} /> : null}
      {tab === "batches" || tab === "ledger" || tab === "adjustments" ? <FinanceOperations tab={tab} /> : null}
      {tab === "brands" || tab === "reconciliation" ? <FinanceControls tab={tab} /> : null}
      {tab === "bachs" ? <BachsLiveTab /> : null}
      {tab === "commission" ? <CommissionLiveTab /> : null}
      {tab === "accounts" ? <PayoutAccountsTab /> : null}
    </div>
  )
}