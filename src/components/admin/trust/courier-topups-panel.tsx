"use client"

import { BankLogo } from "@/components/media/bank-logo"
import { useState } from "react"
import { toast } from "sonner"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { Bone } from "@/components/feedback/skeletons"
import { Panel } from "@/components/admin/ui/panel"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { CurrencyCode } from "@/config/markets"
import type { AdminCourierTopupsDto, CourierTopupDestinationDto } from "@/lib/api/contracts/shipping"
import { errorMessage, fieldErrors } from "@/lib/api/errors"
import { ADMIN_COURIER_TOPUPS_KEY, checkCourierTopupDestination, getAdminCourierTopups, getCourierTopupBanks, saveCourierTopupSettings } from "@/lib/api/shipping"
import { useApi } from "@/lib/api/use-api"
import { formatMoney } from "@/lib/money"
import { formatDate } from "@/components/admin/marketplace/format"
import { actionError, ActionErrorNote, ReauthCodeField, useReauth, type ActionError } from "../finance/reauth"

/**
 * Admin › Delivery › Courier wallet top-ups (docs/SHIPPING.md), Owner and Finance roles only. When
 * a brand books a pickup the courier wallet can't cover, Yard sends exactly that order's courier
 * money from its Bachs balance to the wallet's funding account, then books the pickup by itself.
 * Here: the on/off switch (off by default), the funding account (checked with Bachs, the resolved
 * account name confirmed before it's saved), today's use against the daily cap and recent top-ups.
 * Inline only, like the finance controls: saving and switching ask for the authenticator code.
 */

