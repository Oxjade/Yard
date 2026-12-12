"use client"

import { useEffect, useId, useState } from "react"
import { BuildingsIcon, CheckCircleIcon, EyeIcon, MapPinIcon, PencilSimpleIcon, PlusIcon, StorefrontIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react"
import { toast } from "sonner"
import { DataTable, type Column, type RowAction } from "@/components/dashboard/data-table"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { DetailSection, DetailSheet, EmptyLine, Facts, insetClass } from "@/components/admin/marketplace/detail-sheet"
import { formatDate } from "@/components/admin/marketplace/format"
import { useSearchParam, writeParams } from "@/components/admin/marketplace/url-state"
import { useLast } from "@/components/admin/marketplace/use-last"
import { Panel } from "@/components/admin/ui/panel"
import { Field, control, inputClass } from "@/components/studio/catalog/fields"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ActionErrorNote, actionError, type ActionError } from "@/components/admin/finance/reauth"
import { countries, type CountryCode } from "@/config/markets"
import type { AdminCityPointsDto, CityPointBody, CityPointDto } from "@/lib/api/contracts/shipping"
import { errorMessage, fieldErrors } from "@/lib/api/errors"
import { ADMIN_CITY_POINTS_KEY, ADMIN_COURIER_READINESS_KEY, applyCityPoints, deleteCityPoint, getAdminCityPoints, saveCityPoint } from "@/lib/api/shipping"
import { revalidatePrefix, useApi } from "@/lib/api/use-api"
import { perCityLine } from "@/lib/city-points"
import { CITY_POINT_PERMISSION } from "@/lib/courier-readiness"
import { canAdmin, needsRole } from "@/lib/permissions"
import { cn } from "@/lib/utils"
import { LoadError, useAdminSession } from "./shared"

/**
 * Admin › Delivery › City pickup points (docs/SHIPPING.md › City pickup points): Yard's own pickup
 * address per city (a postal or courier office the admin types in, checked with the courier
 * service). A brand with no pickup address in that city ships from it, so its shoppers get live
 * courier prices at once, and is emailed a one-time link to share its exact spot instead.
 *
 * Everyone who sees Delivery reads the list; adding, editing, removing and "Use city pickup
 * points for brands without an address" need brands.founding (the Owner role). The form lives in
 * the tray (no dialogs); the bulk action shows the count per city first and confirms inline.
 */

type Draft = { city: string; address: string; state: string; contactName: string; phone: string; email: string; lat: string; lng: string }
const EMPTY: Draft = { city: "", address: "", state: "", contactName: "", phone: "", email: "", lat: "", lng: "" }
const NEW = "new"

const toDraft = (p: CityPointDto | null): Draft =>
  p ? { city: p.city, address: p.address, state: p.state, contactName: p.contactName, phone: p.phone, email: p.email, lat: p.lat === null ? "" : String(p.lat), lng: p.lng === null ? "" : String(p.lng) } : EMPTY

function toBody(d: Draft, country: string): { body: CityPointBody | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  if (!d.city.trim()) errors.city = "Add the city."
  if (d.address.trim().length < 5) errors.address = "Add the street address."
  if (!d.contactName.trim()) errors.contactName = "Add who the rider asks for."
  if (!/^\+?[0-9 ()-]{6,24}$/.test(d.phone.trim())) errors.phone = "Enter a phone number the rider can call."
  if (!/^\S+@\S+\.\S+$/.test(d.email.trim())) errors.email = "Enter an email address."
  const lat = d.lat.trim() ? Number(d.lat) : null
  const lng = d.lng.trim() ? Number(d.lng) : null
  if ((lat === null) !== (lng === null)) errors.lat = "Add both latitude and longitude, or neither."
  else if (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) errors.lat = "Latitude is from -90 to 90."
  else if (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) errors.lat = "Longitude is from -180 to 180."
  if (Object.keys(errors).length) return { body: null, errors }
  return {
    body: {
      city: d.city.trim(),
      address: d.address.trim(),
      ...(d.state.trim() ? { state: d.state.trim() } : {}),
      contactName: d.contactName.trim(),
      phone: d.phone.trim(),
      email: d.email.trim(),
      country,
      ...(lat !== null && lng !== null ? { lat, lng } : {}),
    },
    errors,
  }
}

