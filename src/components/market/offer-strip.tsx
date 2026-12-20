"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import Link from "next/link"
import { ArrowRightIcon, XIcon } from "@phosphor-icons/react"
import { useHydrated } from "@/hooks/use-hydrated"
import { sellsOnYard, showsTo, type PublicAnnouncement } from "@/lib/announcement"
import { api } from "@/lib/api/client"
import { announcementResponse, type AnnouncementResponse } from "@/lib/api/contracts/announcement"
import { useApi } from "@/lib/api/use-api"
import { useServerSession } from "@/lib/session/use-server-session"
import { cn } from "@/lib/utils"

/**
 * The offer strip (docs/APP.md › Offer strip): one acid line at the very top of the marketplace
 * that tells people about a current offer, with a link and a dismiss button. The shell renders it
 * where the route has room (focused-chrome.tsx › OfferChrome). The browser reads it from the public
 * GET /api/announcement, the route the apps read (from its HTTP cache while the 60 s last), so the
 * shell stays static (routes with `ensureStatic` prerender through it) and the strip lands in room
 * the shell keeps for it (OfferStripReserve), without moving the page.
 *
 * In the page's flow, above the fixed header, so it scrolls away with the page and never covers
 * anything: while it is in view the header sits under it (`--offer-top`, the strip's height minus
 * the scroll, read by MarketHeader and DemoAuthBanner; globals.css sets the first value before any
 * script runs) and once it has scrolled off the header is back at the top.
 *
 * Hidden when the shopper dismissed this id (localStorage, so a new version shows again), and for a
 * non_sellers strip when the signed-in person owns or runs a brand (the server session; remembered
 * in localStorage). What this browser was last served is remembered too, so the next full load's
 * pre-paint script (as SidebarPrePaint does) keeps no room for a strip it won't show. Also hidden
 * once its end time passes while the page is open.
 */

export const OFFER_DISMISSED_KEY = "yard:offer-strip:dismissed"
export const OFFER_SELLER_KEY = "yard:offer-strip:seller"
/** The strip this browser was last served ("<id> <audience>"), or "none": what the shell reserves room for. */
export const OFFER_LAST_KEY = "yard:offer-strip:last"
const CHANGED = "yard:offer-strip"

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
  try {
    if (value == null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    // Storage unavailable (private mode): the choice lasts for this page only.
  }
  window.dispatchEvent(new Event(CHANGED))
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange)
  window.addEventListener(CHANGED, onChange)
  return () => {
    window.removeEventListener("storage", onChange)
    window.removeEventListener(CHANGED, onChange)
  }
}

/** A localStorage value; null on the server and during hydration, so the first render matches the server HTML. */
function useStored(key: string) {
  return useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  )
}

/** True once `endsAt` has passed (checked after hydration, then at that moment). */
function useEnded(endsAt: string | null) {
  const [ended, setEnded] = useState(false)
  useEffect(() => {
    if (!endsAt) return
    const left = Date.parse(endsAt) - Date.now()
    if (!(left > 0)) {
      const t = window.setTimeout(() => setEnded(true), 0)
      return () => window.clearTimeout(t)
    }
    // Past ~24.8 days setTimeout fires at once; the next full load decides instead.
    if (left > 2 ** 31 - 1) return
    const t = window.setTimeout(() => setEnded(true), left)
    return () => window.clearTimeout(t)
  }, [endsAt])
  return ended
}

/**
 * Before the first paint: hides the shell's reserved room when this browser knows no strip will
 * show: the last load had none, or the last strip it was served is the one it dismissed, or one
 * for people who don't sell yet and this browser belongs to a seller.
 */
function reservePrePaint() {
  const s = JSON.stringify
  return `(function(){try{var l=localStorage,v=(l.getItem(${s(OFFER_LAST_KEY)})||"").split(" ");if(v[0]==="none"||(v[0]&&v[0]===l.getItem(${s(OFFER_DISMISSED_KEY)}))||(v[1]==="non_sellers"&&l.getItem(${s(OFFER_SELLER_KEY)})==="1"))document.documentElement.setAttribute("data-offer-hidden","")}catch(e){}})()`.replace(/</g, "\\u003c")
}

/**
 * The room the shell keeps for the strip until the browser has read it (the server's HTML has this,
 * never the strip), so it lands without pushing the page down. The same acid line, empty. A browser
 * that knows there is nothing to show hides it before the first paint.
 */
