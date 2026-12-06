"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { CalendarBlankIcon, CaretLeftIcon, CheckCircleIcon, PaperPlaneTiltIcon, TrashIcon, WarningIcon } from "@phosphor-icons/react"
import { EmptyState } from "@/components/dashboard/empty-state"
import { PageHeader } from "@/components/dashboard/page-header"
import { ListSkeleton } from "@/components/feedback/skeletons"
import { LoadError, TrustGate } from "@/components/admin/trust/shared"
import { useSearchParam } from "@/components/admin/marketplace/url-state"
import { Field, Panel } from "@/components/studio/catalog/fields"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ApiError } from "@/lib/api/client"
import type { CampaignDetailDto, CampaignFields } from "@/lib/api/contracts/campaigns"
import { errorMessage, fieldErrors } from "@/lib/api/errors"
import { actionKey } from "@/lib/api/founding"
import { campaignAudienceCount, campaignCities, campaignKeys, deleteCampaign, getCampaign, saveCampaign, sendCampaign, testCampaign } from "@/lib/api/campaigns"
import { revalidatePrefix, useApi } from "@/lib/api/use-api"
import { CAMPAIGN_LIMITS, CAMPAIGN_MIN_LEAD_MS, CAMPAIGN_RULES, campaignAudienceMeta, campaignHints, campaignProblems, type CampaignAudience, type CampaignAudienceType } from "@/lib/campaigns"
import { cn } from "@/lib/utils"
import { CAMPAIGNS, inQuietHours, localTime, PhonePreview, RulesNote, shoppers } from "./parts"

/*
 * Admin › Push campaigns › Compose (?id=): one page, three sections (Message, Audience, Send), with
 * the push as a phone shows it beside them. Everything autosaves a moment after you stop typing,
 * like the Newsletter composer. "Send me a test" pushes it to the admin's own phone first; Send is a
 * confirm step inside the page that names the exact count, now or at a time.
 */

type Form = Required<CampaignFields>
const FIELDS: (keyof Form)[] = ["title", "body", "url", "audience", "city"]

const fromCampaign = (c: CampaignDetailDto): Form => ({ title: c.title, body: c.body, url: c.url, audience: c.audience.type, city: c.audience.city })

const audienceOf = (f: Form): CampaignAudience => (f.audience === "city" ? { type: "city", city: f.city ?? "" } : { type: "opted_in" })

const fieldClass = "h-10 rounded-md border-white/10 bg-white/[0.02] text-[13px]"

export function CampaignComposeRoute() {
  const id = useSearchParam("id")
  return (
    <TrustGate feature="Push campaigns" anyOf={["comms.newsletter"]}>
      {id ? <Loader key={id} id={id} /> : <EmptyState title="No campaign chosen" body="Open a draft from the Push campaigns list, or start a new one there." action={<BackButton />} />}
    </TrustGate>
  )
}

function BackButton() {
  return (
    <Button asChild size="sm" variant="secondary">
      <Link href={CAMPAIGNS}>Push campaigns</Link>
    </Button>
  )
}

function Loader({ id }: { id: string }) {
  const q = useApi(campaignKeys.one(id), () => getCampaign(id), { revalidateOnFocus: false, keepPrevious: false })
  const c = q.data?.campaign
  if (q.error && !c) return <LoadError error={q.error} onRetry={() => void q.revalidate()} what="this campaign" />
  if (!c) return <ListSkeleton rows={8} />
  if (c.status !== "draft")
    return (
      <div className="grid gap-5">
        <Back />
        <EmptyState
          title={c.status === "scheduled" ? "This push is scheduled" : c.status === "cancelled" ? "This push was cancelled" : "This push has gone out"}
          body={
            c.status === "scheduled"
              ? `It goes out ${c.firstSendAt ? localTime(c.firstSendAt) : "soon"}. To change it, cancel it from its panel and copy it to a new draft.`
              : "It can't be edited any more. Its panel has its numbers, and can copy it to a new draft."
          }
          action={
            <Button asChild size="sm" variant="secondary">
              <Link href={`${CAMPAIGNS}?campaign=${encodeURIComponent(c.id)}`}>Open its panel</Link>
            </Button>
          }
        />
      </div>
    )
  return <Composer campaign={c} />
}

