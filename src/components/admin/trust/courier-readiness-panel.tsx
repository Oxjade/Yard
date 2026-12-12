"use client"

import { useEffect, useId, useState } from "react"
import { BellRingingIcon, BuildingsIcon, EyeIcon, LinkSimpleIcon, MapPinIcon, PaperPlaneTiltIcon, StorefrontIcon } from "@phosphor-icons/react"
import { toast } from "sonner"
import { DataTable, type Column, type RowAction } from "@/components/dashboard/data-table"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { Bone } from "@/components/feedback/skeletons"
import { CopyValue } from "@/components/admin/marketplace/bits"
import { DetailSection, DetailSheet, EmptyLine, Facts, insetClass } from "@/components/admin/marketplace/detail-sheet"
import { formatDate, formatDateTime } from "@/components/admin/marketplace/format"
import { useSearchParam, writeParams } from "@/components/admin/marketplace/url-state"
import { useLast } from "@/components/admin/marketplace/use-last"
import { Panel } from "@/components/admin/ui/panel"
import { Segmented } from "@/components/admin/ui/segmented"
import { Button } from "@/components/ui/button"
import { CourierPickupForm } from "@/components/studio/shipping/courier-pickup"
import type { AdminCourierReadinessDto, CourierReadinessRowDto, CourierSettingsDto, PickupLinkSentDto } from "@/lib/api/contracts/shipping"
import { errorMessage, isApiError } from "@/lib/api/errors"
import { ADMIN_CITY_POINTS_KEY, ADMIN_COURIER_READINESS_KEY, adminPickupKey, applyCityPointToBrand, createPickupLink, getAdminCourierReadiness, getAdminPickup, remindPickupOwner, saveAdminPickup, sendPickupLinksToAll } from "@/lib/api/shipping"
import { revalidatePrefix, useApi } from "@/lib/api/use-api"
import { cityPointActionFor, courierReadinessTone, PICKUP_LINK_DAYS, pickupActionFor, pickupLinkFor, pickupLinkLine, pickupSetBlock, quotesLive, readinessLabel, readinessSummary, yardRunsBrand, type CityPointAction, type PickupAction, type PickupLinkAction } from "@/lib/courier-readiness"
import { cn } from "@/lib/utils"
import { ActionErrorNote, actionError, type ActionError } from "@/components/admin/finance/reauth"
import { LoadError, TrustActionBar, useAdminSession, type TrustAction } from "./shared"

/**
 * Admin › Delivery › Courier readiness (docs/SHIPPING.md › Courier readiness): every public brand
 * and whether its shoppers get live courier prices at checkout, by the rule checkout itself uses
 * (lib/courier-readiness.ts). A founding brand nobody has claimed gets its pickup address from Yard
 * here (brands.founding), through Studio's own form and save. While a brand has no verified pickup
 * address, Yard sends it a one-time location link (Send location link: the brand sets it from its
 * phone, no sign-in) or copies one to send on WhatsApp; a brand with an owner but no shipping
 * settings gets "Remind owner" instead. Emails share one window: one a day per brand.
 *
 * A brand with no pickup address in a city where Yard has a verified pickup point can be put on it
 * ("Use Lagos pickup point", brands.founding; City pickup points below does it in bulk). It then
 * gets live courier prices and shows as "Using Lagos pickup point", apart from Ready, because the
 * brand's exact spot is still wanted.
 */

