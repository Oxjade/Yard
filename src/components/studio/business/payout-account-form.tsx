"use client"

import { useEffect, useRef, useState } from "react"
import { CaretUpDownIcon as ChevronsUpDown, CheckIcon as Check, SealCheckIcon as SealCheck, SpinnerGapIcon as Spinner } from "@phosphor-icons/react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { BankLogo } from "@/components/media/bank-logo"
import { Field, control, inputClass } from "@/components/studio/catalog/fields"
import { useAsyncAction } from "@/hooks/use-async-action"
import { api, ApiError } from "@/lib/api/client"
import type { PayoutAccountLookupDto, PayoutBanksDto } from "@/lib/api/contracts/payouts"
import { errorMessage } from "@/lib/api/errors"
import { useApi } from "@/lib/api/use-api"
import { cn } from "@/lib/utils"
import { useFocusReturn } from "./shared"

/**
 * A real brand's new payout account (Settings › Payouts, owner only), checked with the bank the way
 * Nigerian banking apps do it: choose the bank, type the 10-digit number, and the bank's name for
 * the account appears (POST /api/studio/payouts/account/lookup). Saving (PUT /api/studio/payouts/account)
 * checks it again on the server and keeps the bank's name. Where accounts can't be checked
 * (`lookup` false), the owner types the name instead.
 */

const needsReauth = (e: unknown) => e instanceof ApiError && e.status === 403 && e.fields?.reauth === "required"

/** Digits only, at most 10 (a NUBAN). */
export const nubanDigits = (v: string) => v.replace(/\D/g, "").slice(0, 10)

type Lookup =
  | { state: "idle" }
  | { state: "checking"; key: string }
  | { state: "found"; key: string; result: PayoutAccountLookupDto }
  | { state: "failed"; key: string; message: string; retry: boolean }

