"use client"

import Image from "next/image"
import { useCallback, useEffect, useMemo, useState } from "react"
import { AnimatePresence, motion } from "motion/react"
import { CreditCardIcon as CreditCard, HashIcon as Hash, BankIcon as Landmark, PackageIcon as Package, ShieldCheckIcon as ShieldCheck, DeviceMobileIcon as Smartphone, TruckIcon as Truck } from "@phosphor-icons/react"
import { BrandMark } from "@/components/market/brand-mark"
import { Price } from "@/components/market/price"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { countries, type CountryCode, type CurrencyCode } from "@/config/markets"
import { duration, ease } from "@/lib/motion"
import { cn, possessive } from "@/lib/utils"
import type { BrandGroup } from "@/lib/cart"
import { describedBy, Field, inputClass, Notice, OptionCard, OptionGroup } from "./fields"
import { fillEmpty, UseMyLocation, useMyLocation, type LocationFix } from "@/components/location/use-my-location"
import {
  brandGapMessage,
  checkoutCountryField,
  cityLine,
  countryRules,
  locationElsewhereMessage,
  keepCoordsIfSamePlace,
  parsePhone,
  paymentMethodCopy,
  paymentMethodNext,
  paymentSummary,
  type AddressDraft,
  type ContactDraft,
  type FieldErrors,
  type PaymentMethod,
} from "./rules"
import { useCheckoutOptions, usePaymentsMode } from "./payment-options"
import { Bone } from "@/components/feedback/skeletons"
import { CourierVia, RetryButton } from "@/components/market/delivery/delivery-bits"
import { businessDays, formatDay } from "@/lib/shipping/format"
import { arrivalRange, chosenOption, optionKey, optionTitle, type ShippingChoice } from "./shipping"
import { arrivesWords, currentTotals, expressDiffers, expressWords, orderChoice, orderOption, parcelRows, standardDefaults, standardOnly, standardOnlyLine, type OrderTotals, type PlanBrand } from "./delivery-plan"

const selectClass = "w-full data-[size=default]:h-11"
const dialPad: Record<number, string> = { 2: "pl-9", 3: "pl-11", 4: "pl-13" }

/* ---------- 1. Contact ---------- */

export function ContactStep({ value, onChange, errors, country }: { value: ContactDraft; onChange: (v: ContactDraft) => void; errors: FieldErrors; country: CountryCode }) {
  const rules = countryRules[country]
  const set = (k: keyof ContactDraft) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value })
  const phoneHint = `For the couriers. Enter a ${countries[country].name} number or include the country code.`
  return (
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
      <Field id="co-name" label="Full name" error={errors["co-name"]} className="sm:col-span-2">
        <Input {...describedBy("co-name", errors["co-name"])} autoComplete="name" value={value.name} onChange={set("name")} className={inputClass} />
      </Field>
      <Field id="co-email" label="Email" hint="Order updates appear in Notifications. Email receipts start once email is connected." error={errors["co-email"]}>
        <Input {...describedBy("co-email", errors["co-email"], "hint")} type="email" inputMode="email" autoComplete="email" value={value.email} onChange={set("email")} className={inputClass} />
      </Field>
      <Field id="co-phone" label="Phone" hint={phoneHint} error={errors["co-phone"]}>
        <div className="relative">
          <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-ink-2 tabular">
            {rules.dial}
          </span>
          <Input
            {...describedBy("co-phone", errors["co-phone"], "hint")}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder={rules.phoneExample.replace(/^0/, "")}
            value={value.phone}
            onChange={set("phone")}
            className={cn(inputClass, dialPad[rules.dial.length] ?? "pl-13", "tabular")}
          />
        </div>
      </Field>
    </div>
  )
}

/* ---------- 2. Delivery address ---------- */