export function CityPointsPanel() {
  const q = useApi<AdminCityPointsDto>(ADMIN_CITY_POINTS_KEY, () => getAdminCityPoints(), { revalidateOnFocus: true })
  const { admin } = useAdminSession()
  const role = admin?.role ?? null
  const blocked = !role ? "Sign in with an admin account." : !canAdmin(role, CITY_POINT_PERMISSION) ? needsRole(CITY_POINT_PERMISSION) : undefined
  const openId = useSearchParam("citypoint")
  const d = q.data
  const open = (id: string) => writeParams({ citypoint: id })
  const refresh = () => {
    void q.revalidate()
    // The readiness list shows who is on a point.
    revalidatePrefix(ADMIN_COURIER_READINESS_KEY)
  }
  const columns: Column<CityPointDto>[] = [
    {
      key: "city",
      header: "City",
      sortValue: (p) => p.city.toLowerCase(),
      cell: (p) => (
        <button type="button" onClick={() => open(p.id)} className="group block min-h-10 max-w-full min-w-0 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-violet">
          <span className="block truncate font-medium text-ink group-hover:text-violet">{p.city}</span>
          <span className="block max-w-[52vw] truncate text-[11.5px] text-ink-3 sm:max-w-[260px]">{p.formattedAddress ?? p.address}</span>
          <span className="mt-1 block sm:hidden">{p.verified ? <StatusBadge tone="success">Verified</StatusBadge> : <StatusBadge tone="attention">Not verified</StatusBadge>}</span>
        </button>
      ),
    },
    { key: "status", header: "Address", hideBelow: "sm", sortValue: (p) => (p.verified ? 1 : 0), cell: (p) => (p.verified ? <StatusBadge tone="success">Verified</StatusBadge> : <StatusBadge tone="attention">Not verified</StatusBadge>) },
    { key: "brands", header: "Brands on it", hideBelow: "md", sortValue: (p) => p.brands, cell: (p) => <span className="tabular text-ink-2">{p.brands}</span> },
    { key: "updated", header: "Updated", hideBelowContainer: "3xl", sortValue: (p) => p.updatedAt, cell: (p) => <span className="whitespace-nowrap text-ink-2">{formatDate(p.updatedAt)}</span> },
  ]
  const rowActions: RowAction<CityPointDto>[] = [
    { label: "Open", icon: EyeIcon, onSelect: (p) => open(p.id) },
    { label: "Edit", icon: PencilSimpleIcon, separatorBefore: true, disabled: () => !!blocked, disabledReason: () => blocked, onSelect: (p) => open(p.id) },
  ]
  const shown = openId === NEW ? null : (d?.points.find((p) => p.id === openId) ?? undefined)

  return (
    <Panel
      id="city-points"
      title="City pickup points"
      description={`Yard's own pickup address in a city. Brands there with no pickup address ship from it, so their shoppers get live courier prices now; each is emailed a link to share its exact spot.`}
      action={
        <Button type="button" size="sm" variant="secondary" className="h-9 sm:h-8" disabled={!!blocked || !d} title={blocked} onClick={() => open(NEW)}>
          <PlusIcon /> Add city
        </Button>
      }
      className="scroll-mt-24"
    >
      <div className="grid gap-3">
        {d ? <ApplyAll d={d} blocked={blocked} onDone={refresh} /> : null}
        {q.error && !d ? (
          <LoadError error={q.error} onRetry={() => void q.revalidate()} what="city pickup points" />
        ) : (
          <DataTable
            label="City pickup points"
            rows={d?.points ?? []}
            columns={columns}
            getId={(p) => p.id}
            loading={!d}
            rowActions={rowActions}
            empty={{ title: "No city pickup points yet", body: blocked ? "An Owner adds Yard's pickup address for a city here." : "Add Yard's pickup address for Lagos, Abuja or any city brands ship from." }}
            initialPageSize={10}
            minWidth={300}
          />
        )}
      </div>
      {d ? (
        <PointSheet
          open={openId === NEW || !!shown}
          point={openId === NEW ? null : (shown ?? null)}
          d={d}
          blocked={blocked}
          onSaved={(p) => {
            refresh()
            if (openId === NEW) open(p.id)
          }}
          onDeleted={() => {
            writeParams({ citypoint: null })
            refresh()
          }}
          onOpenChange={(o) => {
            if (!o) writeParams({ citypoint: null })
          }}
        />
      ) : null}
    </Panel>
  )
}

