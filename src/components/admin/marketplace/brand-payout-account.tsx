"use client"

import { BankIcon } from "@phosphor-icons/react"
import { Bone } from "@/components/feedback/skeletons"
import type { AdminPayoutAccountRowDto } from "@/lib/api/contracts/admin-payout-accounts"
import { listAdminPayoutAccounts, payoutAccountsKey } from "@/lib/api/admin-storefront"
import { useApi } from "@/lib/api/use-api"
import { cn } from "@/lib/utils"
import { DetailSection, EmptyLine, LinkRow, insetClass } from "./detail-sheet"
import { formatDate } from "./format"

/**
 * Admin › Brands, the brand's panel: its payout account as Finance › Payout accounts shows it
 * (masked: bank, account name, last 4 digits; never the number). Read through the same admin route.
 */
export function BrandPayoutAccount({ brandId, handle }: { brandId: string; handle: string }) {
  const query = { q: handle, status: "all" as const, page: 1, pageSize: 20 }
  const q = useApi(payoutAccountsKey(query), () => listAdminPayoutAccounts(query), { revalidateOnFocus: true })
  const row: AdminPayoutAccountRowDto | undefined = q.data?.items.find((r) => r.brandId === brandId)
  const link = <LinkRow href={`/admin/finance?tab=accounts`} label="Payout accounts in Finance" hint="Payouts, ledger and what Yard holds for this brand" />
  let body: React.ReactNode
  if (!q.data) {
    body = q.error ? (
      <EmptyLine>Couldn&apos;t load the payout account. {q.error instanceof Error ? q.error.message : ""}</EmptyLine>
    ) : (
      <div role="status" aria-label="Loading the payout account" className="grid gap-2">
        <Bone className="h-4 w-40" />
        <Bone className="h-9 w-full" />
      </div>
    )
  } else if (!row?.account) {
    body = <EmptyLine icon={BankIcon}>No payout account yet. The owner adds it in Studio › Business › Payouts.</EmptyLine>
  } else {
    const a = row.account
    body = (
      <div className={cn("flex min-w-0 items-center gap-3 px-3 py-2.5", insetClass)}>
        <span aria-hidden className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] text-ink-2">
          <BankIcon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-ink">{a.bankName}</span>
          <span className="block truncate text-[12px] text-ink-2">
            {a.accountName} · <span className="tabular">•••• {a.last4}</span> · {a.currency}
          </span>
          <span className="block text-[11.5px] text-ink-3">
            {a.provider === "paystack" ? "Confirmed with the bank" : "Not confirmed by a provider: Yard pays it by hand"} · changed {formatDate(a.changedAt)}
          </span>
        </span>
      </div>
    )
  }
  return (
    <DetailSection title="Payout account">
      <div className="grid gap-2">
        {body}
        {link}
      </div>
    </DetailSection>
  )
}
