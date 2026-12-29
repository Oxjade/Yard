"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { CurrencyCode } from "@/config/markets"
import { api } from "@/lib/api/client"
import type { PromoPreviewResponse } from "@/lib/api/contracts/promotions"
import { errorMessage } from "@/lib/api/errors"
import { normalizePromoCode, PROMO_CODE_PATTERN, PROMO_UNKNOWN_MESSAGE } from "@/lib/promos"
import type { CartLine } from "@/lib/stores/cart"
import { bagKey, initialPromos, promoCodesOf, settlePromos, withoutPromo, type PromoState, type SavedPromos } from "./promo-state"

/** The bag can change a few lines at once (a whole brand's pieces removed): one question for all of them. */
const SETTLE_MS = 250

/**
 * The checkout's promo codes, priced by the server (POST /api/checkout/promo) on its copy of the
 * bag. Asked when the shopper presses Apply, when the bag or the currency changes, and when the
 * checkout asks for a re-check (the review, a refused order); never while typing. Nothing is taken
 * until the order is placed, where the server checks the codes again.
 */
export function usePromoCodes({ lines, currency, saved, onCodesChange }: { lines: CartLine[]; currency: CurrencyCode; saved?: SavedPromos | null; /** `byPerson`: applied or removed by hand, not dropped by a re-check. */ onCodesChange: (byPerson: boolean) => void }) {
  const [state, setState] = useState<PromoState>(() => initialPromos(saved))
  const [applying, setApplying] = useState(false)
  /** Why the codes in use couldn't be priced for this bag. */
  const [failure, setFailure] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const key = bagKey(lines, currency)
  const codes = promoCodesOf(state.applied)

  const latest = useRef({ state, key, currency, onCodesChange })
  useEffect(() => {
    latest.current = { state, key, currency, onCodesChange }
  })
  /** The code sent from the field, until its answer: a re-check meanwhile asks for it too. */
  const typed = useRef<string | null>(null)
  /** Only the last question's answer counts. */
  const asked = useRef(0)

  const update = useCallback((next: PromoState, byPerson = false) => {
    const changed = promoCodesOf(next.applied).join() !== promoCodesOf(latest.current.state.applied).join()
    latest.current.state = next
    setState(next)
    if (changed) latest.current.onCodesChange(byPerson)
  }, [])

  const ask = useCallback(async () => {
    const { state, key, currency } = latest.current
    const want = [...new Set([...promoCodesOf(state.applied), ...(typed.current ? [typed.current] : [])])]
    if (!want.length) return
    const mine = ++asked.current
    setFailure(null)
    try {
      const answer = await api<PromoPreviewResponse>("/api/checkout/promo", { body: { currency, codes: want } })
      if (mine !== asked.current) return
      update(settlePromos(latest.current.state, answer, key, typed.current), typed.current !== null)
    } catch (e) {
      if (mine !== asked.current) return
      const message = errorMessage(e, "Your code couldn't be checked. Check your connection and try again.")
      if (typed.current) update({ ...latest.current.state, open: true, error: message })
      else setFailure(message)
    }
    typed.current = null
    setApplying(false)
  }, [update])

  // The bag or the currency changed (or the draft was restored), or a re-check was asked for.
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (latest.current.state.applied.length) void ask()
    }, SETTLE_MS)
    return () => window.clearTimeout(t)
  }, [key, round, ask])

  const recheck = useCallback(() => setRound((n) => n + 1), [])

  return {
    applied: state.applied,
    codes,
    open: state.open,
    text: state.text,
    error: state.error,
    applying,
    /** The codes' amounts are for another bag than this one: neither they nor the total are known. */
    pending: codes.length > 0 && state.pricedFor !== key,
    failure,
    pricedFor: state.pricedFor,
    show: () => update({ ...latest.current.state, open: true, error: null }),
    type: (text: string) => update({ ...latest.current.state, text, error: null }),
    apply: () => {
      if (typed.current) return
      const state = latest.current.state
      const code = normalizePromoCode(state.text)
      if (!code) return update({ ...state, error: "Enter a promo code." })
      if (codes.includes(code)) return update({ ...state, open: false, text: "", error: null })
      // A word that can't be a code is answered here, in the server's words.
      if (!PROMO_CODE_PATTERN.test(code)) return update({ ...state, error: PROMO_UNKNOWN_MESSAGE })
      typed.current = code
      setApplying(true)
      void ask()
    },
    remove: (code: string) => {
      asked.current++
      typed.current = null
      setApplying(false)
      setFailure(null)
      const next = withoutPromo(latest.current.state, code)
      update(next, true)
      if (next.applied.length && next.pricedFor !== key) recheck()
    },
    recheck,
  }
}

export type PromoCodes = ReturnType<typeof usePromoCodes>