type Row = CourierReadinessRowDto
type Filter = "not_ready" | "city_default" | "all"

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
  const rows = d ? (filter === "all" ? d.brands : filter === "city_default" ? d.brands.filter((b) => b.status === "city_default") : d.brands.filter((b) => !quotesLive(b.status))) : []
  const open = (r: Row) => writeParams({ pickup: r.id })
  const actionOf = (r: Row): PickupAction => pickupActionFor(r, role)
  const linkOf = (r: Row): PickupLinkAction => pickupLinkFor(r, role)
  const cityOf = (r: Row): CityPointAction => cityPointActionFor(r, role)
  // The link an admin just copied, shown in the brand's tray until it closes (it can't be shown again).
  const [copied, setCopied] = useState<(PickupLinkSentDto & { brandId: string }) | null>(null)

  async function sendLink(r: Row) {
    if (busy) return
    setBusy(r.id)
    try {
      const res = await createPickupLink(r.id, "email")
      toast.success(`Location link sent to ${r.name}`, { description: `Emailed to ${res.emailed === 1 ? "1 person" : `${res.emailed} people`}. It works once and expires ${formatDate(res.expiresAt)}.` })
      await q.revalidate()
    } catch (e) {
      toast.error(errorMessage(e, "Couldn't send the location link."))
      if (isApiError(e, "rate_limited")) void q.revalidate()
    } finally {
      setBusy(null)
    }
  }

  /** A new link to send another way. Any earlier link stops working (the tray asks first when one is live). */
  async function copyLink(r: Row): Promise<string | null> {
    if (busy) return null
    setBusy(r.id)
    try {
      const res = await createPickupLink(r.id, "copy")
      setCopied({ ...res, brandId: r.id })
      let onClipboard = false
      try {
        await navigator.clipboard.writeText(res.url ?? "")
        onClipboard = true
      } catch {
        /* no clipboard (an insecure origin, or the browser refused): the tray shows the link to copy by hand */
      }
      if (onClipboard) toast.success(`Link for ${r.name} copied`, { description: `Paste it into WhatsApp. It works once and expires ${formatDate(res.expiresAt)}.` })
      if (openId !== r.id) open(r)
      void q.revalidate()
      return null
    } catch (e) {
      const m = errorMessage(e, "Couldn't make a link.")
      toast.error(m)
      return m
    } finally {
      setBusy(null)
    }
  }

  /** "Use Lagos pickup point": the brand ships from Yard's city point now, and its owners are emailed a link to share their exact spot. */
  async function putOnCityPoint(r: Row) {
    if (busy) return
    setBusy(r.id)
    try {
      const res = await applyCityPointToBrand(r.id)
      toast.success(`${r.name} ships from the ${res.city} pickup point`, { description: res.emailed ? `Live courier prices are on. ${res.emailed === 1 ? "1 person" : `${res.emailed} people`} emailed a link to share their exact spot.` : "Live courier prices are on. Nobody to email: copy a location link to send another way." })
      await q.revalidate()
      revalidatePrefix(ADMIN_CITY_POINTS_KEY)
    } catch (e) {
      toast.error(errorMessage(e, "Couldn't use the city pickup point."))
      void q.revalidate()
    } finally {
      setBusy(null)
    }
  }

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
            <StatusBadge tone={courierReadinessTone[r.status]}>{readinessLabel(r)}</StatusBadge>
          </span>
        </button>
      ),
    },
    { key: "status", header: "Status", hideBelow: "sm", sortValue: (r) => r.status, cell: (r) => <StatusBadge tone={courierReadinessTone[r.status]}>{readinessLabel(r)}</StatusBadge> },
    { key: "pickup", header: "Pickup city", hideBelowContainer: "3xl", cell: (r) => <span className={r.pickupCity ? "text-ink-2" : "text-ink-3"}>{r.pickupCity ?? "Not set"}</span> },
    { key: "verified", header: "Last verified", hideBelow: "md", sortValue: (r) => r.verifiedAt ?? "", cell: (r) => <span className={r.verifiedAt ? "whitespace-nowrap text-ink-2" : "text-ink-3"}>{r.verifiedAt ? formatDate(r.verifiedAt) : "Never"}</span> },
    {
      key: "reminded",
      header: "Emailed",
      hideBelowContainer: "4xl",
      cell: (r) => <span className={r.remindedAt ? "whitespace-nowrap text-ink-2" : "text-ink-3"}>{r.remindedAt ? formatDate(r.remindedAt) : yardRunsBrand(r) ? "Yard sets it" : "—"}</span>,
    },
  ]
  const rowActions: RowAction<Row>[] = [
    { label: "Open", icon: EyeIcon, onSelect: open },
    {
      label: "Use city pickup point",
      icon: BuildingsIcon,
      separatorBefore: true,
      hidden: (r) => !cityOf(r).offered,
      disabled: (r) => !!cityBlock(cityOf(r)) || busy === r.id,
      disabledReason: (r) => cityBlock(cityOf(r)),
      onSelect: (r) => void putOnCityPoint(r),
    },
    // Any brand: Yard can set (or correct) the pickup address itself; an owner is told in Studio.
    { label: "Set pickup address", icon: MapPinIcon, separatorBefore: true, hidden: (r) => r.status === "couriers_off" || r.status === "outside_area", disabled: (r) => !!pickupSetBlock(r, role), disabledReason: (r) => pickupSetBlock(r, role), onSelect: open },
    { label: "Send location link", icon: PaperPlaneTiltIcon, separatorBefore: true, hidden: (r) => !linkOf(r).offered, disabled: (r) => !!sendBlock(linkOf(r)) || busy === r.id, disabledReason: (r) => sendBlock(linkOf(r)), onSelect: (r) => void sendLink(r) },
    { label: "Copy link", icon: LinkSimpleIcon, hidden: (r) => !linkOf(r).offered, disabled: (r) => !!copyBlock(linkOf(r)) || busy === r.id, disabledReason: (r) => copyBlock(linkOf(r)), onSelect: (r) => (r.link?.state === "active" ? open(r) : void copyLink(r)) },
    // A brand with an owner but no shipping settings: the link can't fix that, the reminder points to Studio › Shipping.
    { label: "Remind owner", icon: BellRingingIcon, separatorBefore: true, hidden: (r) => actionOf(r).kind !== "remind" || linkOf(r).offered, disabled: (r) => !!actionOf(r).disabledReason || busy === r.id, disabledReason: (r) => actionOf(r).disabledReason, onSelect: (r) => void remind(r) },
  ]
  const shown = d?.brands.find((b) => b.id === openId)

  return (
    <Panel
      id="courier-readiness"
      title="Courier readiness"
      description={
        d?.provider
          ? `Brands whose pickup address ${d.provider.label} has verified get live courier prices from it at checkout. Nigerian brands without one still get courier prices, from Yard's verified point in their state or Yard's own courier price; brands shipping from outside the area charge their own Standard and Express prices.`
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
              { value: "city_default", label: "City point", count: summary?.cityDefault, countTone: "neutral" },
              { value: "all", label: "All", count: summary?.total, countTone: "neutral" },
            ]}
          />
        </div>
        {d ? <BulkLinks rows={d.brands} linkOf={linkOf} onSent={() => void q.revalidate()} /> : null}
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
            empty={
              filter === "not_ready"
                ? { title: "Every brand is ready", body: "All public brands have a pickup address the courier service verified, or ship from a city pickup point." }
                : filter === "city_default"
                  ? { title: "No brand on a city pickup point", body: "Brands with no pickup address show here once they ship from Yard's point for their city." }
                  : { title: "No public brands yet", body: "Brands show here once they're listed on Yard." }
            }
            initialPageSize={10}
            minWidth={300}
          />
        )}
      </div>
      <ReadinessSheet
        row={shown}
        provider={d?.provider?.label ?? null}
        action={shown ? actionOf(shown) : { kind: "none" }}
        setBlock={shown ? pickupSetBlock(shown, role) : undefined}
        link={shown ? linkOf(shown) : { offered: false }}
        city={shown ? cityOf(shown) : { offered: false }}
        onUseCity={putOnCityPoint}
        copied={shown && copied?.brandId === shown.id ? copied : null}
        busy={!!shown && busy === shown.id}
        onRemind={remind}
        onSendLink={sendLink}
        onCopyLink={copyLink}
        onSaved={() => void q.revalidate()}
        onOpenChange={(o) => {
          if (o) return
          writeParams({ pickup: null })
          setCopied(null)
        }}
      />
    </Panel>
  )
}

