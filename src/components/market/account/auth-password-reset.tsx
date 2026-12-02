"use client"

import { useState } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { Bone } from "@/components/feedback/skeletons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { api, ApiError } from "@/lib/api/client"
import { errorMessage, fieldErrors } from "@/lib/api/errors"
import { useApi } from "@/lib/api/use-api"
import { durationWords, type ResetLinkStatusDto } from "@/lib/sign-in-help"

/**
 * /auth/reset?token=…: choose a new password from a reset link. The page asks first whether the
 * link still works (POST /api/auth/password/reset/status), so an expired or used link opens on
 * "Send me a new link" (one tap, to the address the link went to, under Forgot password's limits)
 * instead of a form that can't work. The lifetime shown is the server's (YARD_RESET_LINK_MINUTES).
 */

type Status = ResetLinkStatusDto | { state: "loading" } | { state: "error"; message: string }

export function AuthPasswordReset() {
  const params = useSearchParams()
  const token = params.get("token") ?? ""
  const q = useApi<ResetLinkStatusDto>(token ? `auth:reset-status:${token}` : null, () => api<ResetLinkStatusDto>("/api/auth/password/reset/status", { body: { token } }), { revalidateOnFocus: false })
  // A malformed link (the token's field error) reads as "not valid"; anything else can be retried.
  const status: Status = !token
    ? { state: "invalid", email: null, ttlMinutes: 0 }
    : q.data
      ? q.data
      : q.error
        ? fieldErrors(q.error).token
          ? { state: "invalid", email: null, ttlMinutes: 0 }
          : { state: "error", message: errorMessage(q.error, "Couldn't check this link. Check your connection and try again.") }
        : { state: "loading" }
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [complete, setComplete] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (password.length < 10) {
      setError("Use at least 10 characters for your new password.")
      return
    }
    if (password !== confirm) {
      setError("Those passwords don’t match.")
      return
    }
    setBusy(true)
    setError(null)
    setPasswordError(null)
    try {
      await api<{ ok: true }>("/api/auth/password/reset", { body: { token, password } })
      setComplete(true)
    } catch (cause) {
      const fields = fieldErrors(cause)
      if (fields.password) setPasswordError(fields.password)
      else if (fields.token) {
        // It ran out (or was replaced) while the page was open: offer a new one.
        await q.revalidate()
        return
      } else setError(cause instanceof ApiError ? cause.message : "This reset link could not be used. Request a new one and try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <h1 className="font-display text-display-lg text-ink">{status.state === "expired" ? "This link has expired" : status.state === "used" ? "This link was already used" : "Reset your password"}</h1>
      {complete ? (
        <div className="mt-6 max-w-lg">
          <p role="status" className="text-sm leading-relaxed text-ink-2">Your password has been updated. Sign in with the new password.</p>
          <Button asChild variant="primary" className="mt-6"><Link href="/sign-in">Sign in</Link></Button>
        </div>
      ) : status.state === "loading" ? (
        <div role="status" aria-label="Checking your reset link" className="mt-6 grid max-w-md gap-4">
          <Bone className="h-4 w-64" />
          <Bone className="h-10 w-full" />
          <Bone className="h-10 w-full" />
        </div>
      ) : status.state === "error" ? (
        <div className="mt-6 grid max-w-md gap-4">
          <p role="alert" className="text-sm text-danger">{status.message}</p>
          <Button type="button" variant="secondary" className="w-fit" onClick={() => void q.revalidate()}>Try again</Button>
        </div>
      ) : status.state === "ok" ? (
        <form onSubmit={submit} className="mt-6 grid max-w-md gap-4">
          <p className="text-sm text-ink-2">Choose a new password for your Yard account. This link works once{status.ttlMinutes ? `, for ${durationWords(status.ttlMinutes)} after it was sent` : ""}.</p>
          <div className="grid gap-1.5">
            <Label htmlFor="new-password">New password</Label>
            <Input id="new-password" type="password" autoComplete="new-password" minLength={10} required value={password} onChange={(event) => { setPassword(event.target.value); setPasswordError(null) }} aria-invalid={!!passwordError} aria-describedby={passwordError ? "new-password-error" : undefined} />
            {passwordError ? <p id="new-password-error" className="text-xs text-danger">{passwordError}</p> : null}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="confirm-password">Confirm password</Label>
            <Input id="confirm-password" type="password" autoComplete="new-password" minLength={10} required value={confirm} onChange={(event) => setConfirm(event.target.value)} />
          </div>
          {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
          <Button type="submit" variant="primary" loading={busy} disabled={busy}>Update password</Button>
        </form>
      ) : (
        <NewLink token={token} status={status} />
      )}
    </>
  )
}

/** An expired, used or unknown link: "Send me a new link" when Yard knows where it went, else Forgot password on the sign-in page. */
function NewLink({ token, status }: { token: string; status: ResetLinkStatusDto }) {
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<{ to: string; ttlMinutes: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const known = status.state !== "invalid" && !!status.email
  const lifetime = status.ttlMinutes ? durationWords(status.ttlMinutes) : null

  async function resend() {
    setBusy(true)
    setError(null)
    try {
      const r = await api<{ ok: true; to: string; ttlMinutes: number }>("/api/auth/password/reset/resend", { body: { token } })
      setSent({ to: r.to, ttlMinutes: r.ttlMinutes })
    } catch (cause) {
      setError(errorMessage(cause, "Couldn't send a new link. Try again in a minute."))
    } finally {
      setBusy(false)
    }
  }

  const why =
    status.state === "expired"
      ? `Reset links work for ${lifetime ?? "a short while"} and only once, to keep your account safe. No problem: we'll send you a fresh one.`
      : status.state === "used"
        ? "Each reset link works once, and a newer link replaces an older one. If you still need to change your password, we'll send you a fresh link."
        : "This reset link isn't complete or isn't valid any more. Open the latest link from your email, or ask for a new one from Sign in › Forgot password."

  if (sent) {
    return (
      <div className="mt-6 grid max-w-lg gap-4">
        <p role="status" className="text-sm leading-relaxed text-ink-2">
          Check your inbox. If {sent.to} still has a Yard account, a new reset link is on its way. It works once, for {durationWords(sent.ttlMinutes)}.
        </p>
        <p className="text-xs text-ink-3">Nothing after a few minutes? Check spam, or ask again from Sign in › Forgot password.</p>
      </div>
    )
  }
  return (
    <div className="mt-6 grid max-w-lg gap-4">
      <p className="text-sm leading-relaxed text-ink-2">{why}</p>
      {known ? (
        <>
          <p className="text-sm text-ink">We&apos;ll send it to {status.email}.</p>
          {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
          <Button type="button" variant="primary" className="w-full sm:w-fit" loading={busy} disabled={busy} onClick={() => void resend()}>
            Send me a new link
          </Button>
        </>
      ) : (
        <Button asChild variant="primary" className="w-full sm:w-fit">
          <Link href="/sign-in">Go to sign in</Link>
        </Button>
      )}
    </div>
  )
}