function Back() {
  return (
    <Link href={CAMPAIGNS} className="inline-flex w-fit items-center gap-1 text-xs text-ink-2 hover:text-ink">
      <CaretLeftIcon className="size-3.5" /> Push campaigns
    </Link>
  )
}

type SaveState = { kind: "idle" | "saving" | "saved" | "error" | "conflict"; at?: number; message?: string }

function Composer({ campaign }: { campaign: CampaignDetailDto }) {
  const id = campaign.id
  const uid = useId()
  const router = useRouter()
  const [form, setForm] = useState<Form>(() => fromCampaign(campaign))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [save, setSave] = useState<SaveState>({ kind: "saved", at: Date.parse(campaign.updatedAt) })
  const saved = useRef<Form>(fromCampaign(campaign))
  const revision = useRef(campaign.revision)
  const formRef = useRef(form)
  const inFlight = useRef<Promise<void> | null>(null)
  useEffect(() => {
    formRef.current = form
  })

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm((f) => ({ ...f, [k]: v }))
    const field = k === "city" ? "audience" : k
    if (errors[field]) setErrors((e) => ({ ...e, [field]: "" }))
  }

  /** Saves what changed since the last save. Resolves once the server has it (or failed). */
  const flush = useCallback(async (): Promise<boolean> => {
    if (inFlight.current) await inFlight.current
    const cur = formRef.current
    const diff: Partial<Form> = {}
    for (const k of FIELDS) if (cur[k] !== saved.current[k]) (diff as Record<string, unknown>)[k] = cur[k]
    if (!Object.keys(diff).length) return true
    setSave({ kind: "saving" })
    let ok = true
    const run = (async () => {
      try {
        const r = await saveCampaign(id, { ...diff, revision: revision.current })
        revision.current = r.campaign.revision
        saved.current = { ...saved.current, ...diff }
        setSave({ kind: "saved", at: Date.now() })
      } catch (e) {
        ok = false
        if (e instanceof ApiError && e.status === 409) setSave({ kind: "conflict", message: errorMessage(e) })
        else {
          const f = fieldErrors(e)
          if (Object.keys(f).length) setErrors((x) => ({ ...x, ...f }))
          setSave({ kind: "error", message: errorMessage(e, "Couldn't save. We'll try again when you type.") })
        }
      }
    })()
    inFlight.current = run
    await run
    inFlight.current = null
    return ok
  }, [id])

  // Autosave a moment after the last change.
  useEffect(() => {
    if (save.kind === "conflict") return
    const dirty = FIELDS.some((k) => form[k] !== saved.current[k])
    if (!dirty) return
    const t = window.setTimeout(() => void flush(), 800)
    return () => window.clearTimeout(t)
  }, [form, flush, save.kind])

  // Save on the way out (tab close, navigation).
  useEffect(() => {
    const onHide = () => void flush()
    window.addEventListener("pagehide", onHide)
    return () => {
      window.removeEventListener("pagehide", onHide)
      void flush()
    }
  }, [flush])

  const problems = useMemo(() => campaignProblems({ ...form, audience: audienceOf(form) }), [form])

  return (
    <div className="grid gap-5">
      <div className="grid gap-2">
        <Back />
        <PageHeader title={form.title.trim() || "Untitled push"} description="Write it, test it on your phone, send it. Drafts save as you type." actions={<SaveNote state={save} />} />
      </div>
      {save.kind === "conflict" ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-danger/40 px-3 py-2.5 text-[13px] text-danger">
          <span>{save.message}</span>
          <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </div>
      ) : null}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <div className="grid min-w-0 gap-4">
          <MessageSection uid={uid} form={form} set={set} errors={errors} problems={problems} />
          <AudienceSection form={form} set={set} error={errors.audience || problems.audience} cityName={campaign.audience.cityName} />
          <SendSection
            id={id}
            form={form}
            problems={problems}
            flush={flush}
            onProblems={(p) => setErrors((e) => ({ ...e, ...p }))}
            onSent={() => {
              revalidatePrefix("admin.campaigns")
              router.push(`${CAMPAIGNS}?campaign=${encodeURIComponent(id)}`)
            }}
            onDeleted={() => {
              revalidatePrefix("admin.campaigns")
              router.push(CAMPAIGNS)
            }}
          />
        </div>
        <section aria-label="Preview" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 xl:sticky xl:top-20">
          <div>
            <h2 className="text-sm font-medium text-ink">Preview</h2>
            <p className="text-xs text-ink-3">On a lock screen. Phones cut long messages, so put what matters first.</p>
          </div>
          <PhonePreview title={form.title} body={form.body} url={form.url} />
        </section>
      </div>
    </div>
  )
}

