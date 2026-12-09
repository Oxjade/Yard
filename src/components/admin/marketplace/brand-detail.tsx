"use client"

import { BankLogo } from "@/components/media/bank-logo"
import { BrandLogo } from "@/components/market/brand-logo"
import { useId, useState } from "react"
import { CheckCircleIcon, CircleDashedIcon, ClockIcon, XCircleIcon } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { useAsyncAction } from "@/hooks/use-async-action"
import { useNow } from "@/hooks/use-now"
import { STUDIO_BRAND_ID } from "@/lib/data/brands"
import type { AuditEntry, BrandApplication } from "@/lib/data/admin"
import { formatMoney } from "@/lib/money"
import { useAdmin } from "@/lib/stores/admin"
import { sampleOnly, useAdminBrowserAudit, useAdminSampleData } from "../sample"
import { cn } from "@/lib/utils"
import { BrandEmailSection } from "./brand-email-section"
import { PublishForBrandSection } from "./publish-for-brand-section"
import { StorefrontSection, type StorefrontAction, type StorefrontTarget } from "./storefront-dialog"
import { allowedBrandActions, brandActions, onServer, useBrandStatusBlock, type BrandActionKey } from "./brand-actions"
import { AdminImg, ServerActivity, TrustActionBar, useAdminSession } from "@/components/admin/trust/shared"
import { verificationChecklist, type CheckState } from "./derive"
import { BrandPayoutAccount } from "./brand-payout-account"
import { ActivityList, DetailSection, DetailSheet, Facts, LinkRow, insetClass } from "./detail-sheet"
import { categoryName, countryName, daysSince, formatDate, plural, relDays } from "./format"
import { brandStatusMeta, kycMeta, riskMeta } from "./meta"
import { useLast } from "./use-last"
import { WebsitePiecesTray } from "@/components/admin/importer/website-watch"
import { ImportedStockAction } from "@/components/admin/importer/imported-stock-action"
import { DeleteBrandSection, type DeleteTarget } from "./delete-brand-dialog"
import { applicationLabel } from "./all-brands"

const NOTE_ACTION = "Added internal note"

const checkIcon: Record<CheckState, { icon: React.ComponentType<{ className?: string }>; className: string; label: string }> = {
  done: { icon: CheckCircleIcon, className: "text-violet", label: "Done" },
  review: { icon: ClockIcon, className: "text-ink-2", label: "In review" },
  missing: { icon: CircleDashedIcon, className: "text-ink-3", label: "Missing" },
  failed: { icon: XCircleIcon, className: "text-danger", label: "Failed" },
}

/** Whether an audit entry is about this brand: by record id when the entry carries one, else by the name it was logged under. */
function isAbout(e: AuditEntry, a: BrandApplication) {
  if (e.subjectId) return e.subjectId === a.id
  return e.target === a.brandName || e.target.startsWith(`${a.brandName},`) || e.target.startsWith(`${a.brandName} (`) || e.target.endsWith(`(${a.brandName})`)
}

/**
 * The review sheet for one application. The page passes the record it resolved (a live Studio
 * application or a sample one), so the sheet shows whatever the Brands table lists.
 */