const sendBlock = (l: PickupLinkAction) => (l.offered ? l.send.disabledReason : undefined)
const cityBlock = (c: CityPointAction) => (c.offered ? c.disabledReason : undefined)
const copyBlock = (l: PickupLinkAction) => (l.offered ? l.copy.disabledReason : undefined)

function ReadinessSheet({
  row,
  provider,
  action,
  setBlock,
  link,
  city,
  onUseCity,
  copied,
  busy,
  onRemind,
  onSendLink,
  onCopyLink,
  onSaved,
  onOpenChange,
}: {
  row?: Row
  provider: string | null
  action: PickupAction
  setBlock: string | undefined
  link: PickupLinkAction
  city: CityPointAction
  onUseCity: (r: Row) => void
  copied: PickupLinkSentDto | null
  busy: boolean
  onRemind: (r: Row) => void
  onSendLink: (r: Row) => void
  onCopyLink: (r: Row) => Promise<string | null>
  onSaved: () => void
  onOpenChange: (o: boolean) => void
}) {
  const last = useLast(row)
  const r = row ?? last
  if (!r) return null
  const actions: TrustAction[] = link.offered
    ? [{ key: "send-link", label: busy ? "Sending…" : "Send location link", icon: PaperPlaneTiltIcon, variant: "primary", onSelect: () => onSendLink(r), disabledReason: link.send.disabledReason ?? (busy ? "Sending the link." : undefined) }]
    : action.kind === "remind"
      ? [{ key: "remind", label: busy ? "Sending…" : "Remind owner", icon: BellRingingIcon, variant: "primary", onSelect: () => onRemind(r), disabledReason: action.disabledReason ?? (busy ? "Sending the reminder." : undefined) }]
      : []
  // A brand with no address at all in a city with Yard's verified point: live courier prices now, from that point.
  if (city.offered) actions.push({ key: "city-point", label: `Use ${city.city} pickup point`, icon: BuildingsIcon, variant: "secondary", onSelect: () => onUseCity(r), disabledReason: city.disabledReason ?? (busy ? "Working on it." : undefined) })
  const note = [
    link.offered
      ? `Emails ${yardRunsBrand(r) ? "the address on its claim link" : "the brand's owners and admins"} a link that sets the pickup address from a phone, no sign-in. It works once for ${PICKUP_LINK_DAYS} days; a new link replaces the old one. One email a day per brand.`
      : action.kind === "remind"
        ? "Sends a notification in Studio and an email to the brand's owners and admins. One reminder a day per brand."
        : null,
    city.offered ? `Use ${city.city} pickup point: shoppers get live courier prices now, from Yard's ${city.city} point, and the brand is emailed a link to share its exact spot.` : null,
  ]
    .filter(Boolean)
    .join(" ")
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
      badges={<StatusBadge tone={courierReadinessTone[r.status]}>{readinessLabel(r)}</StatusBadge>}
      actions={actions.length ? <TrustActionBar note={note} actions={actions} /> : undefined}
    >
      <Facts
        items={[
          { label: "Status", value: readinessLabel(r) },
          { label: "Pickup city", value: r.pickupCity ?? "Not set" },
          { label: "Last verified", value: r.verifiedAt ? formatDate(r.verifiedAt) : "Never" },
          { label: "Last emailed", value: r.remindedAt ? formatDate(r.remindedAt) : "Not in 30 days" },
        ]}
      />
      {link.offered || r.link ? <LinkSection r={r} link={link} copied={copied} busy={busy} onCopy={() => onCopyLink(r)} /> : null}
      <DetailSection title="Pickup address">
        <PickupBody r={r} provider={provider} setBlock={setBlock} onSaved={onSaved} />
      </DetailSection>
    </DetailSheet>
  )
}

