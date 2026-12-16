"use client"

import Link from "next/link"
import { useState } from "react"
import { toast } from "sonner"
import { ArrowSquareOutIcon, PlugsConnectedIcon } from "@phosphor-icons/react"
import { EmptyState } from "@/components/dashboard/empty-state"
import { AdminPageHead } from "@/components/admin/marketplace/page-head"
import { formatDateTime } from "@/components/admin/marketplace/format"
import { CopyValue } from "@/components/admin/marketplace/bits"
import { Panel, PanelError, PanelSkeleton } from "@/components/admin/ui/panel"
import { actionError, ActionErrorNote, ReauthCodeField, useReauth, type ActionError } from "@/components/admin/finance/reauth"
import { Button } from "@/components/ui/button"
import { useHydrated } from "@/hooks/use-hydrated"
import { useNow } from "@/hooks/use-now"
import { useSearchParam } from "@/hooks/use-search-param"
import { errorMessage } from "@/lib/api/errors"
import { decideMcpConsent, disconnectMcp, getMcpConnections, getMcpConsent, MCP_CONNECTIONS_KEY, mcpConsentKey, type McpConnectionDto } from "@/lib/api/mcp"
import { useApi } from "@/lib/api/use-api"
import { adminRoles } from "@/lib/data/admin"
import type { AdminRole } from "@/lib/permissions"
import { relTime } from "../format"

/**
 * Admin › AI connections (/admin/connect). With ?request= (an AI app's sign-in sends the admin here):
 * who is asking, as whom, and what it may do, with Allow and Deny. Allow asks for the
 * authenticator code (the server's 403 reauth, as refunds do), then hands back to the app. Without
 * a request: how to add Yard in each app (the address to copy, each app's steps, Cursor's install
 * link), then the admin's own AI connections, each with Disconnect. Read-only access only.
 */
export function ConnectView() {
  const request = useSearchParam("request")
  return (
    <div className="@container grid gap-3">
      <AdminPageHead live title="AI connections" description="Claude, ChatGPT or Cursor can read the Control Center as you: orders, brands, payouts and the support queue. They can't change anything." />
      {request ? <ConsentPanel request={request} /> : <AddAppPanel />}
      <ConnectionsPanel />
    </div>
  )
}

const roleName = (role: string) => adminRoles[role as AdminRole]?.name ?? role

function ConsentPanel({ request }: { request: string }) {
  const q = useApi(mcpConsentKey(request), () => getMcpConsent(request), { revalidateOnFocus: false })
  const reauth = useReauth()
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null)
  const [error, setError] = useState<ActionError | null>(null)
  const d = q.data

  async function decide(decision: "allow" | "deny") {
    if (busy) return
    setBusy(decision); setError(null)
    try {
      if (decision === "allow" && !(await reauth.verify())) return setBusy(null)
      const { redirectTo } = await decideMcpConsent({ request, decision })
      // Back to the app, which finishes the sign-in. The button keeps spinning until the page goes.
      window.location.assign(redirectTo)
    } catch (cause) {
      setBusy(null)
      if (decision === "allow" && reauth.catches(cause)) return
      setError(actionError(cause, decision === "allow" ? `${d?.client.name ?? "The app"} couldn't be connected.` : "The request couldn't be declined."))
    }
  }

  if (q.error) return <PanelError message={errorMessage(q.error, "This connection request couldn't be loaded.")} />
  if (!d) return <PanelSkeleton className="h-64" />

  return (
    <Panel title={`${d.client.name} wants to read Yard as you`} description={`Signed in as ${d.admin.name}, ${roleName(d.admin.role)}.`} className="rounded-[20px]">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void decide("allow")
        }}
      >
        <p className="text-sm text-ink" role="note">
          Allow this only if you started it yourself, just now, from your own {d.client.name}. Yard can tell which app the sign-in goes back to, not whose account is in it, so anyone can send you a link like this one.
        </p>
        <ul className="grid gap-2 text-sm text-ink-2">
          <li>It can read what your role can see: orders, disputes, delivery issues, brands, the support queue and, for finance roles, payouts and balances.</li>
          <li>It can&apos;t refund, pay out, approve, restrict or change anything.</li>
          <li>Shopper phone numbers and street addresses stay hidden unless a question asks for them. Every lookup is in the audit log.</li>
          <li>The connection lasts 30 days. You can disconnect it here at any time.</li>
        </ul>
        <p className="text-xs text-ink-3">After you choose, you go back to {d.client.redirectHost}. This request ends {formatDateTime(d.expiresAt)}.</p>
        {d.demoBlocked ? (
          <p className="text-sm text-ink-2" role="status">
            Demo admin accounts can&apos;t connect AI apps. Sign in with your own admin account.
          </p>
        ) : null}
        <ReauthCodeField reauth={reauth} id="mcp-consent-code" className="max-w-xs" />
        <ActionErrorNote error={error} onReload={() => void q.revalidate()} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" loading={busy === "allow"} disabled={d.demoBlocked || reauth.waiting || busy === "deny"}>
            {reauth.required ? "Confirm and allow" : "Allow"}
          </Button>
          <Button type="button" variant="secondary" loading={busy === "deny"} disabled={busy === "allow"} onClick={() => void decide("deny")}>
            Deny
          </Button>
        </div>
      </form>
    </Panel>
  )
}

