"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { ThumbsDownIcon, ThumbsUpIcon } from "@phosphor-icons/react"
import type { ActivitySentKind } from "@/lib/activity"
import { api } from "@/lib/api/client"
import { activitySettings, type ActivitySettings } from "@/lib/api/contracts/activity"
import { errorMessage } from "@/lib/api/errors"
import { ensureServerSession, getServerSessionState, useServerSession } from "@/lib/session/use-server-session"

type Said = "more" | "less" | "off"

/** 40px targets that keep the line's height, as the breadcrumb and "View cart" do. */
const action = "-my-2 inline-flex min-h-10 items-center gap-2 rounded-md text-sm text-ink-2 transition-colors duration-150 hover:text-ink disabled:opacity-60"

/**
 * "More like this" and "Not for me" under a piece's details. The line becomes the answer, with
 * Undo where there is something to undo. A shopper who switched Personal picks off is told so
 * instead: nothing would be kept. Nor is anything kept for the piece's own brand or an admin, so
 * they aren't asked.
 */
export function PieceOpinion({ productId, brandId }: { productId: string; brandId: string }) {
  const theirs = useServerSession((s) => !!s.admin || s.brand?.brand.id === brandId || !!s.shopper?.brands?.some((b) => b.id === brandId))
  const [said, setSaid] = useState<Said | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const line = useRef<HTMLDivElement>(null)

  // The button pressed is gone, so focus stays with the line that answers it.
  const shown = useRef<Said | null>(null)
  useEffect(() => {
    if (shown.current !== said) line.current?.focus({ preventScroll: true })
    shown.current = said
  }, [said])

  async function say(kind: Extract<ActivitySentKind, "more_like_this" | "not_for_me" | "undo_not_for_me">, next: Said | null) {
    if (pending) return
    setPending(true)
    setError(null)
    try {
      await ensureServerSession()
      if (kind !== "undo_not_for_me" && getServerSessionState().shopper && !(await api<ActivitySettings>("/api/activity/settings", { schema: activitySettings })).personalPicks) return setSaid("off")
      await api("/api/activity", { body: { events: [{ kind, productId, source: "product" }] } })
      setSaid(next)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setPending(false)
    }
  }

  if (theirs) return null
  return (
    <div ref={line} tabIndex={-1} className="mt-6 outline-none">
      <div aria-live="polite" className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-ink-2">
        {said === "more" ? (
          <p>Thanks. We&apos;ll show you more like this.</p>
        ) : said === "less" ? (
          <p>
            Thanks. We&apos;ll show you less like this.{" "}
            <button type="button" disabled={pending} onClick={() => void say("undo_not_for_me", null)} className="-my-3 ml-1 inline-flex min-h-10 items-center text-violet underline-offset-4 hover:underline">
              Undo
            </button>
          </p>
        ) : said === "off" ? (
          <p>
            Personal picks is off.{" "}
            <Link href="/you/settings#set-interests" className="text-violet underline-offset-4 hover:underline">
              Turn it on in Settings
            </Link>
          </p>
        ) : (
          <>
            <button type="button" disabled={pending} onClick={() => void say("more_like_this", "more")} className={action}>
              <ThumbsUpIcon className="size-4" aria-hidden /> More like this
            </button>
            <button type="button" disabled={pending} onClick={() => void say("not_for_me", "less")} className={action}>
              <ThumbsDownIcon className="size-4" aria-hidden /> Not for me
            </button>
          </>
        )}
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