/**
 * The brand's location link: what was sent and when it expires, and "Copy link" for sending it
 * another way. Yard keeps only the link's hash, so copying always makes a new one; while a link is
 * live that would cut it off, so the tray asks first (inline, never a dialog).
 */
function LinkSection({ r, link, copied, busy, onCopy }: { r: Row; link: PickupLinkAction; copied: PickupLinkSentDto | null; busy: boolean; onCopy: () => Promise<string | null> }) {
  const id = useId()
  const [confirming, setConfirming] = useState(false)
  const [failure, setFailure] = useState<ActionError | null>(null)
  useEffect(() => {
    if (confirming) document.getElementById(`${id}-confirm`)?.focus()
  }, [confirming, id])
  const blocked = copyBlock(link)
  const live = r.link?.state === "active"
  async function copy() {
    setFailure(null)
    const err = await onCopy()
    if (err) setFailure(actionError(new Error(err), err))
    else setConfirming(false)
  }
  return (
    <DetailSection title="Location link" aside={<span className="text-[11px] text-ink-3">Single use, {PICKUP_LINK_DAYS} days</span>}>
      {r.link ? (
        <p className={cn("flex min-w-0 items-start gap-2 px-3 py-2.5 text-[12.5px] text-ink-2", insetClass)}>
          <LinkSimpleIcon className="mt-0.5 size-3.5 shrink-0 text-ink-3" aria-hidden />
          <span className="min-w-0">{pickupLinkLine(r.link, formatDateTime, formatDate)}</span>
        </p>
      ) : (
        <EmptyLine icon={LinkSimpleIcon}>No link out. Send one, or copy one to share on WhatsApp.</EmptyLine>
      )}
      {copied?.url ? (
        <div className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 px-3 py-2.5", insetClass)} role="status">
          <p className="text-[12px] text-ink-2">New link, expires {formatDate(copied.expiresAt)}. This is the only time Yard shows it.</p>
          <CopyValue value={copied.url} display={<span className="text-[12px]">{copied.url}</span>} label="Copy location link" className="w-full max-w-full min-w-0 text-ink-2" />
        </div>
      ) : null}
      {link.offered ? (
        confirming ? (
          <div className={cn("grid gap-3 px-3 py-3", insetClass)} role="group" aria-labelledby={`${id}-title`}>
            <p id={`${id}-title`} className="text-[13px] text-ink">
              Make a new link for {r.name}?
            </p>
            <p className="text-[11.5px] text-ink-3">The link {r.link?.via === "email" ? "emailed" : "copied"} {r.link ? formatDate(r.link.at) : ""} stops working. Send the new one to the brand yourself.</p>
            <ActionErrorNote error={failure} onReload={() => window.location.reload()} />
            <div className="flex flex-wrap items-center justify-end gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
              <Button type="button" size="sm" variant="secondary" className="h-10 sm:h-8" disabled={busy} onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button id={`${id}-confirm`} type="button" size="sm" variant="primary" className="h-10 sm:h-8" loading={busy} disabled={busy} onClick={() => void copy()}>
                Make and copy new link
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid gap-1.5">
            <Button type="button" size="sm" variant="secondary" className="h-10 w-full sm:h-9 sm:w-fit" disabled={!!blocked || busy} aria-describedby={blocked ? `${id}-blocked` : undefined} onClick={() => (live ? setConfirming(true) : void copy())}>
              <LinkSimpleIcon /> Copy link
            </Button>
            {blocked ? (
              <p id={`${id}-blocked`} className="text-[11.5px] text-ink-3">
                {blocked}
              </p>
            ) : (
              <p className="text-[11.5px] text-ink-3">For WhatsApp or a text: a new link, shown once.</p>
            )}
            <ActionErrorNote error={confirming ? null : failure} onReload={() => window.location.reload()} />
          </div>
        )
      ) : null}
    </DetailSection>
  )
}

