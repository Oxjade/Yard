"use client"

import { useEffect, useId, useState } from "react"
import { toast } from "sonner"
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react"
import { StatusBadge } from "@/components/dashboard/status-badge"
import { ListSkeleton } from "@/components/feedback/skeletons"
import { LoadError } from "@/components/admin/trust/shared"
import { Panel } from "@/components/admin/ui/panel"
import { OfferStripBar } from "@/components/market/offer-strip"
import { Field } from "@/components/studio/catalog/fields"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { ApiError } from "@/lib/api/client"
import type { AdminAnnouncementDto, AnnouncementSaveResult } from "@/lib/api/contracts/announcement"
import { isSameOriginPath } from "@/lib/api/contracts/notifications"
import { errorMessage, fieldErrors } from "@/lib/api/errors"
import { announcementKeys, getAdminAnnouncement, saveAdminAnnouncement } from "@/lib/api/announcement"
import { useApi } from "@/lib/api/use-api"
import { ANNOUNCEMENT_LIMITS, announcementAudienceMeta, announcementHints, announcementProblems, announcementStateMeta, normalizeAnnouncement, type AnnouncementAudience, type AnnouncementFields } from "@/lib/announcement"
import { cn } from "@/lib/utils"
import { Count, fieldClass, localTime, OptionCard, toLocalInput } from "./parts"

/*
 * Admin › Push campaigns › Offer strip (comms.newsletter): the one acid line at the very top of the
 * marketplace (src/components/market/offer-strip.tsx). One card: on or off, the words, the link, who
 * sees it, an optional end, and the strip as it will look, wide and at phone width. Save writes a new
 * version (a new id, so anyone who closed the last one sees it again) and is audited; the
 * marketplace picks it up within a minute.
 */

type Form = { enabled: boolean; message: string; linkLabel: string; linkPath: string; audience: AnnouncementAudience; endsAt: string }

const fromDto = (a: AdminAnnouncementDto | null): Form =>
  a
    ? { enabled: a.enabled, message: a.message, linkLabel: a.linkLabel ?? "", linkPath: a.linkPath ?? "", audience: a.audience, endsAt: a.endsAt ? toLocalInput(new Date(a.endsAt)) : "" }
    : { enabled: true, message: "", linkLabel: "", linkPath: "", audience: "everyone", endsAt: "" }

/** The form as the server takes it: trimmed, blanks as null, the end time from the admin's own zone to ISO. */
function toFields(f: Form): AnnouncementFields {
  const ends = f.endsAt ? new Date(f.endsAt) : null
  return normalizeAnnouncement({ ...f, endsAt: !ends ? null : Number.isNaN(ends.getTime()) ? f.endsAt : ends.toISOString() })
}

const sameForm = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((k) => a[k] === b[k])

const CARD_ID = "offer-strip"

export function OfferStripEditor() {
  const q = useApi(announcementKeys.admin, () => getAdminAnnouncement(), { revalidateOnFocus: false })
  const a = q.data?.announcement ?? null
  const state = a ? announcementStateMeta[a.state] : null
  useLinkedCard(CARD_ID, !!q.data)
  return (
    <Panel
      id={CARD_ID}
      className="scroll-mt-20"
      title="Offer strip"
      description="One line at the very top of the marketplace that tells people about a special offer, with a link. Each save shows it again to anyone who closed the last one."
      action={state ? <StatusBadge tone={state.tone}>{state.label}</StatusBadge> : q.data ? <StatusBadge tone="muted">Not set</StatusBadge> : null}
    >
      {q.error && !q.data ? (
        <LoadError error={q.error} onRetry={() => void q.revalidate()} what="the offer strip" />
      ) : !q.data ? (
        <ListSkeleton rows={4} />
      ) : (
        // A new version (a save here, or another admin's after Reload) starts the form again from it.
        <Editor key={a?.id ?? "none"} saved={a} onSaved={(r) => q.mutate({ announcement: r.announcement })} onReload={() => void q.revalidate()} />
      )}
    </Panel>
  )
}

/**
 * /admin/campaigns#offer-strip (the admin search's "Offer strip") lands on this card, as the health
 * page's useLinkedPanel does (platform/health/health-view.tsx). Arriving from another screen, the
 * browser tries the hash while the card is still behind the session gate, finds nothing and stays at
 * the top. Once the card has its data it is brought into view and its heading takes focus; while the
 * campaign list above it is still loading (its rows push the card down) it follows the card, until
 * the admin scrolls, types or taps, or for 3 seconds at most.
 */
