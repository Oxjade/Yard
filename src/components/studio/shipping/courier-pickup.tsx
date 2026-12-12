"use client"

import { useCallback, useEffect, useId, useState } from "react"
import { CheckCircleIcon, TruckIcon, WarningCircleIcon } from "@phosphor-icons/react"
import { toast } from "sonner"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { Bone } from "@/components/feedback/skeletons"
import { Field, control, inputClass } from "@/components/studio/catalog/fields"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { countries, type CountryCode } from "@/config/markets"
import type { CourierSettingsBody, CourierSettingsDto } from "@/lib/api/contracts/shipping"
import { errorMessage, fieldErrors } from "@/lib/api/errors"
import { getCourierSettings, saveCourierSettings, STUDIO_COURIER_KEY } from "@/lib/api/shipping"
import { useApi } from "@/lib/api/use-api"
import { cn } from "@/lib/utils"
import { withoutCoords } from "@/components/market/checkout/rules"
import { fillEmpty, UseMyLocation, useMyLocation, type LocationFix } from "@/components/location/use-my-location"

/**
 * Studio › Shipping › Delivery providers › Courier pickup (docs/SHIPPING.md): where the courier
 * collects, and the parcel used to price products without a weight. It sits inside the shipping
 * form, so it is a group with its own Save button (type="button") rather than a nested form, and
 * Enter in its fields saves it instead of the shipping settings.
 */

/**
 * `lat`/`lng`: the pickup point (from "Use my current location", or saved), sent with address
 * validation; `geoCity` is the city they belong to, so typing another city drops them.
 */
type Draft = { contactName: string; phone: string; email: string; address: string; city: string; state: string; country: string; weight: string; length: string; width: string; height: string; lat?: number; lng?: number; geoCity?: string }

/** Drops the coordinates once the address no longer matches where they were taken. */
function keepCoords(d: Draft): Draft {
  if (d.lat === undefined || d.lng === undefined) return d
  return (d.geoCity ?? "").trim().toLowerCase() === d.city.trim().toLowerCase() && d.address.trim() ? d : withoutCoords(d)
}

const toDraft = (d: CourierSettingsDto | undefined): Draft => {
  // On Yard's city pickup point the saved details are Yard's office: the brand starts from empty fields (the parcel stays).
  const saved = d?.settings
  const s = saved?.source === "city_default" ? null : saved
  return {
    contactName: s?.contactName ?? "",
    phone: s?.phone ?? "",
    email: s?.email ?? "",
    address: s?.address ?? "",
    city: s?.city ?? "",
    state: s?.state ?? "",
    country: s?.country ?? d?.originCountries[0] ?? "NG",
    weight: saved ? String(saved.parcelWeightGrams / 1000) : "0.5",
    length: String(saved?.parcelLengthCm ?? 30),
    width: String(saved?.parcelWidthCm ?? 25),
    height: String(saved?.parcelHeightCm ?? 10),
    ...(s && s.lat !== null && s.lng !== null ? { lat: s.lat, lng: s.lng, geoCity: s.city } : {}),
  }
}

function toBody(d: Draft): { body: CourierSettingsBody | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  if (!/^\+?[0-9 ()-]{6,24}$/.test(d.phone.trim())) errors.phone = "Enter a phone number the courier can call."
  if (d.email.trim() && !/^\S+@\S+\.\S+$/.test(d.email.trim())) errors.email = "Enter an email address."
  if (d.address.trim().length < 5) errors.address = "Add the street address."
  if (!d.city.trim()) errors.city = "Add the city."
  const kg = Number(d.weight.replace(",", "."))
  if (!Number.isFinite(kg) || kg < 0.01 || kg > 70) errors.parcelWeightGrams = "Use a weight from 0.01 to 70 kg."
  const dims = [d.length, d.width, d.height].map((x) => Number(x))
  if (dims.some((n) => !Number.isInteger(n) || n < 1 || n > 300)) errors.dims = "Use whole centimetres from 1 to 300."
  if (Object.keys(errors).length) return { body: null, errors }
  return {
    body: {
      contactName: d.contactName.trim(),
      phone: d.phone.trim(),
      email: d.email.trim(),
      address: d.address.trim(),
      city: d.city.trim(),
      ...(d.state.trim() ? { state: d.state.trim() } : {}),
      country: d.country,
      parcelWeightGrams: Math.round(kg * 1000),
      parcelLengthCm: dims[0],
      parcelWidthCm: dims[1],
      parcelHeightCm: dims[2],
      ...(d.lat !== undefined && d.lng !== undefined ? { lat: d.lat, lng: d.lng } : {}),
    },
    errors,
  }
}

