"use client"

import { useCallback, useState } from "react"
import { CheckCircleIcon, ClockCountdownIcon, EnvelopeSimpleIcon, LinkBreakIcon, MapPinIcon, WarningCircleIcon } from "@phosphor-icons/react"
import { Field, control, inputClass } from "@/components/studio/catalog/fields"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { fillEmpty, UseMyLocation, useMyLocation, type LocationFix } from "@/components/location/use-my-location"
import { withoutCoords } from "@/components/market/checkout/rules"
import { countries, type CountryCode } from "@/config/markets"
import type { PickupLinkSavedDto, PickupLinkViewDto } from "@/lib/api/contracts/shipping"
import { ApiError, errorMessage, fieldErrors } from "@/lib/api/errors"
import { pickupLinkReverse, savePickupByLink } from "@/lib/api/shipping"
import { yardPolicies } from "@/lib/seo/policies"

/**
 * The brand's location-link page (/pickup/{token}, docs/SHIPPING.md › Courier readiness ›
 * Location link). Phone first: the big "Use my current location" button fills the empty address
 * fields (never what the brand typed) and keeps the point for the courier; the brand checks it,
 * adds a phone number and saves. The token stays in the page and is only ever POSTed.
 *
 * Outcomes: done (the success screen), a refused address (a field error; the link still works),
 * the courier service not answering (saved, not verified; the link still works), or the link
 * being used, expired or unknown (a plain message and "Ask Yard for a new link").
 */

type Ok = Extract<PickupLinkViewDto, { state: "ok" }>
type Draft = { contactName: string; phone: string; email: string; address: string; city: string; state: string; lat?: number; lng?: number; geoCity?: string }
type Refusal = { state: "invalid" | "expired" | "used"; brand: string | null; message?: string }

const askForLink = (brand: string | null) => `mailto:${yardPolicies.supportEmail}?subject=${encodeURIComponent(`New pickup location link${brand ? ` for ${brand}` : ""}`)}`

/** Drops the coordinates once the address no longer matches where they were taken (as Studio's form does). */
function keepCoords(d: Draft): Draft {
  if (d.lat === undefined || d.lng === undefined) return d
  return (d.geoCity ?? "").trim().toLowerCase() === d.city.trim().toLowerCase() && d.address.trim() ? d : withoutCoords(d)
}

function check(d: Draft) {
  const errors: Record<string, string> = {}
  if (d.address.trim().length < 5) errors.address = "Add the street address, or tap “Use my current location”."
  if (!d.city.trim()) errors.city = "Add the city."
  if (!d.contactName.trim()) errors.contactName = "Add who the rider asks for."
  if (!/^\+?[0-9 ()-]{6,24}$/.test(d.phone.trim())) errors.phone = "Enter a phone number the rider can call."
  if (!/^\S+@\S+\.\S+$/.test(d.email.trim())) errors.email = "Enter an email address."
  return errors
}

const ORDER = ["address", "city", "contactName", "phone", "email"]

export function PickupLinkForm({ token, view }: { token: string; view: PickupLinkViewDto }) {
  const [refused, setRefused] = useState<Refusal | null>(view.state === "ok" ? null : view)
  const [done, setDone] = useState<PickupLinkSavedDto | null>(null)
  if (done) return <Done result={done} />
  if (refused || view.state !== "ok") return <LinkRefused refusal={refused ?? (view as Refusal)} />
  return <PickupForm token={token} view={view} onDone={setDone} onRefused={setRefused} />
}