const money = (minor: number, currency: string) => {
  try {
    return formatMoney(minor, currency as CurrencyCode)
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`
  }
}

const statusMeta: Record<string, { label: string; tone: "success" | "info" | "attention" | "danger" | "muted" }> = {
  creating: { label: "Sending", tone: "info" },
  unknown: { label: "Checking with Bachs", tone: "attention" },
  pending: { label: "Pending", tone: "info" },
  processing: { label: "Processing", tone: "info" },
  completed: { label: "Paid out", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  needs_review: { label: "Check in Bachs", tone: "danger" },
}

const pickupWords: Record<string, string> = {
  funding: "waiting for the wallet",
  booking: "booking",
  booked: "booked",
  in_transit: "with the courier",
  delivered: "delivered",
  failed: "back to the brand",
  needs_review: "being checked",
  cancelled: "cancelled",
}

export function CourierTopupsPanel() {
  const q = useApi<AdminCourierTopupsDto>(ADMIN_COURIER_TOPUPS_KEY, () => getAdminCourierTopups(), { refreshInterval: 60_000 })
  const d = q.data
  const reauth = useReauth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ActionError | null>(null)
  const [editing, setEditing] = useState(false)
  const [banks, setBanks] = useState<{ name: string; code: string }[] | null>(null)
  const [bankCode, setBankCode] = useState("")
  const [accountNumber, setAccountNumber] = useState("")
  const [fields, setFields] = useState<Record<string, string>>({})
  const [checked, setChecked] = useState<CourierTopupDestinationDto | null>(null)

  if (!d) {
    return (
      <Panel id="courier-topups" title="Courier wallet top-ups" description="Yard funds the courier wallet per order from its Bachs balance.">
        <div>{q.error ? <p className="text-sm text-ink-2">{errorMessage(q.error, "Couldn't load courier wallet top-ups.")}</p> : <Bone className="h-16 w-full" />}</div>
      </Panel>
    )
  }

  async function startEditing() {
    setEditing(true); setChecked(null); setError(null); setFields({}); reauth.reset()
    if (banks) return
    try {
      setBanks((await getCourierTopupBanks()).banks)
    } catch (cause) {
      setError(actionError(cause, "Bachs didn't return its list of banks."))
    }
  }
  function stopEditing() {
    setEditing(false); setChecked(null); setAccountNumber(""); setBankCode(""); setFields({}); setError(null); reauth.reset()
  }

  /** Runs a sensitive action: asks for the authenticator code when the server wants it. */
  async function guarded(run: () => Promise<void>, fallback: string) {
    if (busy) return
    setBusy(true); setError(null); setFields({})
    try {
      if (!(await reauth.verify())) return
      await run()
    } catch (cause) {
      if (reauth.catches(cause)) return
      const f = fieldErrors(cause)
      if (Object.keys(f).length) setFields(f)
      else setError(actionError(cause, fallback))
    } finally {
      setBusy(false)
    }
  }

  const check = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const number = accountNumber.replace(/\s+/g, "")
    if (!bankCode) return setFields({ bankCode: "Choose the bank." })
    if (!/^\d{10}$/.test(number)) return setFields({ accountNumber: "Enter the 10-digit account number." })
    void guarded(async () => {
      setChecked(await checkCourierTopupDestination({ bankCode, accountNumber: number }))
    }, "Bachs couldn't check this account.")
  }
  const saveAccount = () =>
    void guarded(async () => {
      if (!checked) return
      q.mutate(await saveCourierTopupSettings({ destinationId: checked.destinationId }))
      toast.success("Funding account saved", { description: `${checked.accountName ?? "The account"} · ${checked.bankName ?? "bank"} •••• ${checked.accountLast4 ?? ""}` })
      stopEditing()
    }, "The funding account couldn't be saved.")
  const toggle = () =>
    void guarded(async () => {
      const next = !d.enabled
      q.mutate(await saveCourierTopupSettings({ enabled: next }))
      toast.success(next ? "Courier wallet top-ups are on" : "Courier wallet top-ups are off", { description: next ? "Pickups the wallet can't cover are funded from Yard's Bachs balance, one order at a time." : "Pickups book from the wallet as it is; top it up by hand." })
    }, "The setting couldn't be saved.")

  const attention = d.topups.some((t) => t.status === "failed" || t.status === "needs_review" || t.status === "unknown")
  const dest = d.destination
  const left = Math.max(0, d.dailyMaxMinor - d.todayUsedMinor)

  return (
    <Panel
      id="courier-topups"
      title="Courier wallet top-ups"
      description={`When a brand books a pickup the courier wallet can't cover, Yard sends exactly that order's courier money from its Bachs balance to the wallet, then books the pickup by itself. Bachs charges ${money(d.feeMinor, d.currency)} a transfer, paid by the ${money(d.handlingMinor, d.currency)} handling charge shoppers pay on courier delivery.`}
      action={<StatusBadge tone={d.enabled ? "success" : "muted"} className="shrink-0">{d.enabled ? "On" : "Off"}</StatusBadge>}
      attention={attention}
    >
      <div className="grid gap-4">
        {!d.available ? <p className="text-sm text-ink-2" role="status">{d.unavailableReason}</p> : null}

        <dl className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-1 rounded-md border border-line-soft p-3">
            <dt className="text-[11px] text-ink-3">Funding account</dt>
            <dd className="flex min-w-0 items-center gap-2 text-sm text-ink">
              {dest ? <BankLogo name={dest.bankName} size="sm" decorative /> : null}
              <span className="min-w-0">{dest ? `${dest.accountName ?? "Account"} · ${dest.bankName ?? "Bank"} •••• ${dest.accountLast4 ?? "—"}` : "Not set"}</span>
            </dd>
            <span className="text-[11px] text-ink-3">The Shipbubble wallet&apos;s bank account for funding by transfer.</span>
          </div>
          <div className="grid gap-1 rounded-md border border-line-soft p-3">
            <dt className="text-[11px] text-ink-3">Sent today (Lagos)</dt>
            <dd className="text-sm text-ink tabular">
              {money(d.todayUsedMinor, d.currency)} <span className="text-ink-3">of</span> {money(d.dailyMaxMinor, d.currency)}
            </dd>
            <span className="text-[11px] text-ink-3">{money(left, d.currency)} left · never more than an order&apos;s courier money per order</span>
          </div>
          <div className="grid gap-1 rounded-md border border-line-soft p-3">
            <dt className="text-[11px] text-ink-3">Booked straight away when</dt>
            <dd className="text-sm text-ink">The wallet covers the courier price{d.absorbCapMinor ? ` + ${money(d.absorbCapMinor, d.currency)}` : ""}</dd>
            <span className="text-[11px] text-ink-3">Otherwise one top-up, then the pickup books itself (Shipbubble can take a while to credit).</span>
          </div>
        </dl>

        {d.available ? (
          editing ? (
            <form className="grid gap-3 rounded-md border border-line-soft p-3 sm:grid-cols-2" onSubmit={check}>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="topup-bank">Bank</Label>
                <div className="flex min-w-0 items-center gap-2">
                <BankLogo code={bankCode || null} name={banks?.find((b) => b.code === bankCode)?.name} size="md" decorative />
                <select id="topup-bank" className="h-10 min-w-0 flex-1 rounded-md border border-white/10 bg-obsidian px-3 text-sm text-ink" value={bankCode} onChange={(e) => { setBankCode(e.target.value); setChecked(null) }} disabled={!banks || busy} aria-invalid={!!fields.bankCode}>
                  <option value="">{banks ? "Choose the bank" : "Loading banks…"}</option>
                  {(banks ?? []).map((b) => (
                    <option key={b.code} value={b.code}>
                      {b.name}
                    </option>
                  ))}
                </select>
                </div>
                {fields.bankCode ? <p role="alert" className="text-xs text-danger">{fields.bankCode}</p> : null}
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="topup-account">Account number</Label>
                <Input id="topup-account" inputMode="numeric" autoComplete="off" maxLength={14} value={accountNumber} onChange={(e) => { setAccountNumber(e.target.value); setChecked(null) }} aria-invalid={!!fields.accountNumber} disabled={busy} />
                {fields.accountNumber ? <p role="alert" className="text-xs text-danger">{fields.accountNumber}</p> : <p className="text-xs text-ink-3">Bachs checks it and shows the account name before anything is saved.</p>}
              </div>
              {checked ? (
                <div role="status" className="grid gap-2 rounded-md border border-line bg-surface p-3 text-sm sm:col-span-2">
                  <p className="flex items-center gap-2 text-ink">
                    <BankLogo code={bankCode || null} name={checked.bankName} size="xs" decorative />
                    <span className="min-w-0">Bachs found <span className="font-medium">{checked.accountName ?? "an account with no name"}</span> · {checked.bankName ?? "bank"} •••• {checked.accountLast4 ?? "—"}</span>
                  </p>
                  {checked.usable ? <p className="text-xs text-ink-3">Save it only if this is the Shipbubble wallet&apos;s funding account. Only Bachs&apos; reference for it, the bank and the last 4 digits are kept.</p> : <p className="text-xs text-danger">Bachs says this account can&apos;t receive payouts yet.</p>}
                  {fields.destinationId ? <p role="alert" className="text-xs text-danger">{fields.destinationId}</p> : null}
                </div>
              ) : null}
              <ReauthCodeField reauth={reauth} id="topup-auth-code" className="sm:col-span-2 sm:max-w-xs" />
              <ActionErrorNote error={error} onReload={() => void q.revalidate()} className="sm:col-span-2" />
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                {checked ? (
                  <Button type="button" loading={busy} disabled={busy || reauth.waiting || !checked.usable} onClick={saveAccount}>
                    {reauth.required ? "Verify and save" : "Save this account"}
                  </Button>
                ) : (
                  <Button type="submit" loading={busy} disabled={busy || reauth.waiting}>
                    {reauth.required ? "Verify and check" : "Check account"}
                  </Button>
                )}
                <Button type="button" variant="secondary" onClick={stopEditing} disabled={busy}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant={d.enabled ? "secondary" : "primary"} loading={busy} disabled={busy || reauth.waiting || (!d.enabled && !dest)} onClick={toggle}>
                  {reauth.required ? "Verify and save" : d.enabled ? "Turn off top-ups" : "Turn on top-ups"}
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={() => void startEditing()} disabled={busy}>
                  {dest ? "Change funding account" : "Add funding account"}
                </Button>
                {!d.enabled && !dest ? <span className="text-xs text-ink-3">Add the funding account before turning top-ups on.</span> : null}
              </div>
              <ReauthCodeField reauth={reauth} id="topup-toggle-code" className="sm:max-w-xs" />
              <ActionErrorNote error={error} onReload={() => void q.revalidate()} />
              {fields.enabled ? <p role="alert" className="text-xs text-danger">{fields.enabled}</p> : null}
            </div>
          )
        ) : null}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-[12px]">
            <caption className="sr-only">Recent courier wallet top-ups, newest first</caption>
            <thead className="text-ink-3">
              <tr className="border-b border-line-soft">
                <th className="py-2 pr-3 font-normal">Order</th>
                <th className="py-2 pr-3 font-normal">Brand</th>
                <th className="py-2 pr-3 text-right font-normal">Amount</th>
                <th className="py-2 pr-3 text-right font-normal">Fee</th>
                <th className="py-2 pr-3 font-normal">Status</th>
                <th className="py-2 pr-3 font-normal">Pickup</th>
                <th className="py-2 font-normal">Sent</th>
              </tr>
            </thead>
            <tbody>
              {d.topups.length ? (
                d.topups.map((t) => {
                  const m = statusMeta[t.status] ?? { label: t.status, tone: "muted" as const }
                  return (
                    <tr key={t.id} className="border-b border-line-soft align-top">
                      <td className="py-2 pr-3 text-ink tabular">
                        {t.orderReference}
                        <span className="block text-ink-3">{t.reference}</span>
                      </td>
                      <td className="py-2 pr-3 text-ink-2">{t.brand}</td>
                      <td className="py-2 pr-3 text-right tabular text-ink">{money(t.amountMinor, t.currency)}</td>
                      <td className="py-2 pr-3 text-right tabular text-ink-2">{money(t.feeMinor, t.currency)}</td>
                      <td className="py-2 pr-3">
                        <StatusBadge tone={m.tone}>{m.label}</StatusBadge>
                        {t.failureReason && (t.status === "failed" || t.status === "needs_review" || t.status === "unknown") ? <span className="mt-1 block break-words text-ink-3">{t.failureReason}</span> : null}
                      </td>
                      <td className="py-2 pr-3 text-ink-2">{pickupWords[t.shipmentStatus] ?? t.shipmentStatus}</td>
                      <td className="py-2 text-ink-2">{formatDate(t.createdAt)}</td>
                    </tr>
                  )
                })
              ) : (
                <tr>
                  <td colSpan={7} className="py-4 text-center text-ink-3">
                    No top-ups yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </Panel>
  )
}