export function CourierPickup({ brandId, canManage }: { brandId: string | null; canManage: boolean }) {
  const q = useApi<CourierSettingsDto>(brandId ? `${STUDIO_COURIER_KEY}:${brandId}` : null, () => getCourierSettings(), { revalidateOnFocus: false })
  const loaded = !!q.data
  // Links to /studio/shipping#courier-pickup (the readiness banner, the reminder email) land here once it has loaded.
  useEffect(() => {
    if (loaded && window.location.hash === `#${PICKUP_ANCHOR}`) document.getElementById(PICKUP_ANCHOR)?.scrollIntoView({ block: "start" })
  }, [loaded])

  if (!q.data) {
    if (q.error) return <p className="text-sm text-ink-2">{errorMessage(q.error, "Couldn't load the courier settings.")}</p>
    return (
      <div role="status" aria-label="Loading courier settings" className="grid gap-2">
        <Bone className="h-4 w-48" />
        <Bone className="h-9 w-full" />
      </div>
    )
  }
  return <CourierPickupForm key={brandId} id={PICKUP_ANCHOR} data={q.data} canManage={canManage} locateAs="brand" onSave={saveCourierSettings} onSaved={(r) => q.mutate(r)} />
}

const PICKUP_ANCHOR = "courier-pickup"

/**
 * The pickup form itself, shared by Studio (the brand's own address) and Admin › Delivery › Courier
 * readiness (Yard sets it for a founding brand nobody has claimed). `onSave` is the caller's PUT;
 * both reach the same server save, so validation with the courier service is the same.
 */