function OfferStripReserve() {
  const hydrated = useHydrated()
  return (
    <>
      {hydrated ? null : <script dangerouslySetInnerHTML={{ __html: reservePrePaint() }} />}
      <div aria-hidden data-offer-reserve="" className="bg-acid pt-[env(safe-area-inset-top)] print:hidden">
        <div className="h-9" />
      </div>
    </>
  )
}

/** No strip is live: the next load reserves no room. */
function OfferStripNone() {
  useEffect(() => {
    if (read(OFFER_LAST_KEY) !== "none") write(OFFER_LAST_KEY, "none")
  }, [])
  return null
}

const OFFER_ROUTE = "/api/announcement"

/**
 * The public route, from the browser's HTTP cache while its max-age lasts (`cache: "default"`).
 * Read leniently, as the contract asks of every client: fields it doesn't know are dropped, and a
 * body that doesn't match is no strip. A failed request is no strip too (MarketOfferStrip).
 */
async function getOffer(path: string): Promise<AnnouncementResponse> {
  const parsed = announcementResponse.safeParse(await api<unknown>(path, { cache: "default" }))
  return parsed.success ? parsed.data : { announcement: null }
}

/**
 * The marketplace shell's strip (in OfferChrome): the reserved room until the read answers, then the
 * strip, or nothing. Read once per full load (the shell stays mounted across navigations).
 */
export function MarketOfferStrip() {
  const { data, error } = useApi(OFFER_ROUTE, getOffer, { revalidateOnFocus: false })
  // The strip is the same for everyone, so it stays up through a sign-in or sign-out (resetApiCache
  // drops every answer) instead of blanking while the read runs again.
  const [kept, setKept] = useState<AnnouncementResponse | undefined>(undefined)
  if (data !== undefined && data !== kept) setKept(data)
  const shown = data ?? kept
  if (shown === undefined) return error === undefined ? <OfferStripReserve /> : null
  if (!shown.announcement) return <OfferStripNone />
  return <OfferStrip key={shown.announcement.id} announcement={shown.announcement} />
}

/** The strip, once read. */
function OfferStrip({ announcement: a }: { announcement: PublicAnnouncement }) {
  const hydrated = useHydrated()
  const dismissedId = useStored(OFFER_DISMISSED_KEY)
  const storedSeller = useStored(OFFER_SELLER_KEY) === "1"
  // Known once /api/session answers; until then the last answer this browser saw.
  const sessionSeller = useServerSession((s) => (s.status === "ready" ? sellsOnYard(s) : null))
  // Not before hydration: the first render must match the server's HTML.
  const seller = hydrated ? (sessionSeller ?? (storedSeller ? true : null)) : null
  const ended = useEnded(a.endsAt)
  const [closed, setClosed] = useState(false)
  const hidden = closed || dismissedId === a.id || ended || !showsTo(a.audience, seller)
  const stripRef = useRef<HTMLElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)

  // Remember what this browser was served, for the next load's reserve.
  const last = `${a.id} ${a.audience}`
  useEffect(() => {
    if (read(OFFER_LAST_KEY) !== last) write(OFFER_LAST_KEY, last)
  }, [last])

  // Remember whether this browser belongs to a seller, for the next load's pre-paint check.
  useEffect(() => {
    if (sessionSeller == null) return
    if ((read(OFFER_SELLER_KEY) === "1") !== sessionSeller) write(OFFER_SELLER_KEY, sessionSeller ? "1" : null)
  }, [sessionSeller])

  // The reserve's pre-paint script may have hidden the room on a guess (no strip, a dismissed id,
  // or a seller last time): the stored values and the session decide now. Never during hydration,
  // which sees the server's "nothing stored" and would show a dismissed strip for a frame.
  useEffect(() => {
    if (hydrated && !hidden) document.documentElement.removeAttribute("data-offer-hidden")
  }, [hydrated, hidden])

  // The header sits under the strip until it has scrolled away. Written straight from the scroll
  // event (once a frame), and only while the value changes: past the strip it stays 0.
  useLayoutEffect(() => {
    if (hidden) return
    const strip = stripRef.current
    const row = rowRef.current
    const root = strip?.parentElement
    if (!strip || !row || !root) return
    let last = ""
    const update = () => {
      // Hidden by the pre-paint guess (display: none): leave the stylesheet's value.
      const h = row.offsetHeight
      const value = h ? `${Math.max(0, Math.round(h - Math.max(0, window.scrollY)))}px` : ""
      if (value === last) return
      last = value
      if (value) root.style.setProperty("--offer-top", value)
      else root.style.removeProperty("--offer-top")
    }
    update()
    window.addEventListener("scroll", update, { passive: true })
    window.addEventListener("resize", update)
    return () => {
      window.removeEventListener("scroll", update)
      window.removeEventListener("resize", update)
      root.style.removeProperty("--offer-top")
    }
  }, [hidden])

  const dismiss = useCallback(() => {
    setClosed(true)
    write(OFFER_DISMISSED_KEY, a.id)
  }, [a.id])

  if (hidden) return null
  return <OfferStripBar ref={stripRef} rowRef={rowRef} announcement={a} onDismiss={dismiss} />
}

