"use client"

import { useState } from "react"
import { BellRingingIcon, EyeIcon, MapPinIcon, StorefrontIcon } from "@phosphor-icons/react"
import { toast } from "sonner"
import { DataTable, type Column, type RowAction } from "@/components/dashboard/data-table"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { Bone } from "@/components/feedback/skeletons"
import { DetailSection, DetailSheet, EmptyLine, Facts } from "@/components/admin/marketplace/detail-sheet"
import { formatDate } from "@/components/admin/marketplace/format"
import { useSearchParam, writeParams } from "@/components/admin/marketplace/url-state"
import { useLast } from "@/components/admin/marketplace/use-last"
import { Panel } from "@/components/admin/ui/panel"
import { Segmented } from "@/components/admin/ui/segmented"
import { CourierPickupForm } from "@/components/studio/shipping/courier-pickup"
import type { AdminCourierReadinessDto, CourierReadinessRowDto, CourierSettingsDto } from "@/lib/api/contracts/shipping"
import { errorMessage, isApiError } from "@/lib/api/errors"
import { ADMIN_COURIER_READINESS_KEY, adminPickupKey, getAdminCourierReadiness, getAdminPickup, remindPickupOwner, saveAdminPickup } from "@/lib/api/shipping"
import { useApi } from "@/lib/api/use-api"
import { courierReadinessLabels, courierReadinessTone, pickupActionFor, readinessSummary, yardRunsBrand, type PickupAction } from "@/lib/courier-readiness"
import { LoadError, TrustActionBar, useAdminSession, type TrustAction } from "./shared"

/**
 * Admin › Delivery › Courier readiness (docs/SHIPPING.md › Courier readiness): every public brand
 * and whether its shoppers get live courier prices at checkout, by the rule checkout itself uses
 * (lib/courier-readiness.ts). A founding brand nobody has claimed gets its pickup address from Yard
 * here (brands.founding), through Studio's own form and save; a brand with an owner gets a
 * reminder instead (brands.email, one a day per brand).
 */

type Row = CourierReadinessRowDto
type Filter = "not_ready" | "all"

const ownerWords = (r: Row) => (yardRunsBrand(r) ? "Founding, not claimed" : r.founding ? "Founding, claimed" : "Has an owner")