function SaveNote({ state }: { state: SaveState }) {
  const text = state.kind === "saving" ? "Saving…" : state.kind === "saved" ? `Saved${state.at ? ` ${new Date(state.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : ""}` : state.kind === "error" ? (state.message ?? "Not saved") : state.kind === "conflict" ? "Not saved" : ""
  return (
    <p role="status" aria-live="polite" className={cn("flex items-center gap-1.5 text-xs", state.kind === "error" || state.kind === "conflict" ? "text-danger" : "text-ink-3")}>
      {state.kind === "saved" ? <CheckCircleIcon className="size-3.5 text-violet" aria-hidden /> : null}
      {text}
    </p>
  )
}

function OptionCard({ on, onClick, title, body }: { on: boolean; onClick: () => void; title: string; body: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={cn(
        "grid min-h-11 content-start gap-1 rounded-[12px] border px-3 py-2.5 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-violet",
        on ? "border-violet/50 bg-purple/15" : "border-white/10 hover:bg-white/[0.03]",
      )}
    >
      <span className="flex items-center gap-2 text-[13px] text-ink">
        <span className={cn("grid size-3.5 place-items-center rounded-full border", on ? "border-violet" : "border-white/25")} aria-hidden>
          {on ? <span className="size-1.5 rounded-full bg-violet" /> : null}
        </span>
        {title}
      </span>
      <span className="text-[12px] leading-snug text-ink-3">{body}</span>
    </button>
  )
}

type SetFn = <K extends keyof Form>(k: K, v: Form[K]) => void

function Count({ n, max }: { n: number; max: number }) {
  return (
    <span className={cn("text-xs tabular", n > max * 0.9 ? "text-ink-2" : "text-ink-3")}>
      {n}/{max}
    </span>
  )
}

/* ---------- Message ---------- */

function MessageSection({ uid, form, set, errors, problems }: { uid: string; form: Form; set: SetFn; errors: Record<string, string>; problems: Record<string, string> }) {
  const L = CAMPAIGN_LIMITS
  const f = (k: string) => `${uid}-${k}`
  // A price or stock claim shows as soon as it's typed; the other problems wait for Test or Send.
  const claim = (k: "title" | "body") => errors[k] || (problems[k]?.startsWith("Pushes can't") ? problems[k] : undefined)
  return (
    <Panel title="1. Message" description="A title, one line under it and where it opens. The placeholders are just ideas.">
      <div className="grid gap-4">
        <Field id={f("title")} label="Title" error={claim("title")} aside={<Count n={form.title.length} max={L.title} />}>
          <Input id={f("title")} value={form.title} maxLength={L.title} onChange={(e) => set("title", e.target.value)} placeholder={campaignHints.title} aria-invalid={!!claim("title")} className={fieldClass} />
        </Field>
        <Field id={f("body")} label="Message" error={claim("body")} aside={<Count n={form.body.length} max={L.body} />}>
          <Input id={f("body")} value={form.body} maxLength={L.body} onChange={(e) => set("body", e.target.value)} placeholder={campaignHints.body} aria-invalid={!!claim("body")} className={fieldClass} />
        </Field>
        <Field id={f("url")} label="Opens" hint="A Yard path that starts with /: a brand, a drop, a product or /shop." error={errors.url}>
          <Input id={f("url")} value={form.url} maxLength={L.url} onChange={(e) => set("url", e.target.value)} placeholder={campaignHints.url} aria-invalid={!!errors.url} inputMode="url" className={cn(fieldClass, "font-mono")} />
        </Field>
        <p className="flex gap-2 rounded-[10px] border border-white/10 px-3 py-2.5 text-[12.5px] text-ink-2" role="note">
          <WarningIcon className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
          <span>No prices, discounts or stock (&ldquo;₦5,000&rdquo;, &ldquo;20% off&rdquo;, &ldquo;only 3 left&rdquo;). Yard&apos;s own picks check those against live data right before sending; a campaign can&apos;t, so it says what stays true and links to it.</span>
        </p>
      </div>
    </Panel>
  )
}

/* ---------- Audience ---------- */

function AudienceSection({ form, set, error, cityName }: { form: Form; set: SetFn; error?: string; cityName: string | null }) {
  const [count, setCount] = useState<{ key: string; n: number } | null>(null)
  const countKey = `${form.audience}:${form.city ?? ""}`
  useEffect(() => {
    const ctl = new AbortController()
    const t = window.setTimeout(() => {
      campaignAudienceCount({ audience: form.audience, city: form.city }, ctl.signal)
        .then((r) => setCount({ key: countKey, n: r.count }))
        .catch(() => {})
    }, 250)
    return () => {
      window.clearTimeout(t)
      ctl.abort()
    }
  }, [countKey, form.audience, form.city])
  const n = count?.key === countKey ? count.n : null
  const incomplete = form.audience === "city" && !form.city

  return (
    <Panel
      title="2. Audience"
      description="Only shoppers who switched on Offers & picks, whose account is in order."
      action={
        <p className="shrink-0 text-right text-[12px] text-ink-2 tabular" aria-live="polite">
          {incomplete ? "Choose a city first" : n == null ? "Counting…" : <span className="text-ink">{shoppers(n)}</span>}
        </p>
      }
    >
      <div role="radiogroup" aria-label="Audience" className="grid gap-2 sm:grid-cols-2">
        {(["opted_in", "city"] as CampaignAudienceType[]).map((t) => (
          <OptionCard key={t} on={form.audience === t} onClick={() => set("audience", t)} title={campaignAudienceMeta[t].label} body={campaignAudienceMeta[t].body} />
        ))}
      </div>
      {form.audience === "city" ? <CityPicker value={form.city} savedName={cityName} onChange={(v) => set("city", v)} /> : null}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      ) : null}
      {n === 0 && !incomplete ? <p className="mt-3 text-[12px] text-ink-3">Nobody here has switched on Offers &amp; picks yet. Shoppers turn it on in their notification settings.</p> : null}
    </Panel>
  )
}

function CityPicker({ value, savedName, onChange }: { value: string | null; savedName: string | null; onChange: (slug: string) => void }) {
  const list = useApi(campaignKeys.cities, () => campaignCities())
  const cities = list.data?.cities ?? []
  // The saved city stays choosable even when nobody opted in is there any more.
  const options = value && !cities.some((c) => c.slug === value) ? [...cities, { slug: value, name: savedName ?? value, count: 0 }] : cities
  const known = cities.reduce((a, c) => a + c.count, 0)
  return (
    <div className="mt-3 grid max-w-sm gap-1.5">
      <Label htmlFor="pc-city" className="text-[12px] text-ink-2">
        City
      </Label>
      <Select value={value ?? undefined} onValueChange={onChange} disabled={!list.data && !list.error}>
        <SelectTrigger id="pc-city" className="h-10 w-full rounded-md border-white/10 bg-white/[0.02] text-[13px] data-[size=default]:h-10">
          <SelectValue placeholder={list.data ? (cities.length ? "Choose a city" : "No city known yet") : "Loading cities…"} />
        </SelectTrigger>
        <SelectContent>
          {options.map((c) => (
            <SelectItem key={c.slug} value={c.slug}>
              {c.name} · {shoppers(c.count)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {list.error ? (
        <p role="alert" className="text-xs text-danger">
          {errorMessage(list.error, "The cities couldn't be loaded.")}
        </p>
      ) : list.data ? (
        <p className="text-[11.5px] text-ink-3">
          The city of their last order or checkout, else the one on their account. Yard knows it for {shoppers(known)} of the {shoppers(list.data.total)} opted in.
        </p>
      ) : null}
    </div>
  )
}

/* ---------- Send ---------- */

const toLocalInput = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function SendSection({ id, form, problems, flush, onProblems, onSent, onDeleted }: { id: string; form: Form; problems: Record<string, string>; flush: () => Promise<boolean>; onProblems: (p: Record<string, string>) => void; onSent: () => void; onDeleted: () => void }) {
  const [step, setStep] = useState<"idle" | "confirm">("idle")
  const [when, setWhen] = useState<"now" | "later">("now")
  const [at, setAt] = useState(() => toLocalInput(new Date(Date.now() + 60 * 60_000)))
  const [count, setCount] = useState<number | null>(null)
  const [minAt, setMinAt] = useState("")
  const [busy, setBusy] = useState<"test" | "send" | "count" | "delete" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tested, setTested] = useState<string | null>(null)
  const testKey = useRef(actionKey())
  const sendKey = useRef(actionKey())
  const missing = Object.entries(problems)
  // What the count on the confirm step was for. Changing the audience above closes the confirm step
  // (it shows only while this matches), and Send carries it so the server can refuse too.
  const audienceKey = [form.audience, form.city ?? ""].join("|")
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null)
  const confirming = step === "confirm" && count != null && confirmedKey === audienceKey
  // "Now" is checked when the confirm step opens; "later" whenever the time changes.
  const [nowQuiet, setNowQuiet] = useState(false)
  const laterAt = new Date(at)
  const quiet = when === "now" ? nowQuiet : !Number.isNaN(laterAt.getTime()) && inQuietHours(laterAt)

  async function test() {
    setError(null)
    setTested(null)
    const p = { ...problems }
    delete p.audience
    if (Object.keys(p).length) return onProblems(p)
    setBusy("test")
    try {
      if (!(await flush())) return
      const r = await testCampaign(id, testKey.current)
      testKey.current = actionKey()
      if (!r.devices) setTested("No phone is signed in to the Yard app with your account. Sign in to the app with the same login, allow notifications, then send the test again. Nothing was sent to shoppers.")
      else if (!r.delivered) setTested(`Your ${r.devices === 1 ? "phone is" : `${r.devices} phones are`} registered, but this server has no push sender set up, so nothing left.`)
      else toast.success(r.created ? `Test pushed to your ${r.devices === 1 ? "phone" : `${r.devices} phones`}` : "That test already went out", { description: r.created ? "Marked [Test]. It skips the daily cap and quiet hours, and no shopper gets it." : "Change something to send another." })
    } catch (e) {
      const f = fieldErrors(e)
      if (Object.keys(f).length) onProblems(f)
      else setError(errorMessage(e, "The test couldn't be sent. Try again."))
    } finally {
      setBusy(null)
    }
  }

  async function review() {
    setError(null)
    if (missing.length) return onProblems(problems)
    setBusy("count")
    try {
      if (!(await flush())) return
      const r = await campaignAudienceCount({ audience: form.audience, city: form.city })
      setCount(r.count)
      setConfirmedKey(audienceKey)
      setMinAt(toLocalInput(new Date(Date.now() + CAMPAIGN_MIN_LEAD_MS)))
      setNowQuiet(inQuietHours(new Date()))
      setStep("confirm")
      sendKey.current = actionKey()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  async function send() {
    if (count == null || !confirming) return
    setBusy("send")
    setError(null)
    try {
      if (!(await flush())) return
      const atIso = when === "later" ? new Date(at).toISOString() : undefined
      if (when === "later" && (!atIso || Date.parse(atIso) - Date.now() < CAMPAIGN_MIN_LEAD_MS - 60_000)) {
        setError("Pick a time at least 5 minutes from now, or send it now.")
        return
      }
      const confirmed = { audience: form.audience, city: form.audience === "city" ? form.city : null }
      const r = await sendCampaign(id, { when, at: atIso, expectedCount: count, confirmed, idempotencyKey: sendKey.current })
      const first = r.campaign.firstSendAt ?? atIso
      toast.success(when === "now" ? `Queued for ${shoppers(r.campaign.counts?.queued ?? count)}` : `Scheduled for ${localTime(first!)}`, {
        description: when === "now" ? (quiet ? `Quiet hours: it starts at ${localTime(first!)}.` : "It goes out with the next 5-minute tick.") : "You can cancel it until then.",
      })
      onSent()
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // The audience moved: show the new number and ask again.
        const r = await campaignAudienceCount({ audience: form.audience, city: form.city }).catch(() => null)
        if (r) setCount(r.count)
        sendKey.current = actionKey()
      }
      const f = fieldErrors(e)
      if (Object.keys(f).length) onProblems(f)
      setError(errorMessage(e, "It couldn't be sent. Try again."))
    } finally {
      setBusy(null)
    }
  }

  async function remove() {
    setBusy("delete")
    try {
      await deleteCampaign(id)
      toast("Draft deleted")
      onDeleted()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(null)
    }
  }

  return (
    <Panel title="3. Send" description="Send yourself a test first. Then check the count and send it now or later.">
      <RulesNote className="mb-3" />
      {missing.length ? (
        <ul className="mb-3 grid gap-1 text-[12.5px] text-ink-2" aria-label="Still to do">
          {missing.map(([k, m]) => (
            <li key={k} className="flex gap-2">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-violet" aria-hidden /> {m}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 flex items-center gap-1.5 text-[12.5px] text-ink-2">
          <CheckCircleIcon className="size-4 text-violet" aria-hidden /> Ready to go.
        </p>
      )}

      {confirming ? (
        <div className="grid gap-3 rounded-[14px] border border-violet/40 bg-purple/[0.08] p-3 sm:p-4" role="group" aria-label="Confirm">
          <p className="font-display text-[1.5rem] leading-tight text-ink">
            This will go to <span className="tabular">{shoppers(count)}</span>.
          </p>
          <p className="text-[12.5px] text-ink-2">
            &ldquo;{form.title}&rdquo;. Anyone who already had a promo today, or {CAMPAIGN_RULES.perWeek} this week, is skipped, so fewer may get it.
          </p>
          <div role="radiogroup" aria-label="When" className="grid gap-2 sm:grid-cols-2">
            <OptionCard on={when === "now"} onClick={() => setWhen("now")} title="Send now" body="Queued at once; it goes out with the next 5-minute tick." />
            <OptionCard on={when === "later"} onClick={() => setWhen("later")} title="Schedule for later" body="Pick a day and time. Cancel any time before." />
          </div>
          {when === "later" ? (
            <div className="grid max-w-xs gap-1.5">
              <Label htmlFor="pc-at" className="text-[12px] text-ink-2">
                Goes out (your time)
              </Label>
              <Input id="pc-at" type="datetime-local" value={at} min={minAt} onChange={(e) => setAt(e.target.value)} className={cn(fieldClass, "[color-scheme:dark]")} />
            </div>
          ) : null}
          {quiet ? (
            <p role="note" className="flex gap-2 text-[12px] text-ink-2">
              <WarningIcon className="mt-0.5 size-4 shrink-0 text-acid" aria-hidden /> That&apos;s inside quiet hours ({CAMPAIGN_RULES.quietStart}:00–0{CAMPAIGN_RULES.quietEnd}:00 Lagos), so it waits until 0{CAMPAIGN_RULES.quietEnd}:00 Lagos.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
            <Button type="button" size="sm" variant="ghost" className="h-10 sm:h-9" disabled={busy === "send"} onClick={() => setStep("idle")}>
              Back
            </Button>
            <Button type="button" size="sm" variant="primary" className="h-10 sm:h-9" loading={busy === "send"} disabled={count === 0} onClick={() => void send()}>
              {when === "now" ? <PaperPlaneTiltIcon /> : <CalendarBlankIcon />} {when === "now" ? `Send to ${shoppers(count)}` : "Schedule it"}
            </Button>
          </div>
          {count === 0 ? <p className="text-[12px] text-ink-3">Nobody to send to yet.</p> : null}
        </div>
      ) : (
        <>
          {error ? (
            <p role="alert" className="mb-2 text-xs text-danger">
              {error}
            </p>
          ) : null}
          {tested ? (
            <p role="status" className="mb-2 text-[12px] text-ink-2">
              {tested}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" size="sm" variant="ghost" className="h-10 sm:h-9" loading={busy === "delete"} disabled={!!busy} onClick={() => void remove()}>
              <TrashIcon /> Delete draft
            </Button>
            <div className="flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
              <Button type="button" size="sm" variant="secondary" className="h-10 sm:h-9" loading={busy === "test"} disabled={!!busy} onClick={() => void test()}>
                <PaperPlaneTiltIcon /> Send me a test
              </Button>
              <Button type="button" size="sm" variant="primary" className="h-10 sm:h-9" loading={busy === "count"} disabled={!!busy} onClick={() => void review()}>
                Review and send
              </Button>
            </div>
          </div>
        </>
      )}
    </Panel>
  )
}
