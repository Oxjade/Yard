"use client"

import { useEffect, useId, useRef } from "react"
import { XIcon } from "@phosphor-icons/react"
import { Bone } from "@/components/feedback/skeletons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { CurrencyCode } from "@/config/markets"
import { formatMoney } from "@/lib/money"
import { MAX_PROMO_CODES } from "@/lib/promos"
import { cn } from "@/lib/utils"
import { describedBy, Field, inputClass } from "./fields"
import { promosByCode } from "./promo-state"
import type { PromoCodes } from "./use-promo-codes"

/**
 * The promo code line of the order summary: a text button, the field, or the code in use with what
 * it saves and a way to take it off. One code per shop, so another can be added while the bag has
 * more shops than codes. It sits in the phone's summary card and in the desktop panel at once
 * (one of them hidden), both on the same state.
 */
export function PromoLine({ promo, currency, shops, className }: { promo: PromoCodes; currency: CurrencyCode; /** Shops whose pieces are in the bag. */ shops: number; className?: string }) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const rows = promosByCode(promo.applied)
  // Keyboard and screen reader: focus follows what the person just did in this copy of the line,
  // never a re-check that opened the field by itself.
  const follow = useRef(false)
  const part = promo.open ? "field" : `rows:${promo.codes.join()}`
  useEffect(() => {
    if (!follow.current || promo.applying) return
    follow.current = false
    const at = (name: string) => root.current?.querySelector<HTMLElement>(`[data-promo="${name}"]`)
    ;(at("field") ?? at("add") ?? at("remove"))?.focus()
  }, [part, promo.applying])

  const more = rows.length ? rows.length < Math.min(shops, MAX_PROMO_CODES) : true
  const saves = (r: (typeof rows)[number]) => `You save ${formatMoney(r.discountMinor, currency)}${shops > 1 ? ` at ${r.shops.length === 1 ? r.shops[0] : `${r.shops.length} shops`}` : ""}`

  return (
    <div ref={root} className={className}>
      {rows.length ? (
        <ul aria-label="Promo codes" className="grid gap-1">
          {rows.map((r) => (
            <li key={r.code} className="flex min-h-10 min-w-0 items-center gap-2.5">
              <span className="shrink-0 rounded-[5px] border border-line bg-surface px-1.5 text-[13px] font-medium tracking-wider text-ink">{r.code}</span>
              {promo.pending ? <Bone className="h-3.5 w-24" /> : <span className="min-w-0 truncate text-xs text-ink-2 tabular">{saves(r)}</span>}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-promo="remove"
                aria-label={`Remove promo code ${r.code}`}
                className="-mr-2 ml-auto shrink-0 after:absolute after:-inset-1.5"
                onClick={() => {
                  follow.current = true
                  promo.remove(r.code)
                }}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {promo.pending && promo.failure ? (
        <p role="alert" className="mt-1 text-xs text-danger">
          {promo.failure}{" "}
          <button type="button" onClick={promo.recheck} className="rounded-sm text-violet underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-violet">
            Try again
          </button>
        </p>
      ) : null}
      {promo.open ? (
        <form
          noValidate
          className={cn("max-lg:py-2 lg:pb-2", rows.length && "lg:mt-2")}
          onSubmit={(e) => {
            e.preventDefault()
            follow.current = true
            promo.apply()
          }}
        >
          <Field id={id} label="Promo code">
            <div className="flex gap-2">
              <Input
                {...describedBy(id, promo.error ?? undefined)}
                data-promo="field"
                value={promo.text}
                onChange={(e) => promo.type(e.target.value)}
                readOnly={promo.applying}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                enterKeyHint="done"
                maxLength={40}
                className={cn(inputClass, "uppercase")}
              />
              <Button type="submit" variant="secondary" size="lg" className="h-11 shrink-0" loading={promo.applying}>
                Apply
              </Button>
            </div>
            {promo.error ? (
              <p id={`${id}-error`} role="alert" className="text-xs text-danger">
                {promo.error}
              </p>
            ) : null}
          </Field>
        </form>
      ) : more ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          data-promo="add"
          className="h-10 px-0"
          onClick={() => {
            follow.current = true
            promo.show()
          }}
        >
          {rows.length ? "Add another promo code" : "Add promo code"}
        </Button>
      ) : null}
      <p role="status" className="sr-only">
        {rows.length && !promo.pending ? rows.map((r) => `Promo code ${r.code} applied. ${saves(r)}.`).join(" ") : ""}
      </p>
    </div>
  )
}