export function CourierPickupForm({
  id,
  data: d,
  canManage,
  locateAs,
  onSave,
  onSaved,
  audience = "brand",
  className,
}: {
  id?: string
  data: CourierSettingsDto
  canManage: boolean
  locateAs: "brand" | "admin"
  onSave: (body: CourierSettingsBody) => Promise<CourierSettingsDto>
  onSaved: (dto: CourierSettingsDto) => void
  /** "admin": Yard is setting it for the brand (the intro says so). */
  audience?: "brand" | "admin"
  className?: string
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(d))
  const [loadedFor, setLoadedFor] = useState<string>(() => d.settings?.updatedAt ?? "none")
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const uid = useId()
  // "Use my current location": fills the empty address fields only and keeps the point for the courier.
  const fill = useCallback(
    ({ lat, lng, address: a }: LocationFix) => {
      if (a.country && a.country !== draft.country) {
        return { ok: false as const, message: `Your location is outside ${countries[draft.country as CountryCode]?.name ?? draft.country}, where couriers collect. Type the pickup address instead.` }
      }
      const { values, message } = fillEmpty({ address: { label: "Street address", current: draft.address, next: a.line1 }, city: { label: "City", current: draft.city, next: a.city }, state: { label: "State", current: draft.state, next: a.region } }, a.approximate)
      const next = { ...draft, ...values }
      const samePlace = !a.city || next.city.trim().toLowerCase() === a.city.trim().toLowerCase()
      setDraft(samePlace ? { ...next, lat, lng, geoCity: next.city } : next)
      return { ok: true as const, message: samePlace ? message : `${message} Your location is in another city, so it isn't sent with this address.` }
    },
    [draft],
  )
  const locate = useMyLocation(locateAs, fill)

  // The saved values fill the fields again after each save.
  const stamp = d.settings?.updatedAt ?? "none"
  if (stamp !== loadedFor) {
    setDraft(toDraft(d))
    setLoadedFor(stamp)
  }

  const set = (patch: Partial<Draft>) => setDraft((x) => keepCoords({ ...x, ...patch }))
  const disabled = !canManage || saving

  async function save() {
    if (disabled) return
    const { body, errors: local } = toBody(draft)
    setErrors(local)
    if (!body) {
      const first = Object.keys(local)[0]
      document.getElementById(`cp-${first === "dims" ? "length" : first === "parcelWeightGrams" ? "weight" : first}`)?.focus()
      return
    }
    setSaving(true)
    try {
      const r = await onSave(body)
      // A notice over a verified address: the courier service didn't confirm the new one, so the
      // verified address still stands (server savePickupFor). The fields keep what was typed, so it
      // can be corrected and saved again.
      const kept = !!r.notice && !!r.settings?.verified
      if (kept) setLoadedFor(r.settings?.updatedAt ?? "none")
      onSaved(r)
      if (kept) toast.warning("New address not confirmed yet", { description: r.notice })
      else if (r.notice) toast.warning("Pickup address saved, not verified yet", { description: r.notice })
      else toast.success(r.settings?.verified ? `Pickup address verified with ${r.provider?.label ?? "the courier service"}` : "Pickup address saved")
    } catch (e) {
      const f = fieldErrors(e)
      if (Object.keys(f).length) setErrors(f)
      toast.error(errorMessage(e))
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
  const s = d.settings

  return (
    <div id={id} role="group" aria-labelledby={`${uid}-title`} className={cn("grid scroll-mt-24 gap-4", audience === "brand" && "border-t border-line-soft pt-4", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <TruckIcon className={d.available ? "mt-0.5 size-4 shrink-0 text-violet" : "mt-0.5 size-4 shrink-0 text-ink-3"} aria-hidden />
          <div className="min-w-0">
            <h3 id={`${uid}-title`} className="text-sm text-ink">
              Courier pickup{d.provider ? ` with ${d.provider.label}` : ""}
            </h3>
            <p className="text-xs text-ink-2">
              {audience === "admin"
                ? d.available
                  ? `Where couriers collect for this brand. Shoppers paying in ${d.currency} already get courier prices at checkout; once ${d.provider?.label ?? "the courier service"} verifies this address, they're priced from it and riders collect here. Saved as Yard; the owner can change it after claiming.`
                  : "No courier service is connected on Yard yet. Save the pickup address now and it's checked when one is."
                : d.available
                  ? `Shoppers paying in ${d.currency} see live courier prices at checkout. You book the pickup from the order; Yard pays the courier, and the shipping the shopper paid never counts toward your earnings.`
                  : "No courier service is connected on Yard yet. Save your pickup address now and it's checked when one is."}
            </p>
          </div>
        </div>
        {s?.cityPoint ? (
          <StatusBadge tone="info">Yard&apos;s {s.cityPoint.city} point</StatusBadge>
        ) : s ? (
          s.verified ? <StatusBadge tone="success">Verified</StatusBadge> : <StatusBadge tone="attention">Not verified</StatusBadge>
        ) : (
          <StatusBadge tone="muted">Not set</StatusBadge>
        )}
      </div>
      {d.provider?.sandbox ? <p className="rounded-md border border-line-soft bg-surface px-3 py-2 text-xs text-ink-2">Test mode: bookings go to the courier service&apos;s sandbox. No courier collects and nothing is charged.</p> : null}
      {s?.cityPoint ? (
        <p role="status" className="flex items-start gap-2 text-xs text-ink-2">
          <WarningCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {audience === "admin"
            ? `Ships from Yard's ${s.cityPoint.city} pickup point (${s.cityPoint.address}) for now. Saving this brand's exact spot here replaces it.`
            : `Your deliveries start from Yard's ${s.cityPoint.city} pickup point (${s.cityPoint.address}) for now: riders collect there. Tap "Use my current location" at your shop and save, so riders collect from you.`}
        </p>
      ) : d.blocker && d.available ? (
        <p role="status" className="flex items-start gap-2 text-xs text-ink-2">
          <WarningCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {d.blocker}
        </p>
      ) : s?.verified && s.formattedAddress ? (
        <p className="flex items-start gap-2 text-xs text-ink-2">
          <CheckCircleIcon className="mt-0.5 size-3.5 shrink-0 text-violet" aria-hidden />
          Couriers collect from {s.formattedAddress}.
        </p>
      ) : null}
      <fieldset disabled={disabled} className="grid gap-4 md:grid-cols-2" onKeyDown={onKey}>
        <Field id="cp-contactName" label="Contact name" optional error={errors.contactName} hint="Who the rider asks for. Leave empty to use your name.">
          <Input {...control("cp-contactName", errors.contactName)} value={draft.contactName} onChange={(e) => set({ contactName: e.target.value })} maxLength={120} autoComplete="name" className={inputClass} />
        </Field>
        <Field id="cp-phone" label="Phone" error={errors.phone} hint="The courier calls this number on pickup day.">
          <Input {...control("cp-phone", errors.phone, true)} value={draft.phone} onChange={(e) => set({ phone: e.target.value })} inputMode="tel" maxLength={24} autoComplete="tel" className={inputClass} />
        </Field>
        <Field id="cp-email" label="Email" optional error={errors.email} hint="Leave empty to use the brand's account email.">
          <Input {...control("cp-email", errors.email)} type="email" value={draft.email} onChange={(e) => set({ email: e.target.value })} maxLength={200} autoComplete="email" className={inputClass} />
        </Field>
        <Field id="cp-country" label="Country" hint={`Couriers collect in ${d.originCountries.map((c) => countries[c as CountryCode]?.name ?? c).join(", ")}.`}>
          <Input id="cp-country" value={countries[draft.country as CountryCode]?.name ?? draft.country} readOnly className={inputClass} />
        </Field>
        {canManage ? <UseMyLocation state={locate.state} busy={locate.busy} onStart={() => void locate.start()} disabled={disabled} className="md:col-span-2" /> : null}
        <Field id="cp-address" label="Street address" error={errors.address} className="md:col-span-2" hint="Street, number and area, as a courier would find it. Shoppers never see it.">
          <Input {...control("cp-address", errors.address, true)} value={draft.address} onChange={(e) => set({ address: e.target.value })} maxLength={300} autoComplete="street-address" className={inputClass} />
        </Field>
        <Field id="cp-city" label="City" error={errors.city}>
          <Input {...control("cp-city", errors.city)} value={draft.city} onChange={(e) => set({ city: e.target.value })} maxLength={80} className={inputClass} />
        </Field>
        <Field id="cp-state" label="State" optional>
          <Input id="cp-state" value={draft.state} onChange={(e) => set({ state: e.target.value })} maxLength={80} className={inputClass} />
        </Field>
        <Field id="cp-weight" label="Weight per piece (kg)" error={errors.parcelWeightGrams} hint="Packed, for products without their own weight.">
          <Input {...control("cp-weight", errors.parcelWeightGrams, true)} value={draft.weight} onChange={(e) => set({ weight: e.target.value.replace(/[^\d.,]/g, "").slice(0, 6) })} inputMode="decimal" className={`${inputClass} tabular`} />
        </Field>
        <div className="grid min-w-0 content-start gap-1.5">
          <span className="text-[13px] text-ink" id="cp-dims-label">
            Box size (cm)
          </span>
          <div className="flex items-center gap-2" role="group" aria-labelledby="cp-dims-label">
            <Input id="cp-length" aria-label="Length in cm" aria-invalid={errors.dims ? true : undefined} value={draft.length} onChange={(e) => set({ length: e.target.value.replace(/\D/g, "").slice(0, 3) })} inputMode="numeric" className={`${inputClass} min-w-0 flex-1 tabular`} />
            <span aria-hidden className="text-ink-3">×</span>
            <Input id="cp-width" aria-label="Width in cm" aria-invalid={errors.dims ? true : undefined} value={draft.width} onChange={(e) => set({ width: e.target.value.replace(/\D/g, "").slice(0, 3) })} inputMode="numeric" className={`${inputClass} min-w-0 flex-1 tabular`} />
            <span aria-hidden className="text-ink-3">×</span>
            <Input id="cp-height" aria-label="Height in cm" aria-invalid={errors.dims ? true : undefined} value={draft.height} onChange={(e) => set({ height: e.target.value.replace(/\D/g, "").slice(0, 3) })} inputMode="numeric" className={`${inputClass} min-w-0 flex-1 tabular`} />
          </div>
          {errors.dims ? <p className="text-xs text-danger">{errors.dims}</p> : <p className="text-xs text-ink-3">Length × width × height of your usual box.</p>}
        </div>
      </fieldset>
      {canManage ? (
        <div className="flex justify-end">
          <Button type="button" size="sm" variant="secondary" loading={saving} onClick={() => void save()}>
            {d.available ? "Save and verify pickup address" : "Save pickup address"}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