export function AddressStep({
  value,
  onChange,
  errors,
  country,
  deliveryCountries,
  onCountryChange,
}: {
  value: AddressDraft
  onChange: (v: AddressDraft) => void
  errors: FieldErrors
  country: CountryCode
  /** Yard's delivery area (GET /api/checkout/options `deliveryCountries`): the only countries offered. */
  deliveryCountries: readonly CountryCode[]
  onCountryChange: (c: CountryCode) => void
}) {
  const rules = countryRules[country]
  const countryField = checkoutCountryField(deliveryCountries)
  const change = (next: AddressDraft) => onChange(keepCoordsIfSamePlace(next))
  const set = (k: keyof AddressDraft) => (e: React.ChangeEvent<HTMLInputElement>) => change({ ...value, [k]: e.target.value })
  // "Use my current location": fills the empty fields only, and keeps the coordinates for the courier.
  const fill = useCallback(
    ({ lat, lng, address: a }: LocationFix) => {
      if (a.country && a.country !== country) {
        const where = a.country in countries ? (a.country as CountryCode) : null
        return { ok: false as const, message: locationElsewhereMessage(where, country, deliveryCountries) }
      }
      const region = a.region && (!rules.region.options || rules.region.options.includes(a.region)) ? a.region : null
      const postcode = a.postcode && rules.postcode.pattern.test(a.postcode) ? a.postcode : null
      const { values, message } = fillEmpty(
        { line1: { label: "Street address", current: value.line1, next: a.line1 }, city: { label: "City", current: value.city, next: a.city }, region: { label: rules.region.label, current: value.region, next: region }, postcode: { label: rules.postcode.label, current: value.postcode, next: postcode } },
        a.approximate,
      )
      const next = { ...value, ...values }
      // The coordinates go with the address only when it's the place they were taken (same city).
      const samePlace = !a.city || next.city.trim().toLowerCase() === a.city.trim().toLowerCase()
      onChange(samePlace ? { ...next, lat, lng, geoCity: next.city } : next)
      return { ok: true as const, message: samePlace ? message : `${message} Your location is in another city, so it isn't sent with this address.` }
    },
    [country, deliveryCountries, rules, value, onChange],
  )
  const locate = useMyLocation("shopper", fill)
  return (
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
      <Field id="ad-country" label="Country" hint={countryField.note} className="sm:col-span-2">
        {countryField.fixed ? (
          // One country in Yard's delivery area: a fixed value with the note under it, never a one-item dropdown.
          <Input id="ad-country" aria-describedby="ad-country-hint" value={countries[countryField.fixed].name} readOnly className={inputClass} />
        ) : (
          <Select value={country} onValueChange={(v) => onCountryChange(v as CountryCode)}>
            <SelectTrigger id="ad-country" aria-describedby="ad-country-hint" className={selectClass}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="max-h-72">
              {countryField.options.map((c) => (
                <SelectItem key={c} value={c}>
                  {countries[c].name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </Field>
      <UseMyLocation state={locate.state} busy={locate.busy} onStart={() => void locate.start()} className="sm:col-span-2" />
      <Field id="ad-line1" label="Street address" error={errors["ad-line1"]} className="sm:col-span-2">
        <Input {...describedBy("ad-line1", errors["ad-line1"])} autoComplete="address-line1" value={value.line1} onChange={set("line1")} className={inputClass} />
      </Field>
      <Field id="ad-line2" label="Apartment, suite or floor" optional className="sm:col-span-2">
        <Input id="ad-line2" autoComplete="address-line2" value={value.line2} onChange={set("line2")} className={inputClass} />
      </Field>
      <Field id="ad-city" label="City or town" error={errors["ad-city"]}>
        <Input {...describedBy("ad-city", errors["ad-city"])} autoComplete="address-level2" value={value.city} onChange={set("city")} className={inputClass} />
      </Field>
      <Field id="ad-region" label={rules.region.label} optional={!rules.region.required} error={errors["ad-region"]}>
        {rules.region.options ? (
          <Select value={rules.region.options.includes(value.region) ? value.region : ""} onValueChange={(v) => change({ ...value, region: v })}>
            <SelectTrigger {...describedBy("ad-region", errors["ad-region"])} className={selectClass}>
              <SelectValue placeholder={`Choose a ${rules.region.label.toLowerCase()}`} />
            </SelectTrigger>
            <SelectContent position="popper" className="max-h-72">
              {rules.region.options.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input {...describedBy("ad-region", errors["ad-region"])} autoComplete="address-level1" value={value.region} onChange={set("region")} className={inputClass} />
        )}
      </Field>
      <Field id="ad-postcode" label={rules.postcode.label} optional={!rules.postcode.required} hint={`For example ${rules.postcode.example}`} error={errors["ad-postcode"]}>
        <Input {...describedBy("ad-postcode", errors["ad-postcode"], "hint")} autoComplete="postal-code" value={value.postcode} onChange={set("postcode")} className={cn(inputClass, "uppercase placeholder:normal-case")} />
      </Field>
      {rules.landmark ? (
        <Field id="ad-landmark" label="Nearest landmark" optional hint="A bus stop, church or junction helps the courier find you.">
          <Input id="ad-landmark" aria-describedby="ad-landmark-hint" value={value.landmark} onChange={set("landmark")} className={inputClass} />
        </Field>
      ) : null}
    </div>
  )
}

/* ---------- 3. Shipping per brand ---------- */

export type QuoteStatus = { isLoading: boolean; error: unknown; retry: () => void; retrying?: boolean }

/** Option cards while the quote loads: the shape of the real ones. */
function OptionBones() {
  return (
    <div className="mt-4 grid gap-3 sm:grid-cols-2" aria-hidden>
      <Bone className="h-[76px] w-full rounded-lg" />
      <Bone className="h-[76px] w-full rounded-lg" />
    </div>
  )
}

/**
 * Shipping per brand (§6.5): every option the brand offers to this address, priced and with its
 * estimated arrival, from the server's quote. A brand that can't deliver here blocks the step with
 * the reason; while the quote loads the options are skeletons, and when it can't load the step
 * says so with Retry. Nothing here is a fallback price or date.
 */
export function ShippingStep({
  groups,
  currency,
  country,
  deliveryCountries,
  onChange,
  quote,
  onRemoveBrand,
  choices,
}: {
  groups: BrandGroup[]
  currency: CurrencyCode
  country: CountryCode
  deliveryCountries: readonly CountryCode[]
  onChange: (brandId: string, choice: ShippingChoice) => void
  quote: QuoteStatus
  onRemoveBrand: (brandId: string) => void
  /** The shopper's own per-brand choices (checkout state): a multi-brand order starts on Standard without overriding them. */
  choices?: Record<string, ShippingChoice | undefined>
}) {
  const failed = !quote.isLoading && !!quote.error && groups.every((g) => !g.quote)
  const multi = groups.length > 1
  // Multi-brand (delivery-plan.ts): one order-level choice; it sets per-brand keys the shopper could pick by hand.
  const plan = useMemo<PlanBrand[]>(
    () =>
      groups.map((g) => ({
        id: g.brand.id,
        name: g.brand.name,
        from: g.quote?.brand?.originCity ?? g.brand.city,
        options: g.quote && !g.outsideDelivery && !g.unavailable ? g.options : null,
        chosen: g.quote && !g.outsideDelivery && !g.unavailable ? g.option : null,
      })),
    [groups],
  )
  // A multi-brand order starts on Standard (each brand's cheapest parcel option); a brand the shopper chose stays as chosen.
  const defaults = multi && choices ? standardDefaults(plan, choices) : {}
  const defaultsKey = JSON.stringify(defaults)
  useEffect(() => {
    for (const [brandId, key] of Object.entries(JSON.parse(defaultsKey) as Record<string, string>)) onChange(brandId, key)
  }, [defaultsKey, onChange])
  const [perBrand, setPerBrand] = useState(false)
  const applyPicks = (picks: Record<string, string>) => {
    for (const b of plan) if (picks[b.id] && (!b.chosen || optionKey(b.chosen) !== picks[b.id])) onChange(b.id, picks[b.id])
  }

  const brandSection = (g: BrandGroup) => {
    const option = g.option
    const handling = g.quote?.handling
    const origin = g.quote?.brand ? `${g.quote.brand.originCity}, ${countries[g.quote.brand.originCountry as CountryCode]?.name ?? g.quote.brand.originCountry}` : `${g.brand.city}, ${countries[g.brand.shipsFrom].name}`
    return (
      <section key={g.brand.id} aria-labelledby={`ship-${g.brand.id}`} className="rounded-lg border border-line-soft bg-card p-4 md:p-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandMark brand={g.brand} size="sm" />
            <div className="min-w-0">
              <h3 id={`ship-${g.brand.id}`} className="truncate text-sm text-ink">
                {g.brand.name}
              </h3>
              <p className="text-xs text-ink-2">
                Ships from {origin}.{handling ? ` Usually dispatches in ${businessDays(handling)}.` : ""}
              </p>
            </div>
          </div>
          <div role="img" className="flex -space-x-2" aria-label={`${g.lines.length} ${g.lines.length === 1 ? "piece" : "pieces"}: ${g.lines.map((l) => l.product.name).join(", ")}`}>
            {g.lines.slice(0, 4).map((l) => (
              <span key={l.variant.id} className="relative size-9 overflow-hidden rounded-md border-2 border-card bg-surface">
                <Image src={l.product.images[0].src} alt="" fill sizes="36px" className="object-cover" />
              </span>
            ))}
          </div>
        </header>
        {!g.quote ? (
          quote.isLoading ? (
            <div role="status" aria-label={`Loading shipping options for ${g.brand.name}`}>
              <OptionBones />
            </div>
          ) : failed ? null : (
            <p className="mt-4 text-sm text-ink-2">Shipping for {g.brand.name} couldn&apos;t be calculated.</p>
          )
        ) : g.outsideDelivery ? (
          // Outside Yard's delivery area (the server's list changed under this checkout): the reason, not a broken brand.
          <p role="status" className="mt-4 rounded-md border border-line bg-surface px-3 py-3 text-sm text-ink-2">
            {g.reason ?? `${g.outsideDelivery}.`}
          </p>
        ) : g.unavailable || !option ? (
          <div role="alert" className="mt-4 grid gap-3 rounded-md border border-line bg-surface px-3 py-3 text-sm text-ink">
            {g.quote.courierAtCheckout ? (
              // Ships by courier: never a fixed price in place of the courier's.
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {g.quote.courierPending ? `${g.brand.name} ships by courier, priced once your address is in.` : `${g.brand.name} ships by courier. ${g.reason ?? ""}`}
                <RetryButton onRetry={quote.retry} retrying={quote.retrying} />
              </p>
            ) : (
              <p>{brandGapMessage(g.brand.name, country, deliveryCountries)}</p>
            )}
            <Button type="button" variant="secondary" size="sm" className="w-fit" onClick={() => onRemoveBrand(g.brand.id)}>
              Remove {g.brand.name}&apos;s pieces
            </Button>
          </div>
        ) : (
          <OptionGroup value={optionKey(option)} onValueChange={(v) => onChange(g.brand.id, v)} label={`Shipping for ${g.brand.name}`} className={cn("mt-4", (g.options?.length ?? 0) > 1 && "sm:grid-cols-2")}>
            {(g.options ?? []).map((o) => {
              const range = arrivalRange(o.estimate)
              return (
                <OptionCard
                  key={optionKey(o)}
                  value={optionKey(o)}
                  checked={optionKey(option) === optionKey(o)}
                  ringId={`ship-ring-${g.brand.id}`}
                  title={o.label}
                  description={
                    <>
                      {o.service === "pickup" ? (o.estimate?.arrivalFrom ? `Est. ready ${formatDay(o.estimate.arrivalFrom)}` : "Ready once packed") : range ? `Est. arrival ${range}` : "Estimated arrival unavailable"}
                      <span className="block text-ink-3">{o.service === "pickup" ? "Collect from the brand's store" : o.courier ? (o.courier.eta ?? `${businessDays(o.transit)} in transit`) : `${businessDays(o.transit)} in transit`}</span>
                      {o.courier ? <CourierVia name={o.courier.name} image={o.courier.image} className="mt-1" /> : null}
                    </>
                  }
                  aside={o.free ? "Free" : <Price amount={o.price.amount} currency={currency} />}
                />
              )
            })}
          </OptionGroup>
        )}
        {g.quote?.courierNote && !g.unavailable && option?.courierFallback ? (
          // Yard's own courier price (no live rate for this address right now): information, not an error.
          <p role="status" className="mt-3 flex items-start gap-1.5 text-xs leading-relaxed text-ink-2">
            <Truck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0">{g.quote.courierNote}</span>
          </p>
        ) : null}
        {g.quote?.courierAtCheckout && g.reason && !g.unavailable && option ? (
          <p role="status" className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-relaxed text-ink-2">
            <Truck className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0">{g.reason} Store pickup is still available.</span>
            <RetryButton onRetry={quote.retry} retrying={quote.retrying} />
          </p>
        ) : null}
        {g.quote && option && !g.freeShipping && g.toFreeShipping > 0 && option.service === "standard" ? (
          <p className="mt-3 flex items-start gap-1.5 text-xs leading-relaxed text-ink-2">
            <Truck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0">
              Add <Price amount={g.toFreeShipping} currency={currency} className="text-xs text-ink" /> more from {g.brand.name} for free standard shipping.
            </span>
          </p>
        ) : null}
      </section>
    )
  }

  if (!multi) {
    return (
      <div className="grid grid-cols-1 gap-4">
        {failed ? <ShippingFailed quote={quote} /> : null}
        {groups.map(brandSection)}
        <EstimatesNote />
      </div>
    )
  }

  // A brand that needs the shopper (can't ship here, courier unpriced, pickup only) is always shown in full.
  const needsAttention = (g: BrandGroup) => (!g.quote ? !quote.isLoading && !failed : !!g.outsideDelivery || g.unavailable || !g.option || (!!g.quote.courierAtCheckout && !!g.reason))
  const attention = groups.filter(needsAttention)
  const rest = groups.filter((g) => !needsAttention(g))
  const loading = quote.isLoading && groups.some((g) => !g.quote)
  const pickupOffered = groups.some((g) => g.options?.some((o) => o.service === "pickup"))
  return (
    <div className="grid grid-cols-1 gap-4">
      <Notice icon={Package}>
        Your order comes from {groups.length} brands. Each ships separately from its own studio, so parcels can arrive on different days.
      </Notice>
      {failed ? <ShippingFailed quote={quote} /> : null}
      {loading ? (
        <div role="status" aria-label="Loading delivery options">
          <OptionBones />
        </div>
      ) : !failed ? (
        <OrderDelivery plan={plan} currency={currency} onPick={applyPicks} />
      ) : null}
      {attention.map(brandSection)}
      {!loading && !failed ? <Parcels plan={plan} currency={currency} /> : null}
      {rest.length > 0 && !loading ? (
        <div className="grid gap-4">
          <Button type="button" variant="link" size="sm" aria-expanded={perBrand} aria-controls="ship-per-brand" onClick={() => setPerBrand((v) => !v)} className="h-auto w-fit px-0 py-0.5">
            {perBrand ? "Hide per-brand choices" : pickupOffered ? "Choose per brand (store pickup available)" : "Choose per brand"}
          </Button>
          {perBrand ? (
            <div id="ship-per-brand" className="grid gap-4">
              {rest.map(brandSection)}
            </div>
          ) : null}
        </div>
      ) : null}
      <EstimatesNote />
    </div>
  )
}

function ShippingFailed({ quote }: { quote: QuoteStatus }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-danger/40 bg-danger/5 px-4 py-3 text-sm text-ink">
      Couldn&apos;t calculate shipping.
      <RetryButton onRetry={quote.retry} retrying={quote.retrying} />
    </div>
  )
}

function EstimatesNote() {
  return <p className="text-xs text-ink-3">Delivery dates are estimates, not guarantees. They skip weekends and public holidays.</p>
}

/** "₦5,000", "Free", or "from ₦3,000" while a brand isn't priced yet. */
function TotalAside({ t, currency }: { t: OrderTotals; currency: CurrencyCode }) {
  if (t.partial) {
    return (
      <span className="inline-flex items-baseline gap-1">
        <span className="text-xs text-ink-3">from</span>
        <Price amount={t.total} currency={currency} />
      </span>
    )
  }
  return t.total === 0 ? <>Free</> : <Price amount={t.total} currency={currency} />
}

/**
 * The whole order's delivery in one choice (2+ brands): Standard (each brand's cheapest parcel
 * option), Express (each brand's fastest) when it differs, and Custom once the shopper mixes per
 * brand. Store pickup is never set from here; it lives under "Choose per brand".
 */
function OrderDelivery({ plan, currency, onPick }: { plan: PlanBrand[]; currency: CurrencyCode; onPick: (picks: Record<string, string>) => void }) {
  const standard = orderOption(plan, "cheapest")
  if (Object.keys(standard.picks).length === 0) return null
  const express = expressDiffers(plan) ? orderOption(plan, "fastest") : null
  const choice = orderChoice(plan)
  const custom = choice === "custom" ? currentTotals(plan) : null
  const only = express ? standardOnlyLine(standardOnly(plan)) : null
  const words = (t: OrderTotals) => arrivesWords(t) ?? (t.partial ? "Arrival shown once priced" : "Estimated arrival unavailable")
  return (
    <OptionGroup
      value={choice}
      onValueChange={(v) => {
        if (v === "standard") onPick(standard.picks)
        else if (v === "express" && express) onPick(express.picks)
      }}
      label="Delivery for the whole order"
      className={cn(!!express !== !!custom && "sm:grid-cols-2")}
    >
      <OptionCard value="standard" checked={choice === "standard"} ringId="ship-order-ring" title="Standard" description={words(standard)} aside={<TotalAside t={standard} currency={currency} />} />
      {express ? (
        <OptionCard
          value="express"
          checked={choice === "express"}
          ringId="ship-order-ring"
          title="Express"
          description={
            <>
              {expressWords(plan) ?? words(express)}
              {only ? <span className="block text-ink-3">{only}</span> : null}
            </>
          }
          aside={<TotalAside t={express} currency={currency} />}
        />
      ) : null}
      {custom ? <OptionCard value="custom" checked ringId="ship-order-ring" title="Custom" description={`Your per-brand choices. ${words(custom)}`} aside={<TotalAside t={custom} currency={currency} />} /> : null}
    </OptionGroup>
  )
}

/** "Your parcels" (2+ brands): read-only, each brand by expected arrival with its chosen option. */
function Parcels({ plan, currency }: { plan: PlanBrand[]; currency: CurrencyCode }) {
  const rows = parcelRows(plan)
  return (
    <section aria-labelledby="ship-parcels" className="rounded-lg border border-line-soft bg-card p-4 md:p-5">
      <h3 id="ship-parcels" className="flex items-center gap-2 text-sm text-ink">
        <Package className="size-4 text-violet" aria-hidden />
        Your parcels
      </h3>
      <ol className="mt-3 grid divide-y divide-line-soft">
        {rows.map((r) => (
          <li key={r.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
            <div className="min-w-0 text-xs leading-relaxed">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-sm text-ink">{r.name}</span>
                {r.from ? <span className="text-ink-3">from {r.from}</span> : null}
                {r.mark ? <span className={cn("rounded-full border px-2 py-px text-[11px]", r.mark === "first" ? "border-violet/60 text-ink" : "border-line text-ink-2")}>{r.mark === "first" ? "arrives first" : "arrives last"}</span> : null}
              </p>
              <p className={cn(r.kind === "unpriced" ? "text-ink-3" : "text-ink-2")}>
                {r.words}
                {r.via ? <span className="text-ink-3"> · via {r.via}</span> : null}
              </p>
            </div>
            {r.price !== null ? <span className="shrink-0 text-sm text-ink tabular">{r.free ? "Free" : <Price amount={r.price} currency={currency} />}</span> : null}
          </li>
        ))}
      </ol>
    </section>
  )
}

/* ---------- 4. Payment ---------- */

const methodIcon: Record<PaymentMethod, React.ReactNode> = {
  card: <CreditCard className="size-[18px]" />,
  bank_transfer: <Landmark className="size-[18px]" />,
  ussd: <Hash className="size-[18px]" />,
  mobile_money: <Smartphone className="size-[18px]" />,
}

export function PaymentStep({
  method,
  methods,
  onMethodChange,
  country,
}: {
  method: PaymentMethod
  methods: PaymentMethod[]
  onMethodChange: (m: PaymentMethod) => void
  country: CountryCode
}) {
  const { mode, provider, providerName } = useCheckoutOptions()
  return (
    <div className="grid grid-cols-1 gap-5">
      <OptionGroup value={method} onValueChange={(v) => onMethodChange(v as PaymentMethod)} label="Payment method" className={cn(methods.length === 2 && "sm:grid-cols-2", methods.length === 3 && "md:grid-cols-3")}>
        {methods.map((m) => {
          const copy = paymentMethodCopy(m, country)
          return <OptionCard key={m} value={m} checked={method === m} ringId="pay-ring" icon={methodIcon[m]} title={copy.title} description={copy.body} />
        })}
      </OptionGroup>
      {methods.length === 1 ? (
        <p className="-mt-2 text-xs text-ink-3">
          {provider === "bachs" ? "Bank transfer is offered for payments in NGN, and mobile money for payments in GHS and KES." : "Bank transfer, USSD and mobile money appear for addresses in the countries that use them."}
        </p>
      ) : null}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={method} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: duration.dropdown, ease: ease.out }}>
          <Notice icon={ShieldCheck} className="text-sm">
            <span className="text-ink">{method === "card" ? `You'll enter your card details securely on ${providerName}.` : `You'll finish paying securely on ${providerName}.`}</span> {paymentMethodNext(method, country, providerName)}
          </Notice>
        </motion.div>
      </AnimatePresence>

      <PaymentModeNote mode={mode} />
    </div>
  )
}

/**
 * What this deployment does with the payment. Off: no provider is connected yet, so orders can't be
 * placed (the cart and the details entered are kept). Stub: nothing is charged. Test: Paystack's
 * test mode, pointing to Paystack's own test details. Live, loading or unknown: nothing extra.
 */
export function PaymentModeNote({ mode, className }: { mode: ReturnType<typeof usePaymentsMode>; className?: string }) {
  if (mode === "off") {
    return (
      <p className={cn("text-xs leading-relaxed text-ink-3", className)}>
        Payments open soon. You can browse, save pieces to your cart and get everything ready here; placing orders opens when payments do.
      </p>
    )
  }
  if (mode === "stub") {
    return (
      <p className={cn("text-xs leading-relaxed text-ink-3", className)}>
        Payments aren&apos;t connected here. Placing the order records it as awaiting payment, and nothing is charged.
      </p>
    )
  }
  if (mode === "test") {
    return <TestModeNote className={className} />
  }
  return null
}

function TestModeNote({ className }: { className?: string }) {
  const { providerName } = useCheckoutOptions()
  return (
    <p className={cn("text-xs leading-relaxed text-ink-3", className)}>
      Test mode: no real money moves. On {possessive(providerName)} page, use one of the test cards or test details {providerName} lists in its testing guide.
    </p>
  )
}

/* ---------- 5. Review ---------- */

function ReviewBlock({ title, onChange, children }: { title: string; onChange: () => void; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex items-start justify-between gap-4 px-4 py-4 md:px-5">
      <div className="min-w-0">
        <h3 className="text-xs text-ink-3">{title}</h3>
        <div className="mt-1.5 text-sm leading-relaxed text-ink">{children}</div>
      </div>
      <Button type="button" variant="link" size="sm" onClick={onChange} className="h-auto shrink-0 py-0.5 after:absolute after:-inset-x-2 after:-inset-y-2" aria-label={`Change ${title.toLowerCase()}`}>
        Change
      </Button>
    </section>
  )
}

export function ReviewStep({
  contact,
  address,
  method,
  groups,
  currency,
  country,
  methodFor,
  onEdit,
}: {
  contact: ContactDraft
  address: AddressDraft
  method: PaymentMethod
  groups: BrandGroup[]
  currency: CurrencyCode
  country: CountryCode
  methodFor: (brandId: string) => ShippingChoice
  onEdit: (step: number) => void
}) {
  const rules = countryRules[country]
  const { providerName } = useCheckoutOptions()
  return (
    <div className="divide-y divide-line-soft overflow-hidden rounded-lg border border-line-soft bg-card">
      <ReviewBlock title="Contact" onChange={() => onEdit(0)}>
        <p>{contact.name.trim()}</p>
        <p className="text-ink-2">{contact.email.trim()}</p>
        <p className="text-ink-2 tabular">{parsePhone(contact.phone, country) ?? contact.phone}</p>
      </ReviewBlock>
      <ReviewBlock title="Delivery address" onChange={() => onEdit(1)}>
        <p>{[address.line1.trim(), address.line2.trim()].filter(Boolean).join(", ")}</p>
        <p className="text-ink-2">{[cityLine(address.city, address.region), address.postcode.trim().toUpperCase()].filter(Boolean).join(", ")}</p>
        <p className="text-ink-2">{countries[country].name}</p>
        {rules.landmark && address.landmark.trim() ? <p className="text-ink-3">{address.landmark.trim()}</p> : null}
      </ReviewBlock>
      <ReviewBlock title="Shipping" onChange={() => onEdit(2)}>
        <ul className="grid gap-2">
          {groups.map((g) => {
            const o = chosenOption(g, methodFor(g.brand.id))
            const range = arrivalRange(o?.estimate)
            return (
              <li key={g.brand.id} className="flex flex-wrap items-baseline gap-x-3">
                <span>{g.brand.name}</span>
                {o ? (
                  <span className="text-ink-2">
                    {optionTitle(o)}
                    {range && o.service !== "pickup" ? `, est. arrival ${range}` : o.service === "pickup" && o.estimate?.arrivalFrom ? `, est. ready ${formatDay(o.estimate.arrivalFrom)}` : ""},{" "}
                    {o.free ? "free" : <Price amount={o.price.amount} currency={currency} className="text-ink-2" />}
                  </span>
                ) : (
                  <span className="text-ink-2">{g.outsideDelivery ?? (g.quote ? `Doesn't ship to ${countries[country].name}` : "Shipping not calculated yet")}</span>
                )}
              </li>
            )
          })}
        </ul>
      </ReviewBlock>
      <ReviewBlock title="Payment" onChange={() => onEdit(3)}>
        <p>{paymentSummary(method, country)}</p>
        <p className="text-ink-2">Paid on {providerName} after you place the order</p>
      </ReviewBlock>
    </div>
  )
}