/**
 * The strip itself: the shell's, and the admin editor's live preview (`preview`: the link and the
 * dismiss button are drawn but do nothing). One line at every width: the message gives way (an
 * ellipsis) before the link does, and the link's words only once the message is gone, so even the
 * longest link words never run under the dismiss button. Its gutter is the header's (gutter-safe,
 * 2rem from 48rem), and it lays out by its own width (container queries at the sm and md widths),
 * so the editor's phone-width preview truncates as a phone does.
 */
export function OfferStripBar({
  announcement: a,
  onDismiss,
  preview = false,
  ref,
  rowRef,
  className,
}: {
  announcement: Pick<PublicAnnouncement, "message" | "linkLabel" | "linkPath">
  onDismiss?: () => void
  preview?: boolean
  ref?: React.Ref<HTMLElement>
  rowRef?: React.Ref<HTMLDivElement>
  className?: string
}) {
  const link = a.linkLabel && a.linkPath ? { label: a.linkLabel, path: a.linkPath } : null
  const linkClass = "inline-flex min-w-0 items-center gap-1 rounded-sm font-semibold underline decoration-obsidian/40 underline-offset-[3px] transition-colors hover:decoration-obsidian focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet"
  return (
    // data-nosnippet: the same promo line opens every marketplace page, so search engines never quote it as a page's snippet.
    <section ref={ref} role={preview ? undefined : "status"} aria-label={preview ? undefined : "Offer"} data-offer-strip={preview ? undefined : ""} data-nosnippet={preview ? undefined : ""} className={cn("@container bg-acid text-obsidian", !preview && "pt-[env(safe-area-inset-top)] print:hidden", className)}>
      <div ref={rowRef} className="gutter-safe mx-auto flex h-9 max-w-page items-center gap-2 @min-[48rem]:[--gutter:2rem]">
        {/* Balances the dismiss button, so the line sits in the middle from 40rem wide. */}
        <span aria-hidden className="hidden size-9 shrink-0 @min-[40rem]:block" />
        <p className="flex min-w-0 flex-1 items-center gap-2 text-[12.5px] leading-snug @min-[40rem]:justify-center">
          {/* Takes only the room the link leaves (a zero basis, up to its own width, so a short line
              still centres): the link keeps its words whole and only gives way once this is gone. */}
          <span className="max-w-max min-w-0 flex-1 truncate font-medium" title={a.message}>
            {a.message}
          </span>
          {link ? (
            preview ? (
              <span className={linkClass}>
                <span className="truncate">{link.label}</span>
                <ArrowRightIcon aria-hidden weight="bold" className="size-3.5 shrink-0" />
              </span>
            ) : (
              <Link href={link.path} className={linkClass}>
                <span className="truncate">{link.label}</span>
                <ArrowRightIcon aria-hidden weight="bold" className="size-3.5 shrink-0" />
              </Link>
            )
          ) : null}
        </p>
        {preview ? (
          <span aria-hidden className="-mr-2 inline-flex size-9 shrink-0 items-center justify-center">
            <XIcon className="size-4" />
          </span>
        ) : (
          <button type="button" onClick={onDismiss} aria-label="Dismiss offer" className="-mr-2 inline-flex size-9 shrink-0 items-center justify-center rounded-full outline-none hover:bg-obsidian/10 focus-visible:ring-2 focus-visible:ring-violet">
            <XIcon className="size-4" aria-hidden />
          </button>
        )}
      </div>
    </section>
  )
}
