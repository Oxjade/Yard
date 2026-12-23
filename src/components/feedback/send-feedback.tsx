"use client"

import { useEffect, useId, useState } from "react"
import { ChatTextIcon } from "@phosphor-icons/react"
import { toast } from "sonner"
import { HumanCheck, useHumanCheck } from "@/components/auth/human-check"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import { errorMessage, fieldErrors } from "@/lib/api/errors"
import { sendFeedback } from "@/lib/api/feedback"
import { FEEDBACK_KINDS, FEEDBACK_MAX, feedbackKindLabels, type FeedbackKind } from "@/lib/feedback"
import { useServerSession } from "@/lib/session/use-server-session"
import { cn } from "@/lib/utils"

/** "Send feedback": one quiet button that opens the form. `as="brand"` in Studio, where the brand is the sender. */
export function SendFeedbackButton({ as, variant = "secondary", size = "default", className }: { as?: "brand"; variant?: "secondary" | "ghost"; size?: "sm" | "default"; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="button" variant={variant} size={size} className={className} onClick={() => setOpen(true)}>
        <ChatTextIcon /> Send feedback
      </Button>
      <SendFeedback open={open} onOpenChange={setOpen} as={as} />
    </>
  )
}

const hints: Record<FeedbackKind, string> = { idea: "What should Yard do?", problem: "What happened, and where?", praise: "What do you like?" }

/**
 * The form (a Sheet, bottom on phones): an idea, a problem or some praise, in their own words. It
 * works signed out, then with an optional email and the same bot check as sign-up. Nobody answers
 * from here, so it points to Yard Support for help.
 */
function SendFeedback({ open, onOpenChange, as }: { open: boolean; onOpenChange: (open: boolean) => void; as?: "brand" }) {
  const [side, setSide] = useState<"right" | "bottom">("right")
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)")
    const apply = () => setSide(mq.matches ? "bottom" : "right")
    apply()
    mq.addEventListener("change", apply)
    return () => mq.removeEventListener("change", apply)
  }, [])
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent opaque side={side} className={cn("gap-0 border-line-soft bg-surface p-0", side === "right" ? "data-[side=right]:w-full data-[side=right]:sm:max-w-[480px]" : "max-h-[88dvh] rounded-t-2xl")}>
        <Form as={as} onClose={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  )
}

function Form({ as, onClose }: { as?: "brand"; onClose: () => void }) {
  const uid = useId()
  const shopper = useServerSession((s) => s.shopper)
  const signedOut = as !== "brand" && !shopper
  const human = useHumanCheck()
  const [kind, setKind] = useState<FeedbackKind | "">("")
  const [message, setMessage] = useState("")
  const [email, setEmail] = useState("")
  const [errors, setErrors] = useState<{ kind?: string; message?: string; email?: string; form?: string }>({})
  const [pending, setPending] = useState(false)

  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (pending) return
    const next: typeof errors = {}
    if (!kind) next.kind = "Choose one."
    if (!message.trim()) next.message = "Write a few words first."
    if (kind === "" || next.message) {
      setErrors(next)
      document.getElementById(next.kind ? `${uid}-kind-${FEEDBACK_KINDS[0]}` : `${uid}-message`)?.focus()
      return
    }
    setPending(true)
    try {
      await sendFeedback({ kind, message: message.trim(), ...(signedOut ? { email: email.trim(), ...human.fields() } : {}) }, as)
      toast.success("Thank you", { description: "Your feedback is with the Yard team." })
      onClose()
    } catch (err) {
      const f = fieldErrors(err)
      setErrors({ kind: f.kind, message: f.message, email: f.email, form: f.kind || f.message || f.email ? undefined : errorMessage(err, "Your feedback wasn't sent. Check your connection and try again.") })
      setPending(false)
    } finally {
      human.reset()
    }
  }

  return (
    <form onSubmit={send} noValidate className="flex min-h-0 flex-1 flex-col">
      <SheetHeader className="gap-1 border-b border-line-soft p-4 pr-12 md:p-5 md:pr-12">
        <SheetTitle className="text-[15px] text-ink">Send feedback</SheetTitle>
        <SheetDescription className="text-xs text-ink-2">This goes to the Yard team. Need help or an answer? Message Yard Support instead.</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 md:p-5">
        <RadioGroup
          value={kind}
          onValueChange={(v) => {
            setKind(v as FeedbackKind)
            if (errors.kind) setErrors((x) => ({ ...x, kind: undefined }))
          }}
          aria-label="Kind of feedback"
          aria-invalid={!!errors.kind}
          aria-describedby={errors.kind ? `${uid}-kind-error` : undefined}
          className="gap-1.5 min-[360px]:grid-cols-3"
        >
          {FEEDBACK_KINDS.map((k) => {
            const id = `${uid}-kind-${k}`
            return (
              <label key={k} htmlFor={id} className={cn("flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 transition-colors duration-150", kind === k ? "border-purple bg-purple/10" : "border-line-soft bg-card hover:border-white/20")}>
                <RadioGroupItem id={id} value={k} aria-invalid={!!errors.kind} />
                <span className="text-sm text-ink">{feedbackKindLabels[k]}</span>
              </label>
            )
          })}
        </RadioGroup>
        {errors.kind ? (
          <p id={`${uid}-kind-error`} role="alert" className="mt-2 text-xs text-danger">
            {errors.kind}
          </p>
        ) : null}

        <div className="mt-5 grid gap-1.5">
          <div className="flex items-baseline justify-between gap-3">
            <Label htmlFor={`${uid}-message`} className="text-[13px] text-ink">
              {kind ? hints[kind] : "Your feedback"}
            </Label>
            {message.length > FEEDBACK_MAX - 200 ? <span className="text-xs text-ink-3 tabular">{message.length.toLocaleString("en-GB")} / 1,000</span> : null}
          </div>
          <Textarea
            id={`${uid}-message`}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value)
              if (errors.message) setErrors((x) => ({ ...x, message: undefined }))
            }}
            maxLength={FEEDBACK_MAX}
            rows={5}
            aria-invalid={!!errors.message}
            aria-describedby={errors.message ? `${uid}-message-error` : undefined}
            className="min-h-28 bg-card"
          />
          {errors.message ? (
            <p id={`${uid}-message-error`} role="alert" className="text-xs text-danger">
              {errors.message}
            </p>
          ) : null}
        </div>

        {signedOut ? (
          <div className="mt-5 grid gap-1.5">
            <Label htmlFor={`${uid}-email`} className="text-[13px] text-ink">
              Email <span className="font-normal text-ink-3">(optional)</span>
            </Label>
            <Input
              id={`${uid}-email`}
              type="email"
              autoComplete="email"
              inputMode="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value)
                if (errors.email) setErrors((x) => ({ ...x, email: undefined }))
              }}
              aria-invalid={!!errors.email}
              aria-describedby={errors.email ? `${uid}-email-error` : `${uid}-email-hint`}
              className="h-11 bg-card"
            />
            {errors.email ? (
              <p id={`${uid}-email-error`} role="alert" className="text-xs text-danger">
                {errors.email}
              </p>
            ) : (
              <p id={`${uid}-email-hint`} className="text-xs text-ink-3">
                Only if we may write back about this.
              </p>
            )}
            <HumanCheck check={human} />
          </div>
        ) : null}
      </div>
      <SheetFooter className="gap-2 border-t border-line-soft p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:p-5">
        {errors.form ? (
          <p role="alert" className="text-xs text-danger">
            {errors.form}
          </p>
        ) : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={pending}>
            Send
          </Button>
        </div>
      </SheetFooter>
    </form>
  )
}