/**
 * "Use city pickup points for brands without an address": the count per city first (from the
 * server's rule), then an inline confirm. Never touches a brand that has an address of its own.
 */
function ApplyAll({ d, blocked, onDone }: { d: AdminCityPointsDto; blocked?: string; onDone: () => void }) {
  const id = useId()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ActionError | null>(null)
  useEffect(() => {
    if (confirming) document.getElementById(`${id}-confirm`)?.focus()
  }, [confirming, id])
  if (!d.points.length) return null
  const total = d.pending.reduce((n, p) => n + p.brands, 0)
  const brandsWord = (n: number) => (n === 1 ? "1 brand" : `${n} brands`)
  const line = perCityLine(d.pending)

  async function apply() {
    setBusy(true)
    setFailure(null)
    try {
      const r = await applyCityPoints()
      if (r.applied) toast.success(`${brandsWord(r.applied)} now ship from a city pickup point`, { description: `${perCityLine(r.perCity)}. ${r.emailed === 1 ? "1 person" : `${r.emailed} people`} emailed a link to share their exact spot.${r.noEmail ? ` ${brandsWord(r.noEmail)} had nobody to email.` : ""}` })
      else toast.info("No brand needed a city pickup point", { description: "Every brand in those cities has a pickup address already." })
      setConfirming(false)
      onDone()
    } catch (e) {
      setFailure(actionError(e, "The pickup points couldn't be applied. Try again."))
    } finally {
      setBusy(false)
    }
  }

  if (!confirming) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12px] text-ink-3">
          {total ? `${brandsWord(total)} with no pickup address can use one now (${line}).` : "No brand without a pickup address is waiting on a city point."}
          {d.unmatched ? ` ${brandsWord(d.unmatched)} without an address ${d.unmatched === 1 ? "is" : "are"} in a city with no verified point.` : ""}
        </p>
        <Button type="button" size="sm" variant="secondary" className="h-10 w-full sm:h-8 sm:w-fit" disabled={!total || !!blocked || !d.provider} title={blocked} onClick={() => setConfirming(true)}>
          <MapPinIcon /> Use city pickup points for brands without an address
        </Button>
      </div>
    )
  }
  return (
    <div className={cn("grid gap-3 px-3 py-3", insetClass)} role="group" aria-labelledby={`${id}-title`}>
      <p id={`${id}-title`} className="text-[13px] text-ink">
        Put {brandsWord(total)} on Yard&apos;s city pickup points?
      </p>
      <p className="text-[12.5px] text-ink-2 tabular">{line}</p>
      <p className="text-[11.5px] text-ink-3">Their shoppers get live courier prices straight away. Each brand&apos;s owners are emailed a link to share their exact spot (any earlier location link stops working). Brands with an address of their own aren&apos;t touched.</p>
      <ActionErrorNote error={failure} onReload={() => window.location.reload()} />
      <div className="flex flex-wrap items-center justify-end gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
        <Button type="button" size="sm" variant="secondary" className="h-10 sm:h-8" disabled={busy} onClick={() => setConfirming(false)}>
          Cancel
        </Button>
        <Button id={`${id}-confirm`} type="button" size="sm" variant="primary" className="h-10 sm:h-8" loading={busy} disabled={busy} onClick={() => void apply()}>
          Use pickup points for {brandsWord(total)}
        </Button>
      </div>
    </div>
  )
}