export function BrandDetail({
  app: current,
  open,
  onOpenChange,
  onDecide,
  onDelete,
  onStorefront,
}: {
  app: BrandApplication | null
  open: boolean
  onOpenChange: (o: boolean) => void
  onDecide: (key: BrandActionKey, a: BrandApplication) => void
  /** Admin › Brands › Delete brand (owner admins; the section hides itself for everyone else). */
  onDelete?: (t: DeleteTarget) => void
  /** Admin › Brands › Publish / Unpublish storefront (storefront-dialog.tsx): opens the confirmation. */
  onStorefront?: (t: StorefrontTarget, action: StorefrontAction) => void
}) {
  // Keep the last record while the sheet animates out.
  // Relative days count from the same today as every other Control Center page.
  const now = useNow(60_000)
  const app = useLast(current)
  const audit = useAdminBrowserAudit()
  const sample = useAdminSampleData()
  const storeModeration = useAdmin((s) => s.moderation)
  // The moderation cases are sample ones: a real brand never matches them by name.
  const moderation = sampleOnly(sample.on, storeModeration)
  const blockFor = useBrandStatusBlock()
  const canPropose = useAdminSession().can("catalog.propose")

  if (!app) return null

  const entries = audit.filter((e) => isAbout(e, app))
  const notes = entries.filter((e) => e.action === NOTE_ACTION)
  const checklist = verificationChecklist(app)
  const done = checklist.filter((c) => c.state === "done").length
  const cases = moderation.filter((m) => m.brandName === app.brandName)
  const openCases = cases.filter((m) => m.status === "open" || m.status === "escalated").length
  const status = brandStatusMeta[app.status]
  const age = daysSince(app.submittedAt, now)
  // A brand from All brands without a submitted application has no submission to show.
  const submitted = !app.listing || (app.listing.dated && app.listing.application !== "none" && app.listing.application !== "draft")
  const submittedExtra = submitted ? [{ at: app.submittedAt, label: "Application submitted", detail: `${app.products} products, ${categoryName(app.category).toLowerCase()}` }] : []

  return (
    <DetailSheet
      open={open}
      onOpenChange={onOpenChange}
      title={app.brandName}
      recordKey={app.id}
      description={`@${app.handle}, ${countryName(app.country)}`}
      lead={<BrandLogo name={app.brandName} src={app.logoSrc} size="md" />}
      badges={
        <>
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
          {/* A brand opened from All brands has no KYC or risk on record here: its application state instead. */}
          {app.listing ? (
            <StatusBadge tone="muted">{applicationLabel[app.listing.application]}</StatusBadge>
          ) : (
            <>
              <StatusBadge tone={kycMeta[app.kyc].tone}>KYC {kycMeta[app.kyc].label.toLowerCase()}</StatusBadge>
              <StatusBadge tone={riskMeta[app.risk].tone}>{riskMeta[app.risk].label} risk</StatusBadge>
            </>
          )}
          {app.listing?.founding ? <StatusBadge tone="info">Founding</StatusBadge> : null}
          {app.brandId === STUDIO_BRAND_ID ? <StatusBadge tone="muted">Studio brand</StatusBadge> : null}
          {app.closedAt ? <StatusBadge tone="danger">Closed</StatusBadge> : null}
        </>
      }
      actions={
        <TrustActionBar
          note={`${app.status === "pending_review" && !app.listing ? `${age === 0 ? "Submitted today. " : `In the queue for ${plural(age, "day")}. `}` : ""}${onServer(app) ? "Enforced on Yard's server." : "Sample application in this browser only."} Every decision needs a reason and is recorded in the audit log.`}
          actions={allowedBrandActions(app).map((key) => ({ key, label: brandActions[key].label, icon: brandActions[key].icon, variant: brandActions[key].button, disabledReason: blockFor(app), onSelect: () => onDecide(key, app) }))}
        />
      }
    >
      <Facts
        items={[
          { label: "Category", value: categoryName(app.category) },
          { label: "Products", value: <span className="tabular">{app.products}</span> },
          app.listing
            ? { label: "On Yard since", value: app.listing.dated ? <time dateTime={app.submittedAt}>{formatDate(app.submittedAt)}</time> : <span className="text-ink-2">Not on record</span> }
            : { label: "Submitted", value: <time dateTime={app.submittedAt}>{formatDate(app.submittedAt)}</time> },
          { label: "Open cases", value: openCases ? <span className="text-acid tabular">{openCases}</span> : <span className="text-ink-2">None</span> },
        ]}
      />

      {app.brandId ? <ProductsSection appId={app.id} brandId={app.brandId} brandName={app.brandName} products={app.products} canPropose={canPropose} /> : null}

      {app.brandId ? <BrandPayoutAccount brandId={app.brandId} handle={app.handle} /> : null}
      {app.brandId ? (
        <DetailSection title="Pickup address">
          <LinkRow href={`/admin/delivery?pickup=${encodeURIComponent(app.brandId)}#courier-readiness`} label="Set pickup address" hint="Where couriers collect, so Shipbubble can price delivery" />
        </DetailSection>
      ) : null}

      {app.brandId && onStorefront ? (
        <StorefrontSection key={app.brandId} brandId={app.brandId} brandName={app.brandName} onAsk={onStorefront} />
      ) : app.brandId && app.status !== "pending_review" && (!app.onboardingId || app.reviewed) ? (
        <PublishForBrandSection brandId={app.brandId} brandName={app.brandName} />
      ) : null}

      {app.application ? <ApplicationSection data={app.application} /> : null}

      <DetailSection title="Verification" aside={<span className="text-[11px] text-ink-3 tabular">{done} of {checklist.length} complete</span>}>
        <ul className={cn("divide-y divide-white/[0.07]", insetClass)}>
          {checklist.map((c) => {
            const meta = checkIcon[c.state]
            return (
              <li key={c.key} className="flex items-start gap-2.5 px-3 py-2.5">
                <meta.icon className={cn("mt-0.5 size-4 shrink-0", meta.className)} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] text-ink">{c.label}</span>
                  <span className="block text-[11.5px] text-ink-3">{c.detail}</span>
                </span>
                <span className={cn("shrink-0 text-[11px]", c.state === "failed" ? "text-danger" : c.state === "done" ? "text-ink-2" : "text-ink-3")}>{meta.label}</span>
              </li>
            )
          })}
        </ul>
      </DetailSection>

      <DetailSection title="Notes">
        <div className={insetClass}>
          <div className="px-3 py-2.5">
            <p className="text-[11px] text-ink-3">Review summary</p>
            <p className="mt-0.5 text-[13px] text-ink-2">{app.notes}</p>
          </div>
          {notes.length ? (
            <ul className="divide-y divide-white/[0.07] border-t border-white/[0.07]">
              {notes.map((x) => (
                <li key={x.id} className="px-3 py-2.5">
                  <p className="text-[13px] text-ink">{x.reason}</p>
                  <p className="mt-0.5 text-[11px] text-ink-3">{x.actor}, {relDays(x.at, now).toLowerCase()}</p>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <NoteForm key={app.id} brandName={app.brandName} />
      </DetailSection>

      {app.brandId ? <BrandEmailSection brandId={app.brandId} brandName={app.brandName} /> : null}

      <DetailSection title="Activity">
        {app.brandId ? (
          <ServerActivity subjectIds={[app.brandId]} legacy={entries.filter((e) => e.action !== NOTE_ACTION)} extra={submittedExtra} />
        ) : (
          <ActivityList entries={entries.filter((e) => e.action !== NOTE_ACTION)} extra={submittedExtra} />
        )}
      </DetailSection>

      <DetailSection title="Links">
        <ul className="grid gap-1.5">
          {app.brandId && (!app.onboardingId || app.reviewed) ? (
            <li>
              <LinkRow href={`/brands/${app.handle}`} label="View storefront" hint={`/brands/${app.handle}`} />
            </li>
          ) : (
            <li className="rounded-[10px] border border-dashed border-white/10 px-3 py-2.5 text-[12px] text-ink-3">{app.status === "pending_review" ? "No storefront yet. It appears once the brand is approved and publishes." : "This brand has no public storefront."}</li>
          )}
          <li>
            <LinkRow
              href={cases.length ? `/admin/products?case=${(cases.find((m) => m.status === "open" || m.status === "escalated") ?? cases[0]).id}` : "/admin/products"}
              label={cases.length ? "Moderation cases" : "Moderation queue"}
              hint={cases.length ? `${plural(cases.length, "case")} for this brand, ${openCases} open` : "No cases for this brand"}
            />
          </li>
          {app.brandId && (!app.onboardingId || app.reviewed) ? (
            <li>
              <LinkRow href={`/admin/finance?tab=payouts&focus=po_${app.handle}`} label="Payouts and ledger" hint="This brand's payout in Finance" />
            </li>
          ) : null}
        </ul>
      </DetailSection>

      {app.brandId && onDelete ? <DeleteBrandSection target={{ brandId: app.brandId, name: app.brandName, handle: app.handle }} closedAt={app.closedAt} onAsk={onDelete} /> : null}
    </DetailSheet>
  )
}

/**
 * Helping the brand list: first after the facts, since that's what an admin usually opens a brand
 * for. Add a product for the brand (it accepts the suggestion before anything goes live) or see
 * what Yard already suggested. Only the product count on file is known here, not drafts vs published.
 */
function ProductsSection({ appId, brandId, brandName, products, canPropose }: { appId: string; brandId: string; brandName: string; products: number; canPropose: boolean }) {
  return (
    <DetailSection title="Products" aside={<span className="text-[11px] text-ink-3 tabular">{plural(products, "product")} on file</span>}>
      <p className="text-[12px] text-ink-3">Drafts aren&apos;t visible to shoppers until the brand publishes them.</p>
      {canPropose ? <WebsitePiecesTray key={brandId} brandId={brandId} /> : null}
      {canPropose ? (
        <ul className="grid gap-1.5">
          <li>
            <LinkRow href={`/admin/products/suggestions/new?brand=${encodeURIComponent(brandId)}`} label="Add product for brand" hint="The brand accepts it before it goes live" />
          </li>
          <li>
            <LinkRow href={`/admin/brands/${encodeURIComponent(brandId)}/import?from=${encodeURIComponent(`/admin/brands?review=${appId}`)}`} label="Import from website" hint={`Copy ${brandName}'s products from their own shop`} />
          </li>
          <li>
            <LinkRow href={`/admin/products/suggestions?brand=${encodeURIComponent(brandId)}&status=all`} label="Suggestions from Yard" hint={`What Yard suggested to ${brandName}`} />
          </li>
          <li>
            <ImportedStockAction brandId={brandId} brandName={brandName} />
          </li>
        </ul>
      ) : null}
    </DetailSection>
  )
}

/** What a submitted Studio application says, as the applicant wrote it: brand, business, first product and payout. */
function ApplicationSection({ data }: { data: NonNullable<BrandApplication["application"]> }) {
  const { brand, storefront, business, product, payments } = data
  // The applicant's own uploads are private until approval: read them as admin (brands.restrict, audited).
  const mediaSrc = (id: string) => `/api/media/${encodeURIComponent(id)}?as=admin`
  const photos = [
    ...(brand?.logoMediaId ? [{ key: "logo", src: mediaSrc(brand.logoMediaId), alt: "Logo" }] : []),
    ...(storefront?.coverMediaId || storefront?.coverPath ? [{ key: "cover", src: storefront.coverMediaId ? mediaSrc(storefront.coverMediaId) : storefront.coverPath!, alt: "Storefront cover" }] : []),
    ...(product?.images ?? []).map((image, i) => ({ key: `product-${i}`, src: "mediaId" in image ? mediaSrc(image.mediaId) : image.path, alt: image.alt || `First product, photo ${i + 1}` })),
  ]
  const sizes = product?.sizes?.map((x) => `${x.label} (${x.stock})`).join(", ")
  const rows: { label: string; value: string | null | undefined; lead?: React.ReactNode }[] = [
    { label: "About the brand", value: brand?.description },
    { label: "Seller", value: [business?.sellerType === "company" ? "Company" : business?.sellerType ? "Individual" : null, business?.legalName].filter(Boolean).join(", ") },
    { label: "Based in", value: [business?.city, business?.country ? countryName(business.country) : null].filter(Boolean).join(", ") },
    { label: "First product", value: product?.name ? `${product.name}${product.priceMinor != null && business?.currency ? `, ${formatMoney(product.priceMinor, business.currency)}` : ""}` : null },
    { label: "Options and stock", value: sizes },
    { label: "Payout", value: [payments?.bankName, payments?.accountLast4 ? `account ending ${payments.accountLast4}` : null].filter(Boolean).join(", ") || null, lead: payments?.bankName ? <BankLogo name={payments.bankName} size="xs" decorative /> : null },
    { label: "Processing time", value: payments?.processingMin != null && payments.processingMax != null ? `${payments.processingMin} to ${plural(payments.processingMax, "day")}` : null },
  ]
  return (
    <DetailSection title="Application">
      <dl className={cn("divide-y divide-white/[0.07]", insetClass)}>
        {rows.map((r) => (
          <div key={r.label} className="grid gap-0.5 px-3 py-2.5">
            <dt className="text-[11px] text-ink-3">{r.label}</dt>
            <dd className={cn("text-[13px] break-words", r.value ? "text-ink-2" : "text-ink-3", r.value && r.lead && "flex items-center gap-2")}>
              {r.value && r.lead ? r.lead : null}
              {r.value || "Not given"}
            </dd>
          </div>
        ))}
        <div className="grid gap-1.5 px-3 py-2.5">
          <dt className="text-[11px] text-ink-3">Photos</dt>
          <dd className={cn("text-[13px]", photos.length ? "flex flex-wrap gap-2" : "text-ink-3")}>
            {photos.length
              ? photos.map((p) => (
                  <AdminImg key={p.key} src={p.src} alt={p.alt} className="size-16 rounded-md border border-white/8" />
                ))
              : "Not given"}
          </dd>
        </div>
      </dl>
    </DetailSection>
  )
}

/** An internal note on the brand, written to the audit log. The note appearing in the list above is the confirmation. */
function NoteForm({ brandName }: { brandName: string }) {
  const id = useId()
  const log = useAdmin((s) => s.log)
  const [text, setText] = useState("")
  const [error, setError] = useState<string | null>(null)
  const save = useAsyncAction((note: string) => {
    log(NOTE_ACTION, brandName, note)
    setText("")
  })

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const v = text.trim()
    if (v.length < 3) {
      setError("Write the note first: at least 3 characters.")
      document.getElementById(`${id}-note`)?.focus()
      return
    }
    setError(null)
    void save.run(v)
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-1.5">
      <Label htmlFor={`${id}-note`} className="text-[12px] text-ink-2">
        Internal note
      </Label>
      <Textarea
        id={`${id}-note`}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          if (error) setError(null)
        }}
        rows={2}
        placeholder="Something the next reviewer should know"
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-err` : `${id}-hint`}
        className="min-h-16 rounded-md border-white/10 bg-white/[0.02] text-[13px]"
      />
      <div className="flex items-center justify-between gap-2">
        {error ? (
          <p id={`${id}-err`} role="alert" className="text-xs text-danger">{error}</p>
        ) : (
          <p id={`${id}-hint`} className="text-[11px] text-ink-3">Internal only. Brands never see notes.</p>
        )}
        <Button type="submit" size="sm" variant="secondary" className="h-10 sm:h-8" loading={save.pending} success={save.succeeded}>
          Add note
        </Button>
      </div>
    </form>
  )
}