function useLinkedCard(id: string, ready: boolean) {
  useEffect(() => {
    if (!ready || decodeURIComponent(window.location.hash.slice(1)) !== id) return
    const card = document.getElementById(id)
    const heading = card?.querySelector<HTMLElement>("h2")
    if (!card || !heading) return
    let last = NaN
    const align = () => {
      // Where the card sits once its entrance settles: its box less any slide it's still part-way through.
      let slide = 0
      for (let el: HTMLElement | null = card; el; el = el.parentElement) {
        const t = getComputedStyle(el).transform
        if (t && t !== "none") slide += new DOMMatrixReadOnly(t).m42
      }
      const top = Math.max(0, Math.round(card.getBoundingClientRect().top + window.scrollY - slide - (parseFloat(getComputedStyle(card).scrollMarginTop) || 0)))
      if (top === last) return
      last = top
      window.scrollTo({ top })
    }
    align()
    // Focus without a second jump; the heading is a target, not a control, so it leaves the tab order again on blur.
    heading.setAttribute("tabindex", "-1")
    heading.addEventListener("blur", () => heading.removeAttribute("tabindex"), { once: true })
    heading.focus({ preventScroll: true })
    const observer = new ResizeObserver(align)
    if (card.parentElement) observer.observe(card.parentElement)
    const until = ["wheel", "touchstart", "keydown", "pointerdown"] as const
    const stop = () => {
      observer.disconnect()
      window.clearTimeout(timer)
      for (const e of until) window.removeEventListener(e, stop)
    }
    const timer = window.setTimeout(stop, 3000)
    for (const e of until) window.addEventListener(e, stop, { passive: true })
    return stop
  }, [id, ready])
}