export function CourierReadinessPanel() {
  const q = useApi<AdminCourierReadinessDto>(ADMIN_COURIER_READINESS_KEY, () => getAdminCourierReadiness(), { revalidateOnFocus: true })
  const [filter, setFilter] = useState<Filter>("not_ready")
  const { admin } = useAdminSession()
  const role = admin?.role ?? null
  const openId = useSearchParam("pickup")
  const [busy, setBusy] = useState<string | null>(null)
  const d = q.data
  const summary = d ? readinessSummary(d.brands) : null
  const rows = d ? (filter === "all" ? d.brands : d.brands.filter((b) => b.status !== "ready")) : []
  const open = (r: Row) => writeParams({ pickup: r.id })
  const actionOf = (r: Row): PickupAction => pickupActionFor(r, role)

  async function remind(r: Row) {
    if (busy) return
    setBusy(r.id)
    try {
      const res = await remindPickupOwner(r.id)
      toast.success(`Reminded ${r.name}`, { description: res.emailed ? `In Studio, and by email to ${res.emailed === 1 ? "1 person" : `${res.emailed} people`} who run it.` : "In Studio. Nobody who runs it has an email address on file." })
      await q.revalidate()
    } catch (e) {
      toast.error(isApiError(e, "rate_limited") ? errorMessage(e) : errorMessage(e, "Couldn't send the reminder."))
      if (isApiError(e, "rate_limited")) void q.revalidate()
    } finally {
      setBusy(null)
    }
  }

  const columns: Column<Row>[] = [
    {
      key: "brand",
      header: "Brand",
      sortValue: (r) => r.name.toLowerCase(),
      cell: (r) => (
        <button type="button" onClick={() => open(r)} className="group block min-h-10 max-w-full min-w-0 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-violet">
          <span className="block truncate font-medium text-ink group-hover:text-violet">{r.name}</span>
          <span className="block max-w-[44vw] truncate text-[11.5px] text-ink-3 sm:max-w-[220px]">
            {r.city} · {ownerWords(r)}
          </span>
          {/* Phones: the status sits under the name (the Status column folds away). */}
          <span className="mt-1 block sm:hidden">
            <StatusBadge tone={courierReadinessTone[r.status]}>{courierReadinessLabels[r.status]}</StatusBadge>
          </span>
        </button>
      ),
    },
    { key: "status", header: "Status", hideBelow: "sm", sortValue: (r) => r.status, cell: (r) => <StatusBadge tone={courierReadinessTone[r.status]}>{courierReadinessLabels[r.status]}</StatusBadge> },
    { key: "pickup", header: "Pickup city", hideBelowContainer: "3xl", cell: (r) => <span className={r.pickupCity ? "text-ink-2" : "text-ink-3"}>{r.pickupCity ?? "Not set"}</span> },
    { key: "verified", header: "Last verified", hideBelow: "md", sortValue: (r) => r.verifiedAt ?? "", cell: (r) => <span className={r.verifiedAt ? "whitespace-nowrap text-ink-2" : "text-ink-3"}>{r.verifiedAt ? formatDate(r.verifiedAt) : "Never"}</span> },
    {
      key: "reminded",
      header: "Reminded",
      hideBelowContainer: "4xl",
      cell: (r) => <span className={r.remindedAt ? "whitespace-nowrap text-ink-2" : "text-ink-3"}>{r.remindedAt ? formatDate(r.remindedAt) : yardRunsBrand(r) ? "Yard sets it" : "—"}</span>,
    },
  ]
  const rowActions: RowAction<Row>[] = [
    { label: "Open", icon: EyeIcon, onSelect: open },
    { label: "Set pickup address", icon: MapPinIcon, separatorBefore: true, hidden: (r) => actionOf(r).kind !== "set", disabled: (r) => !!actionOf(r).disabledReason, disabledReason: (r) => actionOf(r).disabledReason, onSelect: open },
    { label: "Remind owner", icon: BellRingingIcon, separatorBefore: true, hidden: (r) => actionOf(r).kind !== "remind", disabled: (r) => !!actionOf(r).disabledReason || busy === r.id, disabledReason: (r) => actionOf(r).disabledReason, onSelect: (r) => void remind(r) },
  ]
  const shown = d?.brands.find((b) => b.id === openId)

  return (
    <Panel
      id="courier-readiness"
      title="Courier readiness"
      description={
        d?.provider
          ? `Brands whose pickup address ${d.provider.label} has verified get live courier prices at checkout. The rest charge their own Standard and Express prices.`
          : "No courier service is connected, so every brand charges its own Standard and Express prices."
      }
      className="scroll-mt-24"
    >
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {summary ? (
            <p className="text-sm text-ink" aria-live="polite">
              <span className="tabular">{summary.line}</span>
            </p>
          ) : q.error ? null : (
            <Bone className="h-5 w-56" />
          )}
          <Segmented
            label="Show brands"
            size="sm"
            value={filter}
            onChange={setFilter}
            loading={!d}
            options={[
              { value: "not_ready", label: "Not ready", count: summary ? summary.total - summary.ready : undefined },
              { value: "all", label: "All", count: summary?.total, countTone: "neutral" },
            ]}
          />
        </div>
        {q.error && !d ? (
          <LoadError error={q.error} onRetry={() => void q.revalidate()} what="courier readiness" />
        ) : (
          <DataTable
            key={filter}
            label="Courier readiness"
            rows={rows}
            columns={columns}
            getId={(r) => r.id}
            loading={!d}
            search={{ placeholder: "Search brand or city", text: (r) => `${r.name} ${r.handle} ${r.city} ${r.pickupCity ?? ""}` }}
            rowActions={rowActions}
            empty={filter === "not_ready" ? { title: "Every brand is ready", body: "All public brands have a pickup address the courier service verified." } : { title: "No public brands yet", body: "Brands show here once they're listed on Yard." }}
            initialPageSize={10}
            minWidth={300}
          />
        )}
      </div>
      <ReadinessSheet row={shown} provider={d?.provider?.label ?? null} action={shown ? actionOf(shown) : { kind: "none" }} busy={!!shown && busy === shown.id} onRemind={remind} onSaved={() => void q.revalidate()} onOpenChange={(o) => !o && writeParams({ pickup: null })} />
    </Panel>
  )
}