/**
 * Cursor's MCP install link: the server config ({ url }) as base64 JSON, then URL-encoded. Claude
 * and ChatGPT have no such link; there the admin pastes the address in the app's own settings.
 */
const cursorInstallLink = (url: string) =>
  `cursor://anysphere.cursor-deeplink/mcp/install?name=Yard&config=${encodeURIComponent(btoa(JSON.stringify({ url })))}`

/** How to add Yard in each AI app. Each app's own settings hold the connector, so this gives the address and the steps. */
function AddAppPanel() {
  const hydrated = useHydrated()
  const url = hydrated ? `${window.location.origin}/api/mcp` : null
  const buttonClass = "h-10 sm:h-9"
  return (
    <Panel title="Connect an AI app" description="Add Yard as a connector in the app, then sign in here when it sends you back. Each app keeps its connectors in its own settings." className="rounded-[20px]">
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-soft p-3">
          <span className="text-[11px] text-ink-3">Yard&apos;s connector address</span>
          {url ? <CopyValue value={url} label="Copy connector address" className="min-w-0 text-sm text-ink" /> : <PanelSkeleton className="h-6 w-56" />}
        </div>
        <ul className="grid gap-2">
          <li className="grid gap-2 rounded-md border border-line-soft p-3">
            <span className="text-sm text-ink">Claude</span>
            <span className="text-sm text-ink-2">In Customize › Connectors, choose Add custom connector, paste the address and press Add. Then press Connect and allow it here.</span>
            <span>
              <Button asChild size="sm" variant="secondary" className={buttonClass}>
                <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener">
                  <ArrowSquareOutIcon aria-hidden /> Open Claude&apos;s connectors
                </a>
              </Button>
            </span>
          </li>
          <li className="grid gap-2 rounded-md border border-line-soft p-3">
            <span className="text-sm text-ink">ChatGPT</span>
            <span className="text-sm text-ink-2">In Plugins, press + and choose Add custom MCP server. Name it Yard, paste the address, pick OAuth, confirm the warning and press Create as a plugin. Then install it and allow it here.</span>
          </li>
          <li className="grid gap-2 rounded-md border border-line-soft p-3">
            <span className="text-sm text-ink">Cursor</span>
            <span className="text-sm text-ink-2">Opens Cursor on this computer with Yard filled in. Install it, then sign in when Cursor asks and allow it here.</span>
            <span>
              {url ? (
                <Button asChild size="sm" variant="secondary" className={buttonClass}>
                  <a href={cursorInstallLink(url)}>
                    <PlugsConnectedIcon aria-hidden /> Add to Cursor
                  </a>
                </Button>
              ) : (
                <Button size="sm" variant="secondary" className={buttonClass} disabled>
                  <PlugsConnectedIcon aria-hidden /> Add to Cursor
                </Button>
              )}
            </span>
          </li>
        </ul>
      </div>
    </Panel>
  )
}

function ConnectionsPanel() {
  const q = useApi(MCP_CONNECTIONS_KEY, () => getMcpConnections())
  const now = useNow(60_000)
  const [busy, setBusy] = useState<string | null>(null)
  const list = q.data?.connections

  async function disconnect(c: McpConnectionDto) {
    if (busy) return
    setBusy(c.id)
    try {
      await disconnectMcp(c.id)
      q.mutate({ connections: (list ?? []).filter((x) => x.id !== c.id) })
      toast.success(`${c.clientName} disconnected`, { description: `It can't read the Control Center any more. Connect again from ${c.clientName} when you need it.` })
    } catch (cause) {
      toast.error("Couldn't disconnect", { description: errorMessage(cause, "Try again in a moment.") })
    } finally {
      setBusy(null)
    }
  }

  return (
    <Panel title="Your AI connections" description="Each one reads the Control Center as you, with your role. Disconnecting ends it at once." className="rounded-[20px]">
      {q.error ? (
        <PanelError message={errorMessage(q.error, "Your connections couldn't be loaded.")} onRetry={() => void q.revalidate()} />
      ) : !list ? (
        <PanelSkeleton className="h-24" />
      ) : !list.length ? (
        <EmptyState
          icon={PlugsConnectedIcon}
          title="No AI connections"
          body="Add Yard in Claude, ChatGPT or Cursor with the steps above. Once you allow it here, it shows in this list."
          action={
            <Button asChild variant="secondary">
              <Link href="/admin">Back to the overview</Link>
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-2">
          {list.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-line-soft p-3">
              <span className="min-w-0">
                <span className="block truncate text-sm text-ink">{c.clientName}</span>
                <span className="block text-[11px] text-ink-3">
                  Connected {formatDateTime(c.createdAt)} · {c.lastUsedAt ? `Last used ${relTime(c.lastUsedAt, now).toLowerCase()}` : "Not used yet"} · Ends {formatDateTime(c.expiresAt)}
                </span>
              </span>
              <Button size="sm" variant="destructive" className="h-10 sm:h-8" loading={busy === c.id} disabled={!!busy && busy !== c.id} onClick={() => void disconnect(c)} aria-label={`Disconnect ${c.clientName}`}>
                Disconnect
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
