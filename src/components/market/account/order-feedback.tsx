"use client"

import { useEffect, useId, useRef, useState } from "react"
import Image from "next/image"
import { CheckIcon } from "@phosphor-icons/react"
import { Chip } from "@/components/market/catalog/chip"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { OrderFeedbackItem, OrderFeedbackResult } from "@/lib/api/contracts/feedback"
import { errorMessage } from "@/lib/api/errors"
import { getOrderFeedback, orderFeedbackKey, saveOrderFeedback } from "@/lib/api/feedback"
import { useApi } from "@/lib/api/use-api"
import { ANSWER_ABOUT, ANSWER_NOTE_MAX, answerAboutLabels, ORDER_ANSWERS, orderAnswerLabels, type AnswerAbout, type OrderAnswer } from "@/lib/feedback"
import { privateMediaSrc } from "@/lib/media-src"

/**
 * "How is it?" on a delivered order: three answers for each piece, saved as they are tapped, then
 * optional chips and a short note. The server decides whether there is anything to ask (delivered,
 * and still open), so nothing shows until it answers, and nothing at all when it can't.
 */
export function OrderFeedback({ orderId }: { orderId: string }) {
  const q = useApi(orderFeedbackKey(orderId), () => getOrderFeedback(orderId), { revalidateOnFocus: false })
  const items = q.data?.items ?? []
  if (!items.length) return null
  const saved = (item: OrderFeedbackItem) => q.mutate((cur) => ({ items: (cur as OrderFeedbackResult).items.map((i) => (i.lineId === item.lineId ? item : i)) }))
  return (
    <section id="how-is-it" className="scroll-mt-24 rounded-lg border border-line-soft bg-card p-4 md:p-6" aria-labelledby="how-is-it-title">
      <h2 id="how-is-it-title" className="text-base font-medium text-ink">
        How is it?
      </h2>
      <p className="mt-1 text-sm text-ink-2">Only Yard sees this.</p>
      <ul className="mt-4 divide-y divide-line-soft">
        {items.map((item) => (
          <li key={item.lineId} className="py-5 first:pt-0 last:pb-0">
            <Question orderId={orderId} item={item} named={items.length > 1} onSaved={saved} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function Question({ orderId, item, named, onSaved }: { orderId: string; item: OrderFeedbackItem; named: boolean; onSaved: (item: OrderFeedbackItem) => void }) {
  const uid = useId()
  const given = item.answer
  // The chip just tapped, shown as chosen while it saves.
  const [tapped, setTapped] = useState<OrderAnswer | null>(null)
  const [more, setMore] = useState(false)
  const [about, setAbout] = useState<AnswerAbout[]>(given?.about ?? [])
  const [note, setNote] = useState(given?.note ?? "")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const answer = tapped ?? given?.answer ?? null

  // Edit, Say more and Save go away when pressed (Save waits, disabled), and focus with them: it
  // goes on to the first chip, back to Edit, or to Save again when saving failed. Never away from
  // anything else the person has moved to meanwhile.
  const root = useRef<HTMLDivElement>(null)
  const next = useRef<"chip" | "edit" | "save" | null>(null)
  useEffect(() => {
    if (!next.current || pending) return
    const to = next.current
    next.current = null
    if (!document.activeElement || document.activeElement === document.body) root.current?.querySelector<HTMLElement>(`[data-focus="${to}"] button, button[data-focus="${to}"]`)?.focus()
  }, [more, pending])

  async function save(said: { answer: OrderAnswer; about: AnswerAbout[]; note: string }, open: boolean) {
    setPending(true)
    setError(null)
    try {
      const { item: fresh } = await saveOrderFeedback(orderId, { lineId: item.lineId, ...said })
      onSaved(fresh)
      setMore(open)
      if (!open) next.current = "edit"
    } catch (e) {
      setError(errorMessage(e, "That wasn't saved. Check your connection and try again."))
    } finally {
      setPending(false)
      setTapped(null)
    }
  }

  const choose = (a: OrderAnswer) => {
    if (pending || a === answer) return
    setTapped(a)
    // Only what is saved goes with a tap; words still being typed wait for Save.
    void save({ answer: a, about: given?.about ?? [], note: given?.note ?? "" }, true)
  }

  const extra = given ? [given.about.map((a) => answerAboutLabels[a]).join(", "), given.note].filter(Boolean) : []
  return (
    <div ref={root}>
      {named ? (
        <div className="mb-3 flex items-center gap-3">
          <span className="relative h-14 w-11 shrink-0 overflow-hidden rounded-md bg-surface">
            <Image src={item.image.src} alt="" fill sizes="44px" unoptimized={privateMediaSrc(item.image.src)} className="object-cover" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm text-ink">{item.title}</p>
            {item.variantLabel ? <p className="mt-0.5 truncate text-xs text-ink-2">{item.variantLabel}</p> : null}
          </div>
        </div>
      ) : null}

      {item.canAnswer ? (
        <div role="group" aria-label={`How is ${item.title}?`} className="flex flex-wrap gap-2">
          {ORDER_ANSWERS.map((a) => (
            <Chip key={a} selected={answer === a} onClick={() => choose(a)}>
              {orderAnswerLabels[a]}
            </Chip>
          ))}
        </div>
      ) : given ? (
        <p className="text-sm text-ink">You said: {orderAnswerLabels[given.answer]}</p>
      ) : null}

      {given && more && !pending && !error ? (
        <p aria-hidden className="mt-3 flex items-center gap-1.5 text-xs text-ink-3">
          <CheckIcon className="size-3.5" /> Saved. Thank you.
        </p>
      ) : null}

      {given && item.canAnswer && more ? (
        <form
          className="mt-5 grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (pending) return
            next.current = "save"
            void save({ answer: given.answer, about, note: note.trim() }, false)
          }}
        >
          <fieldset>
            <legend className="text-sm text-ink">
              What stood out? <span className="text-ink-3">(optional)</span>
            </legend>
            <div data-focus="chip" className="mt-2.5 flex flex-wrap gap-2">
              {ANSWER_ABOUT.map((a) => (
                <Chip key={a} size="sm" selected={about.includes(a)} onClick={() => setAbout((cur) => (cur.includes(a) ? cur.filter((x) => x !== a) : [...cur, a]))}>
                  {answerAboutLabels[a]}
                </Chip>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <Label htmlFor={`${uid}-note`} className="text-sm font-normal text-ink">
                <span>
                  Note <span className="text-ink-3">(optional)</span>
                </span>
              </Label>
              {note.length > ANSWER_NOTE_MAX - 60 ? (
                <span className="text-xs text-ink-3 tabular">
                  {note.length} / {ANSWER_NOTE_MAX}
                </span>
              ) : null}
            </div>
            <Textarea id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={ANSWER_NOTE_MAX} rows={2} className="min-h-16 bg-surface" />
          </div>
          <div>
            <Button type="submit" data-focus="save" variant="secondary" loading={pending && !tapped}>
              Save
            </Button>
          </div>
        </form>
      ) : given ? (
        <div className="mt-3 text-sm text-ink-2">
          {extra.length ? <p className="break-words whitespace-pre-line">{extra.join("\n")}</p> : null}
          {item.canAnswer ? (
            // A 40px target that keeps the line's height, as "View cart" on the product page.
            <button
              type="button"
              data-focus="edit"
              onClick={() => {
                next.current = "chip"
                setMore(true)
              }}
              className="-my-3 inline-flex min-h-10 items-center text-violet underline-offset-4 hover:underline"
            >
              {extra.length ? "Edit" : "Say more"}
            </button>
          ) : null}
        </div>
      ) : null}

      <p aria-live="polite" className="sr-only">
        {given && !pending && !error ? `Saved: ${orderAnswerLabels[given.answer]}.` : ""}
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