function ReadinessSheet({ row, provider, action, busy, onRemind, onSaved, onOpenChange }: { row?: Row; provider: string | null; action: PickupAction; busy: boolean; onRemind: (r: Row) => void; onSaved: () => void; onOpenChange: (o: boolean) => void }) {
  const last = useLast(row)
  const r = row ?? last
  if (!r) return null
  const actions: TrustAction[] = action.kind === "remind" ? [{ key: "remind", label: busy ? "Sending…" : "Remind owner", icon: BellRingingIcon, variant: "primary", onSelect: () => onRemind(r), disabledReason: action.disabledReason ?? (busy ? "Sending the reminder." : undefined) }] : []
  return (
    <DetailSheet
      open={!!row}
      onOpenChange={onOpenChange}
      title={r.name}
      recordKey={r.id}
      description={`${r.city} · ${ownerWords(r)}`}
      lead={
        <span aria-hidden className="inline-flex size-11 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] text-ink-2">
          <StorefrontIcon className="size-5" />
        </span>
      }
      badges={<StatusBadge tone={courierReadinessTone[r.status]}>{courierReadinessLabels[r.status]}</StatusBadge>}
      actions={actions.length ? <TrustActionBar note="Sends a notification in Studio and an email to the brand's owners and admins. One reminder a day per brand." actions={actions} /> : undefined}
    >
      <Facts
        items={[
          { label: "Status", value: courierReadinessLabels[r.status] },
          { label: "Pickup city", value: r.pickupCity ?? "Not set" },
          { label: "Last verified", value: r.verifiedAt ? formatDate(r.verifiedAt) : "Never" },
          { label: "Last reminded", value: r.remindedAt ? formatDate(r.remindedAt) : "Not in 30 days" },
        ]}
      />
      <DetailSection title="Pickup address">
        <PickupBody r={r} provider={provider} action={action} onSaved={onSaved} />
      </DetailSection>
    </DetailSheet>
  )
}

function PickupBody({ r, provider, action, onSaved }: { r: Row; provider: string | null; action: PickupAction; onSaved: () => void }) {
  if (r.status === "couriers_off") return <EmptyLine>No courier service is connected on Yard, so there&apos;s nothing to set up yet.</EmptyLine>
  if (r.status === "outside_area") return <EmptyLine>{r.name} ships from outside the area {provider ?? "the courier service"} collects in. A pickup address can&apos;t change that; shoppers see the brand&apos;s own prices.</EmptyLine>
  if (!yardRunsBrand(r)) {
    return <EmptyLine icon={MapPinIcon}>{r.status === "ready" ? `Verified with ${provider ?? "the courier service"}. ` : ""}The owner sets this in Studio › Shipping.</EmptyLine>
  }
  if (action.kind === "set" && action.disabledReason) return <EmptyLine>{`Yard sets this brand's pickup address until it's claimed. ${action.disabledReason}.`}</EmptyLine>
  return <AdminPickupForm brandId={r.id} onSaved={onSaved} />
}

/** Studio's pickup form, loaded and saved through the admin routes (brands.founding). */
function AdminPickupForm({ brandId, onSaved }: { brandId: string; onSaved: () => void }) {
  const q = useApi<CourierSettingsDto>(adminPickupKey(brandId), () => getAdminPickup(brandId), { revalidateOnFocus: false })
  if (!q.data) {
    if (q.error) return <LoadError error={q.error} onRetry={() => void q.revalidate()} what="the pickup address" />
    return (
      <div role="status" aria-label="Loading the pickup address" className="grid gap-2">
        <Bone className="h-4 w-48" />
        <Bone className="h-9 w-full" />
      </div>
    )
  }
  return (
    <CourierPickupForm
      key={brandId}
      data={q.data}
      canManage
      locateAs="admin"
      audience="admin"
      onSave={(body) => saveAdminPickup(brandId, body)}
      onSaved={(dto) => {
        q.mutate(dto)
        onSaved()
      }}
    />
  )
}