/**
 * "Send to all not-ready brands with an email": one location link email per brand that needs one,
 * after an inline confirm that says how many go out and which are left out (emailed in the last 24
 * hours, no email on file, or a founding brand this role can't send to).
 */
function BulkLinks({ rows, linkOf, onSent }: { rows: Row[]; linkOf: (r: Row) => PickupLinkAction; onSent: () => void }) {
  const id = useId()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ActionError | null>(null)
  useEffect(() => {
    if (confirming) document.getElementById(`${id}-confirm`)?.focus()
  }, [confirming, id])
  const offered = rows.map((r) => ({ r, l: linkOf(r) })).filter((x): x is { r: Row; l: Extract<PickupLinkAction, { offered: true }> } => x.l.offered)
  if (!offered.length) return null
  const allowed = offered.filter((x) => !x.l.copy.disabledReason)
  if (!allowed.length) return null
  const ready = allowed.filter((x) => !x.l.send.disabledReason)
  const cooling = allowed.filter((x) => x.l.send.nextAt).length
  const noEmail = allowed.filter((x) => x.r.contacts < 1).length
  const notAllowed = offered.length - allowed.length
  const people = ready.reduce((n, x) => n + x.r.contacts, 0)
  const brandsWord = (n: number) => (n === 1 ? "1 brand" : `${n} brands`)
  const skipped = [cooling ? `${brandsWord(cooling)} emailed in the last 24 hours` : null, noEmail ? `${brandsWord(noEmail)} with no email on file (copy their link instead)` : null, notAllowed ? `${brandsWord(notAllowed)} only an Owner can send to` : null].filter(Boolean)

  async function send() {
    setBusy(true)
    setFailure(null)
    try {
      const res = await sendPickupLinksToAll()
      const left = res.skipped.cooldown + res.skipped.noEmail + res.skipped.notAllowed + res.skipped.failed
      if (res.sent) toast.success(`Location links sent to ${brandsWord(res.sent)}`, { description: `${res.emailed === 1 ? "1 person" : `${res.emailed} people`} emailed.${left ? ` ${brandsWord(left)} left out.` : ""}` })
      else toast.info("No links sent", { description: "Every brand that needs one was emailed in the last 24 hours or has no email on file." })
      setConfirming(false)
      onSent()
    } catch (e) {
      setFailure(actionError(e, "The links couldn't be sent. Try again."))
    } finally {
      setBusy(false)
    }
  }

  if (!confirming) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12px] text-ink-3">{ready.length ? `${brandsWord(ready.length)} can be sent a location link now.` : "No brand can be emailed a link right now."}</p>
        <Button type="button" size="sm" variant="secondary" className="h-10 w-full sm:h-8 sm:w-fit" disabled={!ready.length} onClick={() => setConfirming(true)}>
          <PaperPlaneTiltIcon /> Send to all not-ready brands with an email
        </Button>
      </div>
    )
  }
  return (
    <div className={cn("grid gap-3 px-3 py-3", insetClass)} role="group" aria-labelledby={`${id}-title`}>
      <p id={`${id}-title`} className="text-[13px] text-ink">
        Email a location link to {brandsWord(ready.length)} ({people === 1 ? "1 person" : `${people} people`})?
      </p>
      <p className="text-[11.5px] text-ink-3">
        Each brand&apos;s earlier link stops working. {skipped.length ? `Left out: ${skipped.join("; ")}.` : "No brand is left out."}
      </p>
      <ActionErrorNote error={failure} onReload={() => window.location.reload()} />
      <div className="flex flex-wrap items-center justify-end gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
        <Button type="button" size="sm" variant="secondary" className="h-10 sm:h-8" disabled={busy} onClick={() => setConfirming(false)}>
          Cancel
        </Button>
        <Button id={`${id}-confirm`} type="button" size="sm" variant="primary" className="h-10 sm:h-8" loading={busy} disabled={busy} onClick={() => void send()}>
          Send {ready.length === 1 ? "1 link" : `${ready.length} links`}
        </Button>
      </div>
    </div>
  )
}