function PointSheet({
  open,
  point,
  d,
  blocked,
  onSaved,
  onDeleted,
  onOpenChange,
}: {
  open: boolean
  point: CityPointDto | null
  d: AdminCityPointsDto
  blocked?: string
  onSaved: (p: CityPointDto) => void
  onDeleted: () => void
  onOpenChange: (o: boolean) => void
}) {
  const last = useLast(open ? { point } : undefined)
  const p = open ? point : (last?.point ?? null)
  const pending = p ? (d.pending.find((x) => x.pointId === p.id)?.brands ?? 0) : 0
  return (
    <DetailSheet
      open={open}
      onOpenChange={onOpenChange}
      title={p ? `${p.city} pickup point` : "New city pickup point"}
      recordKey={p?.id ?? NEW}
      description={p ? (p.formattedAddress ?? p.address) : "Yard's own pickup address in a city: a postal or courier office."}
      lead={
        <span aria-hidden className="inline-flex size-11 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] text-ink-2">
          <BuildingsIcon className="size-5" />
        </span>
      }
      badges={p ? p.verified ? <StatusBadge tone="success">Verified</StatusBadge> : <StatusBadge tone="attention">Not verified</StatusBadge> : undefined}
    >
      {p ? (
        <Facts
          items={[
            { label: "Brands on it", value: String(p.brands) },
            { label: "Waiting for it", value: pending ? `${pending} without an address` : "None" },
            { label: "Verified", value: p.verifiedAt ? formatDate(p.verifiedAt) : "Not yet" },
            { label: "Updated", value: formatDate(p.updatedAt) },
          ]}
        />
      ) : null}
      <DetailSection title={p ? "Address" : "Add a city"}>
        {blocked ? (
          <EmptyLine icon={MapPinIcon}>{`${p ? `${p.contactName}, ${p.phone}. ` : ""}${blocked}.`}</EmptyLine>
        ) : (
          <PointForm key={p?.id ?? NEW} point={p} d={d} onSaved={onSaved} />
        )}
      </DetailSection>
      {p && !blocked ? <RemovePoint point={p} onDeleted={onDeleted} /> : null}
    </DetailSheet>
  )
}

function PointForm({ point, d, onSaved }: { point: CityPointDto | null; d: AdminCityPointsDto; onSaved: (p: CityPointDto) => void }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(point))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const country = point?.country ?? d.originCountries[0] ?? "NG"
  const set = (patch: Partial<Draft>) => setDraft((x) => ({ ...x, ...patch }))

  async function save() {
    if (saving) return
    const { body, errors: local } = toBody(draft, country)
    setErrors(local)
    if (!body) {
      document.getElementById(`ccp-${Object.keys(local)[0]}`)?.focus()
      return
    }
    setSaving(true)
    try {
      const r = await saveCityPoint(point?.id ?? null, body)
      if (r.notice) toast.warning(`${r.point.city} pickup point saved, not verified yet`, { description: r.notice })
      else toast.success(r.point.verified ? `${r.point.city} pickup point verified with ${d.provider?.label ?? "the courier service"}` : `${r.point.city} pickup point saved`, r.moved ? { description: `${r.moved === 1 ? "1 brand moves" : `${r.moved} brands move`} with it.` } : undefined)
      onSaved(r.point)
    } catch (e) {
      const f = fieldErrors(e)
      if (Object.keys(f).length) setErrors(f)
      toast.error(errorMessage(e, "Couldn't save the pickup point."))
    } finally {
      setSaving(false)
    }
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault()
      void save()
    }
  }

  return (
    <div className="grid gap-4">
      {point ? (
        point.verified && point.formattedAddress ? (
          <p className="flex items-start gap-2 text-xs text-ink-2">
            <CheckCircleIcon className="mt-0.5 size-3.5 shrink-0 text-violet" aria-hidden />
            {d.provider?.label ?? "The courier service"} collects from {point.formattedAddress}.
          </p>
        ) : (
          <p role="status" className="flex items-start gap-2 text-xs text-ink-2">
            <WarningCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Not verified{d.provider ? ` with ${d.provider.label}` : ""} yet, so no brand is put on it. Save it again to verify it.
          </p>
        )
      ) : (
        <p className="text-xs text-ink-2">Type the office&apos;s address as a rider would find it. {d.provider ? `${d.provider.label} checks it when you save.` : "No courier service is connected: it's checked when one is."} Brands never see the contact details; they see the address in their booking.</p>
      )}
      <fieldset disabled={saving} className="grid gap-4 md:grid-cols-2" onKeyDown={onKey}>
        <Field id="ccp-city" label="City" error={errors.city} hint={`Any city in ${countries[country as CountryCode]?.name ?? country}. One pickup point per city.`}>
          <Input {...control("ccp-city", errors.city, true)} value={draft.city} onChange={(e) => set({ city: e.target.value })} maxLength={80} className={inputClass} />
        </Field>
        <Field id="ccp-state" label="State" optional>
          <Input id="ccp-state" value={draft.state} onChange={(e) => set({ state: e.target.value })} maxLength={80} className={inputClass} />
        </Field>
        <Field id="ccp-address" label="Street address" error={errors.address} className="md:col-span-2" hint="Street, number and area of the postal or courier office.">
          <Input {...control("ccp-address", errors.address, true)} value={draft.address} onChange={(e) => set({ address: e.target.value })} maxLength={300} className={inputClass} />
        </Field>
        <Field id="ccp-contactName" label="Contact name" error={errors.contactName} hint="Who the rider asks for.">
          <Input {...control("ccp-contactName", errors.contactName, true)} value={draft.contactName} onChange={(e) => set({ contactName: e.target.value })} maxLength={120} className={inputClass} />
        </Field>
        <Field id="ccp-phone" label="Phone" error={errors.phone}>
          <Input {...control("ccp-phone", errors.phone)} value={draft.phone} onChange={(e) => set({ phone: e.target.value })} inputMode="tel" maxLength={24} className={inputClass} />
        </Field>
        <Field id="ccp-email" label="Email" error={errors.email} className="md:col-span-2">
          <Input {...control("ccp-email", errors.email)} type="email" value={draft.email} onChange={(e) => set({ email: e.target.value })} maxLength={200} className={inputClass} />
        </Field>
        <Field id="ccp-lat" label="Latitude" optional error={errors.lat} hint="With longitude, sent to the courier so it places the office exactly.">
          <Input {...control("ccp-lat", errors.lat, true)} value={draft.lat} onChange={(e) => set({ lat: e.target.value.replace(/[^\d.-]/g, "").slice(0, 12) })} inputMode="decimal" className={`${inputClass} tabular`} />
        </Field>
        <Field id="ccp-lng" label="Longitude" optional>
          <Input id="ccp-lng" value={draft.lng} onChange={(e) => set({ lng: e.target.value.replace(/[^\d.-]/g, "").slice(0, 12) })} inputMode="decimal" className={`${inputClass} tabular`} />
        </Field>
      </fieldset>
      <div className="flex justify-end">
        <Button type="button" size="sm" variant="primary" className="h-10 w-full sm:h-9 sm:w-fit" loading={saving} onClick={() => void save()}>
          {d.provider ? (point ? "Save and verify" : "Add and verify") : point ? "Save" : "Add pickup point"}
        </Button>
      </div>
    </div>
  )
}

