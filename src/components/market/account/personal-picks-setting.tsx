"use client"

import { useEffect, useRef, useState } from "react"
import { ArrowCounterClockwiseIcon, CheckIcon } from "@phosphor-icons/react"
import { dropActivity } from "@/components/activity/report-activity"
import { Bone } from "@/components/feedback/skeletons"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { activitySettings, type ActivitySettings } from "@/lib/api/contracts/activity"
import { api } from "@/lib/api/client"
import { errorMessage } from "@/lib/api/errors"
import { useApi } from "@/lib/api/use-api"
import { useServerSession } from "@/lib/session/use-server-session"
import { useSaved } from "@/lib/stores/saved"

const URL = "/api/activity/settings"

/**
 * "Personal picks" (users.personal_picks), saved on Yard's server as it is switched. Off: nothing
 * new is kept and the plain order shows. "Clear my activity" deletes what was kept, after a second
 * press, and this browser's own "Recently viewed" with it; it works with the switch on or off, and
 * leaves saved pieces and follows alone. The question says "from your picks" because Charts keep
 * their own counts of views.
 */
export function PersonalPicksSetting() {
  const signedIn = useServerSession((s) => (s.status === "ready" ? !!s.shopper : null))
  const { data, error, isLoading, mutate, revalidate } = useApi(signedIn ? "activity:settings" : null, () => api<ActivitySettings>(URL, { schema: activitySettings }))
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const clearRef = useRef<HTMLButtonElement>(null)
  const yesRef = useRef<HTMLButtonElement>(null)

  // The two buttons swap places, so focus goes with them.
  const swapped = useRef(false)
  useEffect(() => {
    if (confirming) yesRef.current?.focus()
    else if (swapped.current) clearRef.current?.focus()
    swapped.current = confirming
  }, [confirming])

  async function change(v: boolean) {
    const before = data
    mutate({ personalPicks: v })
    setBusy(true)
    setNote(null)
    try {
      mutate(await api<ActivitySettings>(URL, { method: "PATCH", body: { personalPicks: v }, schema: activitySettings }))
      setNote({ ok: true, text: `Personal picks ${v ? "on" : "off"}. Saved.` })
    } catch (e) {
      if (before) mutate(before)
      setNote({ ok: false, text: errorMessage(e, "That setting wasn’t saved. Try again.") })
    } finally {
      setBusy(false)
    }
  }

  async function clear() {
    setBusy(true)
    setNote(null)
    try {
      dropActivity()
      await api("/api/activity", { method: "DELETE" })
      useSaved.setState({ recentlyViewed: [] })
      setNote({ ok: true, text: "Your activity is cleared." })
      setConfirming(false)
    } catch (e) {
      setNote({ ok: false, text: errorMessage(e, "Your activity wasn’t cleared. Try again.") })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <Label htmlFor="personal-picks" className="text-sm text-ink">
            Personal picks
          </Label>
          <p id="personal-picks-desc" className="mt-1 text-sm text-ink-2">
            Use what I look at and save to choose what I see.
          </p>
        </div>
        {signedIn === null || isLoading ? (
          <Bone className="mt-0.5 h-6 w-11 rounded-full" />
        ) : (
          <Switch id="personal-picks" checked={data?.personalPicks ?? true} disabled={!signedIn || !!error || busy} onCheckedChange={(v) => void change(v)} aria-describedby="personal-picks-desc" className="mt-0.5" />
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {confirming ? (
          <>
            <p id="personal-picks-clear" className="mr-2 text-sm text-ink">
              Clear what you&apos;ve looked at and searched for from your picks? This can&apos;t be undone.
            </p>
            <Button ref={yesRef} size="sm" variant="destructive" loading={busy} aria-describedby="personal-picks-clear" onClick={() => void clear()}>
              Clear
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button
            ref={clearRef}
            size="sm"
            variant="secondary"
            disabled={!signedIn || busy}
            onClick={() => {
              setNote(null)
              setConfirming(true)
            }}
          >
            Clear my activity
          </Button>
        )}
        <div aria-live="polite" className="ml-1">
          {error ? (
            <p className="flex items-center gap-2 text-xs text-ink-2" role="alert">
              Couldn&apos;t load this setting.
              <Button size="sm" variant="ghost" onClick={() => void revalidate()}>
                <ArrowCounterClockwiseIcon /> Retry
              </Button>
            </p>
          ) : note ? (
            <p className={note.ok ? "flex items-center gap-1.5 text-xs text-ink-2" : "text-xs text-danger"} role={note.ok ? undefined : "alert"}>
              {note.ok ? <CheckIcon className="size-3.5 text-violet" aria-hidden /> : null}
              {note.text}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