function PickupBody({ r, provider, setBlock, onSaved }: { r: Row; provider: string | null; setBlock: string | undefined; onSaved: () => void }) {
  if (r.status === "couriers_off") return <EmptyLine>No courier service is connected on Yard, so there&apos;s nothing to set up yet.</EmptyLine>
  if (r.status === "outside_area") return <EmptyLine>{r.name} ships from outside the area {provider ?? "the courier service"} collects in. A pickup address can&apos;t change that; shoppers see the brand&apos;s own prices.</EmptyLine>
  const onPoint =
    r.status === "city_default" && r.cityPoint ? (
      <p className={cn("flex min-w-0 items-start gap-2 px-3 py-2.5 text-[12.5px] text-ink-2", insetClass)}>
        <BuildingsIcon className="mt-0.5 size-3.5 shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0">
          Ships from Yard&apos;s {r.cityPoint.city} pickup point ({r.cityPoint.address}): shoppers get live courier prices, and riders collect there. Set the brand&apos;s exact spot below to replace it.
        </span>
      </p>
    ) : null
  if (setBlock) return onPoint ?? <EmptyLine icon={MapPinIcon}>{`${r.status === "ready" ? `Verified with ${provider ?? "the courier service"}. ` : ""}${setBlock}`}</EmptyLine>
  const notes = [
    r.status === "no_profile" ? "This brand has no shipping settings yet. Saving creates its starter setup from this address, so checkout can price couriers." : null,
    yardRunsBrand(r) ? null : "The brand gets a Studio notification that Yard set it, and can change it in Studio › Shipping.",
  ].filter(Boolean)
  return (
    <div className="grid gap-3">
      {onPoint}
      {notes.length ? <p className="text-[12px] text-ink-3">{notes.join(" ")}</p> : null}
      <AdminPickupForm brandId={r.id} onSaved={onSaved} />
    </div>
  )
}

/** Studio's pickup form, loaded and saved through the admin routes (brands.founding), for any brand. */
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