/** Removing a point: inline confirm; the server refuses while any brand ships from it. */
function RemovePoint({ point, onDeleted }: { point: CityPointDto; onDeleted: () => void }) {
  const id = useId()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ActionError | null>(null)
  if (point.brands) {
    return (
      <DetailSection title="Remove">
        <EmptyLine icon={StorefrontIcon}>{`${point.brands === 1 ? "1 brand ships" : `${point.brands} brands ship`} from this point, so it can't be removed. Edit its address instead: they move with it.`}</EmptyLine>
      </DetailSection>
    )
  }
  async function remove() {
    setBusy(true)
    setFailure(null)
    try {
      await deleteCityPoint(point.id)
      toast.success(`${point.city} pickup point removed`)
      onDeleted()
    } catch (e) {
      setFailure(actionError(e, "Couldn't remove the pickup point."))
    } finally {
      setBusy(false)
    }
  }
  return (
    <DetailSection title="Remove">
      {confirming ? (
        <div className={cn("grid gap-3 px-3 py-3", insetClass)} role="group" aria-labelledby={`${id}-title`}>
          <p id={`${id}-title`} className="text-[13px] text-ink">
            Remove the {point.city} pickup point?
          </p>
          <p className="text-[11.5px] text-ink-3">No brand ships from it. Brands in its state without a verified address are then priced from another verified point in the state, or Yard&apos;s own courier price.</p>
          <ActionErrorNote error={failure} onReload={() => window.location.reload()} />
          <div className="flex flex-wrap items-center justify-end gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
            <Button type="button" size="sm" variant="secondary" className="h-10 sm:h-8" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" variant="destructive" className="h-10 sm:h-8" loading={busy} disabled={busy} onClick={() => void remove()}>
              Remove pickup point
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" size="sm" variant="secondary" className="h-10 w-full sm:h-8 sm:w-fit" onClick={() => setConfirming(true)}>
          <TrashIcon /> Remove pickup point
        </Button>
      )}
    </DetailSection>
  )
}
