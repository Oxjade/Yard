import "server-only"
import { maskAddresses, postmarkProblem, resendProblem, type SendProblem } from "./failure"

/**
 * Email providers behind one interface. EMAIL_PROVIDER = resend | postmark with EMAIL_API_KEY and
 * EMAIL_FROM selects a live provider; without all three the STUB is used, which sends nothing and
 * says so (outbox rows end as status 'stub', never 'sent').
 *
 * The same email is never delivered twice, even when an answer got lost (a timeout, a restart):
 * `sendKey` names the request. Resend keeps it for 24 hours (Idempotency-Key) and answers a repeat
 * with the first email. Postmark has no such key, so a repeat (`repeat`) first asks Postmark whether
 * it already has the email under that name, and waits when Postmark can't say.
 */
export type OutgoingEmail = { to: string; from: string; subject: string; text: string; html: string; headers: Record<string, string>; sendKey?: string; repeat?: boolean }
export type SendResult = { ok: true; messageId: string | null } | { ok: false; problem: SendProblem; error: string }

export interface EmailProvider {
  name: "resend" | "postmark" | "stub"
  live: boolean
  send(msg: OutgoingEmail): Promise<SendResult>
}

const TIMEOUT_MS = 10_000

function emailEnv() {
  const provider = (process.env.EMAIL_PROVIDER ?? "").trim().toLowerCase()
  const apiKey = (process.env.EMAIL_API_KEY ?? "").trim()
  const from = (process.env.EMAIL_FROM ?? "").trim()
  return { provider, apiKey, from }
}

/** Short error text for the outbox row: no secrets, no address in full. */
const clip = (s: string) => maskAddresses(s.replace(/[\r\n]+/g, " ")).slice(0, 300)

async function call(method: "GET" | "POST", url: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await fetch(url, { method, headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) })
  let json: Record<string, unknown> | null = null
  try {
    json = (await res.json()) as Record<string, unknown>
  } catch {
    json = null
  }
  return { status: res.status, json }
}

const ok = (status: number) => status >= 200 && status < 300
const noAnswer = (name: string, e: unknown): SendResult => ({ ok: false, problem: "busy", error: clip(`${name}: ${e instanceof Error ? e.name : "network error"}`) })

function resend(apiKey: string): EmailProvider {
  return {
    name: "resend",
    live: true,
    async send(m) {
      try {
        const r = await call("POST", "https://api.resend.com/emails", { authorization: `Bearer ${apiKey}`, ...(m.sendKey ? { "idempotency-key": m.sendKey } : {}) }, { from: m.from, to: [m.to], subject: m.subject, text: m.text, html: m.html, headers: m.headers })
        if (ok(r.status) && typeof r.json?.id === "string") return { ok: true, messageId: r.json.id }
        // This request was already taken, and what we'd say now reads a little differently (a new
        // release in between): the first email went out, so this one is done too.
        if (r.status === 409 && r.json?.name === "invalid_idempotent_request") return { ok: true, messageId: null }
        return { ok: false, problem: resendProblem(r.status, r.json), error: clip(`resend ${r.status}: ${String(r.json?.message ?? r.json?.name ?? "error")}`) }
      } catch (e) {
        return noAnswer("resend", e)
      }
    },
  }
}

function postmark(apiKey: string): EmailProvider {
  const auth = { "x-postmark-server-token": apiKey }
  return {
    name: "postmark",
    live: true,
    async send(m) {
      try {
        if (m.repeat && m.sendKey) {
          const had = await call("GET", `https://api.postmarkapp.com/messages/outbound?count=1&offset=0&metadata_yard=${encodeURIComponent(m.sendKey)}`, auth)
          const found = had.json?.Messages
          if (!ok(had.status) || !Array.isArray(found)) return { ok: false, problem: postmarkProblem(had.status, had.json), error: clip(`postmark ${had.status}: ${String(had.json?.Message ?? "couldn't look the email up")}`) }
          const first = (found as { MessageID?: unknown }[])[0]
          if (first) return { ok: true, messageId: typeof first.MessageID === "string" ? first.MessageID : null }
        }
        const r = await call("POST", "https://api.postmarkapp.com/email", auth, {
          From: m.from,
          To: m.to,
          Subject: m.subject,
          TextBody: m.text,
          HtmlBody: m.html,
          MessageStream: "outbound",
          Headers: Object.entries(m.headers).map(([Name, Value]) => ({ Name, Value })),
          ...(m.sendKey ? { Metadata: { yard: m.sendKey } } : {}),
        })
        if (ok(r.status) && r.json?.ErrorCode === 0 && typeof r.json?.MessageID === "string") return { ok: true, messageId: r.json.MessageID }
        return { ok: false, problem: postmarkProblem(r.status, r.json), error: clip(`postmark ${r.status}: ${String(r.json?.Message ?? "error")}`) }
      } catch (e) {
        return noAnswer("postmark", e)
      }
    },
  }
}

/** STUB: nothing is sent. In development the message is printed so sign-in links can be followed locally. */
const stub: EmailProvider = {
  name: "stub",
  live: false,
  async send(m) {
    if (process.env.NODE_ENV !== "production") {
      process.stdout.write(`\n[yard] EMAIL STUB (not sent — set EMAIL_PROVIDER, EMAIL_API_KEY, EMAIL_FROM)\n  to: ${m.to}\n  subject: ${m.subject}\n${m.text.replace(/^/gm, "  | ")}\n\n`)
    }
    return { ok: false, problem: "account", error: "No email provider is configured (EMAIL_PROVIDER, EMAIL_API_KEY, EMAIL_FROM): not sent." }
  },
}

export function emailProvider(): EmailProvider {
  const e = emailEnv()
  if (e.apiKey && e.from) {
    if (e.provider === "resend") return resend(e.apiKey)
    if (e.provider === "postmark") return postmark(e.apiKey)
  }
  return stub
}

export function emailFrom() {
  return emailEnv().from || "Yard <no-reply@localhost>"
}

/** True when a live provider is configured (AUTH can tell users email isn't switched on). */
export function emailConfigured() {
  return emailProvider().live
}