function PickupForm({ token, view, onDone, onRefused }: { token: string; view: Ok; onDone: (r: PickupLinkSavedDto) => void; onRefused: (r: Refusal) => void }) {
  const [draft, setDraft] = useState<Draft>(() => ({ ...view.prefill }))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const countryName = countries[view.country as CountryCode]?.name ?? view.country
  const set = (patch: Partial<Draft>) => {
    setDraft((x) => keepCoords({ ...x, ...patch }))
    setErrors((e) => {
      const next = { ...e }
      for (const k of Object.keys(patch)) delete next[k]
      return next
    })
  }

  const fill = useCallback(
    ({ lat, lng, address: a }: LocationFix) => {
      if (a.country && a.country !== view.country) return { ok: false as const, message: `Your location is outside ${countryName}, where riders collect. Type the pickup address instead.` }
      const { values, message } = fillEmpty({ address: { label: "Street address", current: draft.address, next: a.line1 }, city: { label: "City", current: draft.city, next: a.city }, state: { label: "State", current: draft.state, next: a.region } }, a.approximate)
      const next = { ...draft, ...values }
      const samePlace = !a.city || next.city.trim().toLowerCase() === a.city.trim().toLowerCase()
      setDraft(samePlace ? { ...next, lat, lng, geoCity: next.city } : next)
      setErrors((e) => ({ ...e, address: values.address ? "" : (e.address ?? ""), city: values.city ? "" : (e.city ?? "") }))
      return { ok: true as const, message: samePlace ? message : `${message} Your location is in another city, so the rider gets the typed address only.` }
    },
    [draft, view.country, countryName],
  )
  const lookup = useCallback((lat: number, lng: number) => pickupLinkReverse(token, lat, lng), [token])
  const locate = useMyLocation("pickup", fill, lookup)

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (saving) return
    const local = check(draft)
    setErrors(local)
    setFailure(null)
    if (Object.keys(local).length) {
      document.getElementById(`pk-${ORDER.find((k) => local[k]) ?? "address"}`)?.focus()
      return
    }
    setSaving(true)
    try {
      const r = await savePickupByLink({
        token,
        contactName: draft.contactName.trim(),
        phone: draft.phone.trim(),
        email: draft.email.trim(),
        address: draft.address.trim(),
        city: draft.city.trim(),
        ...(draft.state.trim() ? { state: draft.state.trim() } : {}),
        country: view.country,
        ...(draft.lat !== undefined && draft.lng !== undefined ? { lat: draft.lat, lng: draft.lng } : {}),
      })
      if (r.done) {
        onDone(r)
        window.scrollTo({ top: 0 })
      } else setNotice(r.notice)
    } catch (cause) {
      const link = cause instanceof ApiError ? cause.fields?.link : undefined
      if (link === "used" || link === "expired" || link === "invalid") {
        onRefused({ state: link, brand: view.brand, message: cause instanceof ApiError ? cause.message : undefined })
        return
      }
      const f = fieldErrors(cause)
      const fields = Object.fromEntries(Object.entries(f).filter(([k]) => ORDER.includes(k)))
      if (Object.keys(fields).length) {
        setErrors(fields)
        document.getElementById(`pk-${ORDER.find((k) => fields[k])}`)?.focus()
        return
      }
      setFailure(errorMessage(cause, "Your pickup address couldn't be saved. Check your connection and try again."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="grid gap-7">
      <header className="grid gap-3">
        <p className="inline-flex items-center gap-1.5 text-xs text-violet">
          <MapPinIcon weight="fill" aria-hidden className="size-3.5" />
          Pickup spot for riders
        </p>
        <h1 className="font-display text-display-md text-balance break-words text-ink">Where should riders collect from {view.brand}?</h1>
        <p className="text-sm leading-relaxed text-pretty text-ink-2">Stand at your shop (or wherever a rider should collect parcels) and tap the button. Check the address, add a phone number and save. Shoppers only ever see your city.</p>
        {view.cityPoint ? <p className="text-sm leading-relaxed text-pretty text-ink-2">Right now riders collect from Yard&apos;s {view.cityPoint.city} pickup point ({view.cityPoint.address}). Once you save, they come to you instead.</p> : null}
      </header>

      <form onSubmit={save} noValidate className="grid gap-5">
        <UseMyLocation state={locate.state} busy={locate.busy} onStart={() => void locate.start()} disabled={saving} size="lg" />

        <fieldset disabled={saving} className="grid gap-4">
          <legend className="sr-only">Pickup address</legend>
          <Field id="pk-address" label="Street address" error={errors.address || undefined} hint="Street, number and area, as a rider would find it.">
            <Input {...control("pk-address", errors.address || undefined, true)} value={draft.address} onChange={(e) => set({ address: e.target.value })} maxLength={300} autoComplete="street-address" className={inputClass} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id="pk-city" label="City" error={errors.city || undefined}>
              <Input {...control("pk-city", errors.city || undefined)} value={draft.city} onChange={(e) => set({ city: e.target.value })} maxLength={80} autoComplete="address-level2" className={inputClass} />
            </Field>
            <Field id="pk-state" label="State" optional>
              <Input id="pk-state" value={draft.state} onChange={(e) => set({ state: e.target.value })} maxLength={80} autoComplete="address-level1" className={inputClass} />
            </Field>
          </div>
          <p className="-mt-1 text-xs text-ink-3">Country: {countryName}</p>
        </fieldset>

        <fieldset disabled={saving} className="grid gap-4 border-t border-line-soft pt-5">
          <legend className="sr-only">Who the rider asks for</legend>
          <Field id="pk-contactName" label="Who the rider asks for" error={errors.contactName}>
            <Input {...control("pk-contactName", errors.contactName)} value={draft.contactName} onChange={(e) => set({ contactName: e.target.value })} maxLength={120} autoComplete="name" className={inputClass} />
          </Field>
          <Field id="pk-phone" label="Phone" error={errors.phone} hint="The rider calls this number on pickup day.">
            <Input {...control("pk-phone", errors.phone, true)} value={draft.phone} onChange={(e) => set({ phone: e.target.value })} type="tel" inputMode="tel" maxLength={24} autoComplete="tel" className={inputClass} />
          </Field>
          <Field id="pk-email" label="Email" error={errors.email} hint="For the courier service's pickup updates.">
            <Input {...control("pk-email", errors.email, true)} type="email" value={draft.email} onChange={(e) => set({ email: e.target.value })} maxLength={200} autoComplete="email" className={inputClass} />
          </Field>
        </fieldset>

        {notice ? (
          <p role="status" className="flex items-start gap-2 rounded-lg border border-line bg-card px-4 py-3 text-sm leading-relaxed text-ink">
            <ClockCountdownIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-violet" />
            <span className="min-w-0">{notice}</span>
          </p>
        ) : null}
        {failure ? (
          <p role="alert" className="flex items-start gap-2 text-sm text-danger">
            <WarningCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">{failure}</span>
          </p>
        ) : null}

        <Button type="submit" variant="primary" size="lg" className="w-full" loading={saving} disabled={saving}>
          Save pickup address
        </Button>
        <p className="text-center text-xs text-ink-3">
          {view.provider ? `${view.provider} checks the address when you save. ` : ""}This link works once, until {new Date(view.expiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.
        </p>
      </form>
    </div>
  )
}

function Done({ result }: { result: PickupLinkSavedDto }) {
  return (
    <section aria-labelledby="pk-done" className="grid gap-4">
      <CheckCircleIcon weight="fill" aria-hidden className="size-10 text-acid" />
      <h1 id="pk-done" tabIndex={-1} className="font-display text-display-md text-balance break-words text-ink">
        {result.ready ? `Done — shoppers now get live courier prices for ${result.brand}.` : `Done — ${result.brand}'s pickup address is saved.`}
      </h1>
      <p className="text-sm leading-relaxed text-pretty text-ink-2">
        {result.ready
          ? "Riders collect from the address you saved. Shoppers only ever see your city. You can close this page."
          : "Yard finishes setting up live courier prices for you and lets you know. You can close this page."}
      </p>
    </section>
  )
}

const refusalCopy: Record<Refusal["state"], { title: string; body: string }> = {
  used: { title: "This link was already used", body: "Your pickup address is saved. To change it, ask Yard for a new link, or edit it in Studio › Shipping." },
  expired: { title: "This link has expired", body: "Links work for 7 days, and a newer link replaces an older one. Ask Yard for a new link." },
  invalid: { title: "This link isn't valid", body: "Open the whole link from Yard's email or message again, or ask Yard for a new one." },
}

function LinkRefused({ refusal }: { refusal: Refusal }) {
  const c = refusalCopy[refusal.state]
  return (
    <section aria-labelledby="pk-refused" className="grid gap-4">
      <LinkBreakIcon aria-hidden className="size-9 text-ink-3" />
      <h1 id="pk-refused" className="font-display text-display-md text-balance text-ink">
        {c.title}
      </h1>
      <p className="text-sm leading-relaxed text-pretty text-ink-2">{c.body}</p>
      <Button asChild variant="primary" size="lg" className="w-full sm:w-fit">
        <a href={askForLink(refusal.brand)}>
          <EnvelopeSimpleIcon aria-hidden />
          Ask Yard for a new link
        </a>
      </Button>
      <p className="text-xs text-ink-3">Or email {yardPolicies.supportEmail}.</p>
    </section>
  )
}