function Editor({ saved, onSaved, onReload }: { saved: AdminAnnouncementDto | null; onSaved: (r: AnnouncementSaveResult) => void; onReload: () => void }) {
  const uid = useId()
  const f = (k: string) => `${uid}-${k}`
  const L = ANNOUNCEMENT_LIMITS
  const [initial] = useState(() => fromDto(saved))
  const [form, setForm] = useState(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [minEnd] = useState(() => toLocalInput(new Date()))
  const dirty = !sameForm(form, initial)

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm((x) => ({ ...x, [k]: v }))
    // The link words and path are checked as a pair: editing either clears both messages.
    const clear = k === "linkLabel" || k === "linkPath" ? ["linkLabel", "linkPath"] : k === "enabled" ? ["endsAt"] : [k]
    if (clear.some((c) => errors[c])) setErrors((e) => ({ ...e, ...Object.fromEntries(clear.map((c) => [c, ""])) }))
  }

  async function save() {
    setError(null)
    const fields = toFields(form)
    const problems = announcementProblems(fields)
    if (Object.keys(problems).length) {
      setErrors(problems as Record<string, string>)
      return
    }
    setBusy(true)
    try {
      const r = await saveAdminAnnouncement({ ...fields, expectedId: saved?.id ?? null })
      if (!r.changed) toast("Nothing to save", { description: "That's the version already saved." })
      else if (r.announcement.enabled) toast.success("Offer strip saved", { description: "It's on the marketplace within a minute. Anyone who closed the last one sees this one." })
      else toast.success("Offer strip turned off", { description: "It leaves the marketplace within a minute." })
      onSaved(r)
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(errorMessage(e))
      else {
        const fe = fieldErrors(e)
        if (Object.keys(fe).length) setErrors(fe)
        setError(errorMessage(e, "The offer strip couldn't be saved. Try again."))
      }
    } finally {
      setBusy(false)
    }
  }

  const message = form.message.trim()
  const label = form.linkLabel.trim()
  const path = form.linkPath.trim()
  // The link shows in the preview only once it would work: both words and a path on Yard.
  const linkOk = !!label && isSameOriginPath(path)
  const preview = { message: message || announcementHints.message, linkLabel: linkOk ? label : null, linkPath: linkOk ? path : null }
  const ends = form.endsAt ? new Date(form.endsAt) : null

  return (
    <div className="grid gap-5">
      {conflict ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-danger/40 px-3 py-2.5 text-[13px] text-danger">
          <span>{conflict}</span>
          <Button size="sm" variant="secondary" onClick={onReload}>
            Reload
          </Button>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-3 rounded-[12px] border border-white/10 px-3 py-2.5">
        <Label htmlFor={f("on")} className="grid min-w-0 gap-0.5 text-[13px] leading-snug font-normal text-ink-2">
          <span className="text-ink">Show the strip</span>
          <span className="text-[11.5px] text-ink-3">Switch it off and save to take it down everywhere.</span>
        </Label>
        <Switch id={f("on")} checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Field id={f("message")} label="Message" error={errors.message || undefined} aside={<Count n={form.message.length} max={L.message} />} className="md:col-span-2">
          <Input id={f("message")} value={form.message} maxLength={L.message} onChange={(e) => set("message", e.target.value)} placeholder={announcementHints.message} aria-invalid={!!errors.message} className={fieldClass} />
        </Field>
        <Field id={f("label")} label="Link words" optional error={errors.linkLabel || undefined} aside={<Count n={form.linkLabel.length} max={L.linkLabel} />}>
          <Input id={f("label")} value={form.linkLabel} maxLength={L.linkLabel} onChange={(e) => set("linkLabel", e.target.value)} placeholder={announcementHints.linkLabel} aria-invalid={!!errors.linkLabel} className={fieldClass} />
        </Field>
        <Field id={f("path")} label="Link goes to" optional hint="A path on Yard that starts with /, like /sell." error={errors.linkPath || undefined}>
          <Input id={f("path")} value={form.linkPath} maxLength={L.linkPath} onChange={(e) => set("linkPath", e.target.value)} placeholder={announcementHints.linkPath} aria-invalid={!!errors.linkPath} inputMode="url" autoCapitalize="none" spellCheck={false} className={cn(fieldClass, "font-mono")} />
        </Field>
      </div>

      <div className="grid gap-2">
        <p id={f("audience")} className="text-[13px] text-ink">
          Who sees it
        </p>
        <div role="radiogroup" aria-labelledby={f("audience")} className="grid gap-2 sm:grid-cols-2">
          {(["everyone", "non_sellers"] as AnnouncementAudience[]).map((t) => (
            <OptionCard key={t} on={form.audience === t} onClick={() => set("audience", t)} title={announcementAudienceMeta[t].label} body={announcementAudienceMeta[t].body} />
          ))}
        </div>
      </div>

      <Field id={f("ends")} label="Ends" optional hint="Your time. Leave it empty to keep it up until you switch it off." error={errors.endsAt || undefined} className="max-w-sm">
        <div className="flex items-center gap-2">
          <Input id={f("ends")} type="datetime-local" value={form.endsAt} min={minEnd} onChange={(e) => set("endsAt", e.target.value)} aria-invalid={!!errors.endsAt} className={cn(fieldClass, "min-w-0 flex-1 [color-scheme:dark]")} />
          {form.endsAt ? (
            <Button type="button" size="sm" variant="ghost" className="h-10 shrink-0" onClick={() => set("endsAt", "")}>
              No end
            </Button>
          ) : null}
        </div>
      </Field>

      <section aria-label="Preview" className="grid gap-3">
        <div>
          <h3 className="text-sm font-medium text-ink">Preview</h3>
          <p className="text-xs text-ink-3">{form.enabled ? "As it shows above the marketplace header: wide, then at phone width, where long words give way first." : "Off, so nobody sees it. This is how it would look."}</p>
        </div>
        <div className={cn("grid gap-3", (!form.enabled || !message) && "opacity-60")}>
          <div className="overflow-hidden rounded-[12px] border border-white/10">
            <OfferStripBar preview announcement={preview} />
          </div>
          <div className="w-full max-w-[390px] overflow-hidden rounded-[12px] border border-white/10">
            <OfferStripBar preview announcement={preview} />
          </div>
        </div>
        <ul className="grid gap-1 text-[12px] leading-snug text-ink-2">
          <li>
            Shows to <span className="text-ink">{announcementAudienceMeta[form.audience].label.toLowerCase()}</span>
            {ends && !Number.isNaN(ends.getTime()) ? (
              <>
                {" "}
                until <span className="text-ink">{localTime(ends.toISOString())}</span>
              </>
            ) : (
              ", with no end date"
            )}
            .
          </li>
          <li>{preview.linkPath ? <>The link opens <span className="font-mono text-ink">{preview.linkPath}</span>.</> : label || path ? "The link shows once it has its words and a path on Yard." : "No link."}</li>
        </ul>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
        <p className="text-[12px] text-ink-3">{saved ? <>Saved {saved.createdByName ? `by ${saved.createdByName} · ` : ""}<time dateTime={saved.createdAt}>{localTime(saved.createdAt)}</time></> : "Not saved yet"}</p>
        <div className="flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
          {dirty ? (
            <Button type="button" size="sm" variant="ghost" className="h-10 sm:h-9" disabled={busy} onClick={() => (setForm(initial), setErrors({}), setError(null))}>
              <ArrowCounterClockwiseIcon /> Undo changes
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="primary" className="h-10 sm:h-9" loading={busy} disabled={!dirty || !!conflict} onClick={() => void save()}>
            Save
          </Button>
        </div>
        {error ? (
          <p role="alert" className="w-full text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  )
}