export function LivePayoutAccountForm({ currency, manual, onDone, onSaved }: { currency: string; manual: boolean; onDone: () => void; onSaved: () => Promise<unknown> }) {
  const banks = useApi<PayoutBanksDto>("studio.payouts.banks", () => api<PayoutBanksDto>("/api/studio/payouts/banks"), { revalidateOnFocus: false })
  const [bank, setBank] = useState<{ code: string; name: string } | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [number, setNumber] = useState("")
  const [holder, setHolder] = useState("")
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" })
  // The server can't check accounts here (no Bachs key, or it answered 409): the owner types the name.
  const [lookupOff, setLookupOff] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [reauth, setReauth] = useState(false)
  const [password, setPassword] = useState("")
  const [saveError, setSaveError] = useState<string | null>(null)
  const confirmFocus = useFocusReturn(() => document.querySelector<HTMLElement>("#payouts button"))
  const seq = useRef(0)

  const checks = banks.data ? banks.data.lookup && !lookupOff : false
  const key = bank && number.length === 10 ? `${bank.code}:${number}` : null

  // Look the account up once the bank is chosen and all 10 digits are in; never per keystroke,
  // and never twice for the same bank and number (the server allows 10 checks in 10 minutes).
  useEffect(() => {
    if (!checks || !key || !bank) return
    if (lookup.state !== "idle" && lookup.key === key) return
    const mine = ++seq.current
    const timer = window.setTimeout(() => {
      setLookup({ state: "checking", key })
      api<PayoutAccountLookupDto>("/api/studio/payouts/account/lookup", { body: { bankCode: bank.code, accountNumber: number } })
        .then((result) => {
          if (seq.current === mine) setLookup({ state: "found", key, result })
        })
        .catch((e: unknown) => {
          if (seq.current !== mine) return
          if (e instanceof ApiError && e.status === 409) {
            setLookupOff(true)
            setLookup({ state: "idle" })
            return
          }
          // A refusal about the account itself stays until the bank or number changes; anything else
          // (the bank check didn't answer, too many checks) can be tried again.
          const field = e instanceof ApiError ? e.fields?.accountNumber : undefined
          setLookup({ state: "failed", key, message: field ?? errorMessage(e, "We couldn't check this account. Try again in a moment."), retry: !field })
        })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [checks, key, bank, number, lookup])

  const current = lookup.state !== "idle" && lookup.key === key ? lookup : null
  const found = current?.state === "found" ? current.result : null

  const errors = {
    bank: bank ? undefined : "Choose your bank.",
    number: number.length === 10 ? (current?.state === "failed" ? current.message : undefined) : "Enter the 10-digit account number.",
    holder: checks || holder.trim().length >= 2 ? undefined : "Enter the name on the account, exactly as your bank has it.",
  }
  const shown: Partial<typeof errors> = submitted ? errors : { number: current?.state === "failed" ? current.message : undefined }
  const ready = !!bank && number.length === 10 && (checks ? !!found : !errors.holder)

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setSubmitted(true)
    if (!ready) {
      const first = (Object.keys(errors) as (keyof typeof errors)[]).find((k) => errors[k])
      document.getElementById(first === "bank" ? "account-bank" : first === "holder" ? "account-holder" : "account-number")?.focus()
      return
    }
    setConfirming(true)
  }

  const save = useAsyncAction(
    async () => {
      if (!bank) return
      if (reauth && !password) throw new Error("password")
      setSaveError(null)
      if (reauth) await api("/api/auth/reauth", { query: { as: "brand" }, body: { password } })
      await api("/api/studio/payouts/account", {
        method: "PUT",
        body: { country: "NG", currency, bankCode: bank.code, bankName: found?.bankName ?? bank.name, accountNumber: number, ...(checks ? {} : { accountName: holder.trim() }) },
      })
      await onSaved()
    },
    {
      errorToast: false,
      onError: (cause) => {
        if (cause instanceof Error && cause.message === "password") {
          setSaveError("Enter your Studio password to confirm.")
          document.getElementById("account-password")?.focus()
        } else if (needsReauth(cause)) {
          setReauth(true)
          setPassword("")
          setSaveError("Confirm it's you: enter your Studio password, then save again.")
          window.setTimeout(() => document.getElementById("account-password")?.focus(), 0)
        } else setSaveError(cause instanceof ApiError && cause.fields?.accountNumber ? cause.fields.accountNumber : errorMessage(cause, "The account wasn't saved. Check your connection and try again."))
      },
      onSuccess: () => {
        toast.success("Payout account saved", { description: "Payout requests pause for 24 hours after a change, which protects you if someone else made it." })
        setConfirming(false)
        onDone()
      },
    },
  )

  const shownName = found?.accountName ?? holder.trim()

  return (
    <form noValidate onSubmit={submit} className="mt-4 grid gap-4 rounded-md border border-line-soft p-4">
      <div>
        <p className="text-sm text-ink">New payout account in Nigeria</p>
        <p className="mt-0.5 text-xs text-ink-2">
          {checks ? `Paid out in ${currency} by bank transfer. Choose your bank and enter the account number: we check it with the bank and show the name on it.` : `Paid out in ${currency} by bank transfer to an account in your name or your company's.`}
        </p>
      </div>

      {banks.error && !banks.data ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger/5 px-3 py-2.5 text-sm text-danger">
          <span>{errorMessage(banks.error, "Couldn't load the list of banks.")}</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => void banks.revalidate()}>Try again</Button>
        </div>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Field id="account-bank" label="Bank" error={shown.bank}>
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                {...control("account-bank", shown.bank)}
                role="combobox"
                aria-expanded={pickerOpen}
                aria-controls="account-bank-list"
                disabled={!banks.data}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 text-left text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60 aria-invalid:border-destructive",
                  inputClass,
                )}
              >
                <span className={cn("flex min-w-0 items-center gap-2", bank ? "text-ink" : "text-ink-3")}>
                  {bank ? <BankLogo code={bank.code} name={bank.name} size="xs" decorative /> : null}
                  <span className="truncate">{bank?.name ?? (banks.data ? "Choose your bank" : "Loading banks…")}</span>
                </span>
                <ChevronsUpDown className="size-4 shrink-0 text-ink-3" aria-hidden />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[min(360px,calc(100vw-2rem))] p-0">
              <Command>
                <CommandInput placeholder="Search banks" />
                <CommandList id="account-bank-list" className="max-h-72">
                  <CommandEmpty>No bank by that name.</CommandEmpty>
                  {banks.data?.banks.map((b) => (
                    <CommandItem
                      key={b.code}
                      value={`${b.name} ${b.code}`}
                      onSelect={() => {
                        setBank(b)
                        setPickerOpen(false)
                        window.setTimeout(() => document.getElementById("account-number")?.focus(), 0)
                      }}
                    >
                      <BankLogo code={b.code} name={b.name} size="xs" decorative />
                      <span className="truncate">{b.name}</span>
                      {bank?.code === b.code ? <Check className="ml-auto size-4 text-violet" aria-hidden /> : null}
                    </CommandItem>
                  ))}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        </Field>
        <Field id="account-number" label="Account number (NUBAN)" error={shown.number} hint={number.length < 10 ? "10 digits" : undefined}>
          <Input
            {...control("account-number", shown.number, number.length < 10)}
            value={number}
            onChange={(e) => setNumber(nubanDigits(e.target.value))}
            className={cn(inputClass, "tabular tracking-wider")}
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            maxLength={10}
          />
        </Field>
      </div>

      {checks ? (
        <div aria-live="polite" className="min-h-[3.25rem]">
          {current?.state === "checking" ? (
            <p className="flex items-center gap-2 rounded-md border border-line-soft px-3 py-3 text-sm text-ink-2">
              <Spinner className="size-4 animate-spin" aria-hidden /> Checking with {bank?.name}…
            </p>
          ) : found ? (
            <div className="rise-in flex items-center gap-3 rounded-md border border-violet/40 bg-violet/[0.08] px-3 py-2.5 [--rise:3px]">
              <SealCheck weight="fill" className="size-5 shrink-0 text-violet" aria-hidden />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink">{found.accountName}</p>
                <p className="text-xs text-ink-2">
                  {found.bankName} <span className="tabular">•••• {found.accountLast4}</span> · Name from your bank
                </p>
              </div>
            </div>
          ) : current?.state === "failed" && current.retry ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => setLookup({ state: "idle" })}>Check again</Button>
          ) : (
            <p className="px-0.5 py-1 text-xs text-ink-3">The name on the account appears here once the bank confirms it.</p>
          )}
        </div>
      ) : (
        <Field id="account-holder" label="Name on the account" error={shown.holder} hint="Exactly as your bank has it. It must match your verified business or owner name.">
          <Input {...control("account-holder", shown.holder, true)} value={holder} onChange={(e) => setHolder(e.target.value)} className={inputClass} autoComplete="off" />
        </Field>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" size="sm" variant="secondary" disabled={checks && !!key && current?.state === "checking"}>Review change</Button>
      </div>

      <Dialog
        open={confirming}
        onOpenChange={(o) => {
          if (save.pending) return
          setConfirming(o)
          if (!o) setSaveError(null)
        }}
      >
        <DialogContent className="sm:max-w-[440px]" {...confirmFocus}>
          <DialogHeader>
            <DialogTitle>Save this payout account?</DialogTitle>
            <DialogDescription>
              {checks
                ? "Yard pays your payouts to this account by bank transfer. Payout requests pause for 24 hours after a change, which protects you if someone else made it."
                : manual
                  ? "Yard pays your payouts to this account by bank transfer, so check the name matches your bank's records. Payout requests pause for 24 hours after a change, which protects you if someone else made it."
                  : "The payment provider checks the account with your bank, then payouts go to it. Payout requests pause for 24 hours after a change, which protects you if someone else made it."}
            </DialogDescription>
          </DialogHeader>
          <dl className="grid gap-2 rounded-lg border border-white/10 p-3 text-sm">
            <div className="flex justify-between gap-4"><dt className="text-ink-2">Bank</dt><dd className="flex items-center justify-end gap-2 text-right text-ink"><BankLogo code={found?.bankCode ?? bank?.code} name={found?.bankName ?? bank?.name} size="xs" decorative />{found?.bankName ?? bank?.name}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-2">Account</dt><dd className="text-ink tabular">•••• {number.slice(-4)}</dd></div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-2">Name</dt>
              <dd className="flex items-center gap-1.5 text-right text-ink">
                {found ? <SealCheck weight="fill" className="size-3.5 text-violet" aria-label="Confirmed by your bank" /> : null}
                {shownName}
              </dd>
            </div>
          </dl>
          {reauth ? (
            <Field id="account-password" label="Your password">
              <Input {...control("account-password")} type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} autoComplete="current-password" />
            </Field>
          ) : null}
          {saveError ? <p role="alert" className="text-sm text-danger">{saveError}</p> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setConfirming(false)} disabled={save.pending}>Back</Button>
            <Button type="button" variant="primary" onClick={() => void save.run()} loading={save.pending}>Save account</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  )
}
