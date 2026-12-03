"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { UserSwitchIcon } from "@phosphor-icons/react"
import { YardLogo } from "@/components/brand/yard-logo"
import { Bone } from "@/components/feedback/skeletons"
import { DemoAccountPicker } from "@/components/session/demo-account-picker"
import { ServerActorSignIn } from "@/components/session/server-actor-sign-in"
import { Button } from "@/components/ui/button"
import { useAsyncAction } from "@/hooks/use-async-action"
import { api } from "@/lib/api/client"
import { ADMIN_APP_COMPLETE_PATH, isAdminAppReturnPath } from "@/lib/auth/admin-app"
import type { DemoSignInResult } from "@/lib/api/contracts/session"
import { afterIdentityChange } from "@/lib/session/identity"
import { refreshServerSession, useServerSession } from "@/lib/session/use-server-session"
import { safeAdminNext } from "./next-path"
import { adminSignInView } from "./sign-in-view"

/** Full width on phones and free to wrap, so a long account name never forces a sideways scroll. */
const wrapButton = "h-auto min-h-10 w-full whitespace-normal py-2 text-center"

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main id="main" className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="grid w-full max-w-[420px] gap-6">
        <header className="grid justify-items-center gap-3 text-center">
          <span className="inline-flex size-12 items-center justify-center rounded-[13px] border border-white/12 bg-obsidian">
            <YardLogo decorative className="h-auto w-[36px]" />
          </span>
          <div className="grid justify-items-center gap-1.5">
            <h1 className="text-xl font-medium tracking-tight text-ink">Control Center</h1>
            <span className="rounded-[4px] border border-white/15 px-1.5 py-px text-[11px] leading-snug font-medium text-ink-2">Internal</span>
          </div>
        </header>
        {children}
      </div>
    </main>
  )
}

export function AdminSignInSkeleton() {
  return (
    <Frame>
      <div aria-busy role="status" className="grid gap-3 rounded-lg border border-line-soft bg-card p-5">
        <span className="sr-only">Checking your session</span>
        <Bone className="h-5 w-48" />
        <Bone className="h-10 w-full" />
        <Bone className="h-10 w-full" />
        <Bone className="h-10 w-full" />
      </div>
    </Frame>
  )
}

/**
 * After a sign-in in app hand-off mode: the consent step. "Open the Yard app" is a plain link to
 * app-complete (a full, same-origin navigation to a Route Handler that redirects to the https
 * callback /app/admin/complete), so the tap is the person's yes and the user gesture the browser
 * needs before it hands that verified link to the app: ASWebAuthenticationSession catches it on
 * iOS; on Android, Chrome leaves the Custom Tab for the verified App Link because the app handles
 * the callback but not this page (keep /admin out of the app's link filters). Cancel goes to the
 * Control Center; this browser stays signed in either way.
 */
function OpenAppStep() {
  return (
    <section aria-labelledby="admin-open-app-title" className="grid gap-4 rounded-lg border border-line-soft bg-card p-5">
      <div>
        <h2 id="admin-open-app-title" className="text-base font-medium text-ink">Open Yard Admin on your phone?</h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-2">The Yard app will be signed in to Admin with this account.</p>
      </div>
      <Button asChild variant="primary" className={wrapButton}>
        <a href={ADMIN_APP_COMPLETE_PATH} rel="nofollow">Open the Yard app</a>
      </Button>
      <Button asChild variant="ghost" className={wrapButton}>
        <Link href="/admin" replace>Cancel</Link>
      </Button>
    </section>
  )
}

/**
 * Signs an admin in (password, then authenticator enrol or verify, or a recovery code) and goes
 * to ?next= when it is a Control Center path on this origin, else /admin. Someone already signed
 * in goes straight there. In development (demoAuth.admin) the demo accounts are offered too.
 *
 * App hand-off mode (?next=/api/auth/admin/app-complete, from a native app's app-start): always
 * asks for the password and the authenticator code, even when this browser is already signed in
 * (the new sign-in replaces that session), never forwards on its own, and then asks before opening
 * the app (OpenAppStep). See src/lib/auth/admin-app.ts.
 */
export function AdminSignIn() {
  const router = useRouter()
  const next = safeAdminNext(useSearchParams().get("next"))
  const appMode = isAdminAppReturnPath(next)
  const s = useServerSession()
  const [picker, setPicker] = useState(false)
  // While the recovery codes are on screen the session is already signed in: stay until "Continue".
  const [hold, setHold] = useState(false)
  // App hand-off mode: signed in on this page, now asking before opening the app.
  const [signedInHere, setSignedInHere] = useState(false)
  const leaving = useRef(false)
  const view = adminSignInView({ appMode, status: s.status, signedIn: !!s.admin, hold, signedInHere })

  const go = useCallback(() => {
    if (leaving.current) return
    leaving.current = true
    router.replace(next)
  }, [router, next])

  const onSignedIn = () => {
    if (appMode) setSignedInHere(true)
    else go()
  }

  useEffect(() => {
    if (view === "forward") go()
  }, [view, go])

  const continueAsDemo = useAsyncAction(
    async () => {
      await api<DemoSignInResult>("/api/auth/demo", { body: { actor: "admin", account: "adm_1" } })
      await afterIdentityChange("admin")
    },
    { error: "Couldn't sign in to the demo account. Try again." },
  )

  if (view === "skeleton" || view === "forward") return <AdminSignInSkeleton />

  if (view === "error") {
    return (
      <Frame>
        <div role="alert" className="grid gap-3 rounded-lg border border-line-soft bg-card p-5 text-center">
          <p className="text-base font-medium text-ink">Couldn&apos;t check your session</p>
          <p className="text-sm leading-relaxed text-ink-2">Yard&apos;s server didn&apos;t answer. Check your connection, then try again.</p>
          <Button variant="secondary" className="justify-self-center" onClick={() => void refreshServerSession()}>
            Try again
          </Button>
        </div>
      </Frame>
    )
  }

  if (view === "open_app") {
    return (
      <Frame>
        <OpenAppStep />
      </Frame>
    )
  }

  // Demo sessions can't open Admin in the app: not offered in app hand-off mode.
  const demoOn = !!s.demoAuth?.admin && !appMode
  return (
    <Frame>
      <p className="-mt-2 text-center text-sm leading-relaxed text-ink-2">{appMode ? "Sign in to open Admin in the Yard app." : "Sign in with the account invited to Yard's Control Center."}</p>
      <ServerActorSignIn surface="admin" onSignedIn={onSignedIn} onHold={setHold} />
      {demoOn ? (
        <section aria-labelledby="admin-demo-title" className="grid gap-3 rounded-lg border border-line-soft bg-card p-5">
          <div>
            <h2 id="admin-demo-title" className="text-base font-medium text-ink">Demo accounts</h2>
            <p className="mt-1 text-sm text-ink-2">This build has demo sign-in on: continue without a password.</p>
          </div>
          <Button variant="secondary" className={wrapButton} loading={continueAsDemo.pending} success={continueAsDemo.succeeded} onClick={() => void continueAsDemo.run()}>
            Continue as Kemi Ajayi (demo owner)
          </Button>
          <Button variant="ghost" className={wrapButton} onClick={() => setPicker(true)}>
            <UserSwitchIcon aria-hidden /> Choose another demo account
          </Button>
          <DemoAccountPicker surface="admin" open={picker} onOpenChange={setPicker} />
        </section>
      ) : null}
    </Frame>
  )
}
