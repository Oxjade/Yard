import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * Admin › Users › Send password reset email (src/server/auth/sign-in-help.ts) and the person's own
 * reset flow it reuses, on a real throwaway database in a child under the react-server condition
 * (the auth modules are server-only): permission, the 3-an-hour limit across admins, the audit row,
 * older links voided, refusals, a Google-only account setting its first password from the link,
 * the canonical origin of the link, and Forgot password finding a Gmail address typed another way.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.SIGN_IN_HELP_CHILD
const ROOT = path.resolve(path.dirname(SELF), "../../..")

type FlowResult = {
  linkBase: string
  publicOrigin: string
  first: { created: boolean; to: string; ttl: number; expiresInMin: number; outbox: number; url: string; oldState: string | undefined; liveTokens: number; audit: { action: string; actorId: string | null; adminId: unknown; target: string | null; hasToken: boolean } | null }
  retry: { created: boolean; outbox: number; audits: number }
  limit: { second: number; third: number; fourth: number; fourthMessage: string; otherAdmin: number; lastHour: number; canSend: boolean }
  refusals: Record<string, number>
  google: { before: { summary: string; password: boolean; canSend: boolean }; reset: string; hashSet: boolean; verifies: boolean; verified: boolean; after: { summary: string; password: boolean; state: string | undefined; by: string | undefined } }
  failed: string
  canonical: { outboxTo: string[] }
  link: { used: unknown; live: unknown; expired: string; invalid: string; liveResend: number; resends: number[]; resendTo: string; outboxAfter: number; newLinkWorks: string; note120: string; note90: string }
}

if (!CHILD) {
  describe("send password reset email from Admin, on a real database", () => {
    let r: FlowResult
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-signin-help-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          // A public URL with a path: links must use its origin, never the path or a request host.
          env: { ...process.env, SIGN_IN_HELP_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "", YARD_PUBLIC_URL: "https://yard.example/shop" },
          encoding: "utf8",
          timeout: 240_000,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("RESULT ")).pop()
        assert.ok(line, `child printed no result:\n${out.slice(-3000)}`)
        r = JSON.parse(line.slice(7)) as FlowResult
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it("the routes are gated on support.manage", () => {
      for (const f of ["src/app/api/admin/users/[id]/sign-in/route.ts", "src/app/api/admin/users/[id]/password-reset/route.ts"]) assert.match(readFileSync(path.join(ROOT, f), "utf8"), /auth: "admin", permission: "support\.manage"/, f)
    })

    it("the reset link is on the canonical origin (publicOrigin), not YARD_PUBLIC_URL's path or a request host", () => {
      assert.equal(r.publicOrigin, "https://yard.example")
      assert.equal(r.linkBase, "https://yard.example/auth/reset")
      assert.match(r.first.url, /^https:\/\/yard\.example\/auth\/reset\?token=[\w-]{40,64}$/)
    })

    it("sends the user-facing reset email: same token purpose, template, 2-hour expiry (YARD_RESET_LINK_MINUTES default); older links stop working; audited with the admin id", () => {
      assert.equal(r.first.created, true)
      assert.equal(r.first.to, "p***@example.test")
      assert.equal(r.first.ttl, 120)
      assert.equal(r.first.expiresInMin, 120)
      assert.equal(r.first.outbox, 1)
      assert.equal(r.first.oldState, "replaced", "the link the person asked for earlier is voided")
      assert.equal(r.first.liveTokens, 1)
      assert.equal(r.first.audit?.action, "users.password_reset_sent_by_admin")
      assert.equal(r.first.audit?.actorId, "u_sh_sup")
      assert.equal(r.first.audit?.adminId, "u_sh_sup")
      assert.equal(r.first.audit?.target, "Pat, p***@example.test")
      assert.equal(r.first.audit?.hasToken, false, "the audit row never holds the link")
    })

    it("a retry with the same key sends nothing new", () => {
      assert.deepEqual(r.retry, { created: false, outbox: 1, audits: 1 })
    })

    it("3 per account per hour across admins, then 429", () => {
      assert.equal(r.limit.second, 200)
      assert.equal(r.limit.third, 200)
      assert.equal(r.limit.fourth, 429)
      assert.match(r.limit.fourthMessage, /3 reset emails already/)
      assert.equal(r.limit.otherAdmin, 429, "another admin shares the same budget")
      assert.equal(r.limit.lastHour, 3)
      assert.equal(r.limit.canSend, false)
    })

    it("refuses suspended, restricted, demo, admin and unknown accounts", () => {
      assert.deepEqual(r.refusals, { suspended: 422, restricted: 422, demo: 422, admin: 422, missing: 404 })
    })

    it("a Google-only account (no password hash) completes the reset and can then sign in with a password", () => {
      assert.match(r.google.before.summary, /^Signs in with Google only — no password set/)
      assert.equal(r.google.before.password, false)
      assert.equal(r.google.before.canSend, true)
      assert.equal(r.google.reset, "ok")
      assert.equal(r.google.hashSet, true)
      assert.equal(r.google.verifies, true)
      assert.equal(r.google.verified, true)
      assert.equal(r.google.after.password, true)
      assert.equal(r.google.after.state, "used")
      assert.equal(r.google.after.by, "admin")
      assert.match(r.google.after.summary, /Signs in with a password and Google/)
    })

    it("a failed delivery shows its reason", () => {
      assert.equal(r.failed, "Last reset email failed: 550 5.1.1 mailbox unavailable.")
    })

    it("the reset email says the link's real lifetime", () => {
      assert.match(r.link.note120, /The link works once and expires in 2 hours\./)
      assert.match(r.link.note90, /expires in 90 minutes\./)
    })

    it("the reset page's status: live, used (or replaced), expired, unknown; the address only ever masked", () => {
      assert.deepEqual(r.link.live, { state: "ok", email: "g***@example.test", ttlMinutes: 120, hasExpiry: true })
      assert.deepEqual(r.link.used, { state: "used", email: "g***@example.test", ttlMinutes: 120, hasExpiry: false })
      assert.equal(r.link.expired, "expired")
      assert.equal(r.link.invalid, "invalid")
    })

    it("Send me a new link: to the address the old link went to, under Forgot password's per-address limit; never for a link that still works", () => {
      assert.equal(r.link.liveResend, 409)
      assert.equal(r.link.resendTo, "g***@example.test")
      assert.deepEqual(r.link.resends, [200, 200, 429], "3 reset emails per address per hour, shared with Forgot password (one was already sent)")
      assert.equal(r.link.outboxAfter, 2)
      assert.equal(r.link.newLinkWorks, "ok", "the new link opens on the form")
    })

    it("Forgot password finds the account when the Gmail address is typed with dots or a +tag, and mails the account's own address", () => {
      assert.deepEqual(r.canonical.outboxTo, ["janedoe@gmail.com", "janedoe@gmail.com"])
    })
  })
}

async function flow(): Promise<FlowResult> {
  const { and, eq } = await import("drizzle-orm")
  const { db } = await import("../db")
  const { users, adminMembers } = await import("../db/schema/people")
  const { auditLog } = await import("../db/schema/platform")
  const { emailOutbox } = await import("../db/schema/engagement")
  const { authTokens, oauthIdentities, userCredentials } = await import("../db/schema/identity")
  const { HttpError } = await import("../http/errors")
  const { getEnv } = await import("../env")
  const { authLinks } = await import("./auth-env")
  const { requestPasswordReset, resendResetLink, resetLinkStatus, resetPassword } = await import("./identity")
  const { renderEmail } = await import("../email/templates")
  const { verifyPassword, hashPassword } = await import("./passwords")
  const { sendResetByAdmin, signInHelp } = await import("./sign-in-help")

  const d = await db()
  await d.insert(users).values([
    { id: "u_sh_sup", kind: "admin", name: "Sade", email: "sade@example.test", demo: false },
    { id: "u_sh_own", kind: "admin", name: "Ola", email: "ola@example.test", demo: false },
    { id: "u_sh_pat", kind: "shopper", name: "Pat", email: "pat@example.test", demo: false },
    { id: "u_sh_goo", kind: "shopper", name: "Gina", email: "gina@example.test", demo: false },
    { id: "u_sh_sus", kind: "shopper", name: "Sus", email: "sus@example.test", demo: false, status: "suspended" },
    { id: "u_sh_res", kind: "shopper", name: "Res", email: "res@example.test", demo: false, status: "restricted" },
    { id: "u_sh_demo", kind: "shopper", name: "Demo", email: "demo-sh@example.test", demo: true },
    { id: "u_sh_jane", kind: "shopper", name: "Jane", email: "janedoe@gmail.com", demo: false },
    { id: "u_sh_fail", kind: "shopper", name: "Fay", email: "fay@example.test", demo: false },
  ])
  await d.insert(adminMembers).values([
    { userId: "u_sh_sup", role: "support" },
    { userId: "u_sh_own", role: "owner" },
  ])
  const hash = await hashPassword("old-password-123")
  await d.insert(userCredentials).values([
    { userId: "u_sh_pat", passwordHash: hash, emailVerifiedAt: new Date() },
    { userId: "u_sh_jane", passwordHash: hash, emailVerifiedAt: new Date() },
    { userId: "u_sh_fail", passwordHash: hash, emailVerifiedAt: new Date() },
    // Google-only: verified through Google, never had a password.
    { userId: "u_sh_goo", passwordHash: null, emailVerifiedAt: new Date() },
  ])
  await d.insert(oauthIdentities).values({ id: "oi_sh_goo", userId: "u_sh_goo", provider: "google", subject: "g-123", email: "gina@example.test", emailVerified: 1 })

  const actor = (userId: string, name: string, role: string) => ({ kind: "admin", sessionId: `s_${userId}`, userId, name, role, permissions: [], demo: false }) as unknown as Parameters<typeof sendResetByAdmin>[0]
  const support = actor("u_sh_sup", "Sade", "support")
  const owner = actor("u_sh_own", "Ola", "owner")
  const status = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
      return 200
    } catch (e) {
      if (e instanceof HttpError) return e.status
      throw e
    }
  }
  const outboxFor = (to: string) => d.select().from(emailOutbox).where(and(eq(emailOutbox.template, "reset"), eq(emailOutbox.toEmail, to)))
  const urlOf = (row: { vars: unknown } | undefined) => String((row?.vars as Record<string, unknown> | undefined)?.url ?? "")
  const meta = { ipHash: "iphash", userAgent: null }

  // The person asked first (Forgot password); then Support sends one.
  await requestPasswordReset("pat@example.test", meta)
  const sent = await sendResetByAdmin(support, "u_sh_pat", { idempotencyKey: "key-first-0001" }, "iphash")
  const patRows = await d.select().from(emailOutbox).where(and(eq(emailOutbox.template, "reset"), eq(emailOutbox.toEmail, "pat@example.test")))
  const adminRow = patRows.find((x) => x.dedupeKey.startsWith("reset-admin:"))
  const url = urlOf(adminRow)
  const [audit] = await d.select().from(auditLog).where(and(eq(auditLog.subjectId, "u_sh_pat"), eq(auditLog.action, "users.password_reset_sent_by_admin")))
  const tokens = await d.select().from(authTokens).where(and(eq(authTokens.userId, "u_sh_pat"), eq(authTokens.purpose, "reset_password")))
  const first = {
    created: sent.sent.created,
    to: sent.sent.to,
    ttl: sent.sent.ttlMinutes,
    expiresInMin: Math.round((Date.parse(sent.sent.expiresAt) - Date.parse(sent.sent.at)) / 60_000),
    outbox: patRows.filter((x) => x.dedupeKey.startsWith("reset-admin:")).length,
    url,
    oldState: sent.help.resets.find((x) => x.by === "person")?.state,
    liveTokens: tokens.filter((t) => !t.usedAt && t.expiresAt > new Date()).length,
    audit: audit ? { action: audit.action, actorId: audit.actorId, adminId: (audit.meta as Record<string, unknown>).adminId, target: audit.target, hasToken: JSON.stringify(audit).includes(url.split("token=")[1] ?? "@@") } : null,
  }

  const again = await sendResetByAdmin(support, "u_sh_pat", { idempotencyKey: "key-first-0001" }, null)
  const retry = {
    created: again.sent.created,
    outbox: (await outboxFor("pat@example.test")).filter((x) => x.dedupeKey.startsWith("reset-admin:")).length,
    audits: (await d.select().from(auditLog).where(and(eq(auditLog.subjectId, "u_sh_pat"), eq(auditLog.action, "users.password_reset_sent_by_admin")))).length,
  }

  // Distinct expiries per send (the dedupe key carries it).
  const tick = () => new Promise((res) => setTimeout(res, 5))
  await tick()
  const second = await status(() => sendResetByAdmin(support, "u_sh_pat", { idempotencyKey: "key-second-0002" }, null))
  await tick()
  const third = await status(() => sendResetByAdmin(owner, "u_sh_pat", { idempotencyKey: "key-third-00003" }, null))
  let fourth = 0
  let fourthMessage = ""
  try {
    await sendResetByAdmin(support, "u_sh_pat", { idempotencyKey: "key-fourth-0004" }, null)
    fourth = 200
  } catch (e) {
    if (!(e instanceof HttpError)) throw e
    fourth = e.status
    fourthMessage = e.message
  }
  const otherAdmin = await status(() => sendResetByAdmin(owner, "u_sh_pat", { idempotencyKey: "key-fifth-00005" }, null))
  const patHelp = await signInHelp("u_sh_pat")

  const refusals = {
    suspended: await status(() => sendResetByAdmin(support, "u_sh_sus", { idempotencyKey: "key-sus-000001" }, null)),
    restricted: await status(() => sendResetByAdmin(support, "u_sh_res", { idempotencyKey: "key-res-000001" }, null)),
    demo: await status(() => sendResetByAdmin(support, "u_sh_demo", { idempotencyKey: "key-demo-00001" }, null)),
    admin: await status(() => sendResetByAdmin(support, "u_sh_own", { idempotencyKey: "key-adm-000001" }, null)),
    missing: await status(() => sendResetByAdmin(support, "u_sh_nobody", { idempotencyKey: "key-none-00001" }, null)),
  }

  // Google-only: the link sets a first password.
  const gBefore = await signInHelp("u_sh_goo")
  await sendResetByAdmin(support, "u_sh_goo", { idempotencyKey: "key-goo-000001" }, null)
  const gUrl = urlOf((await outboxFor("gina@example.test"))[0])
  const token = decodeURIComponent(gUrl.split("token=")[1] ?? "")
  const reset = await resetPassword(token, "a-brand-new-password-9", meta)
    .then(() => "ok")
    .catch((e) => String(e?.message ?? e))
  const [cred] = await d.select().from(userCredentials).where(eq(userCredentials.userId, "u_sh_goo"))
  const gAfter = await signInHelp("u_sh_goo")

  // The reset page: the used link offers a new one (to Gina's address, masked), within Forgot password's limits.
  const gMeta = { ipHash: "iphash-g", userAgent: null }
  const shape = (x: { state: string; email: string | null; ttlMinutes: number; expiresAt?: string }) => ({ state: x.state, email: x.email, ttlMinutes: x.ttlMinutes, hasExpiry: !!x.expiresAt })
  const usedStatus = shape(await resetLinkStatus(token, gMeta))
  // One Forgot password first (counts against the same per-address hour).
  await requestPasswordReset("gina@example.test", gMeta)
  const liveUrl = urlOf((await outboxFor("gina@example.test")).sort((a, b) => +b.createdAt - +a.createdAt)[0])
  const liveToken = decodeURIComponent(liveUrl.split("token=")[1] ?? "")
  const liveStatus = shape(await resetLinkStatus(liveToken, gMeta))
  const liveResend = await status(() => resendResetLink(liveToken, gMeta))
  const before = (await outboxFor("gina@example.test")).length
  const resends: number[] = []
  let resendTo = ""
  for (let i = 0; i < 3; i++) {
    await new Promise((res) => setTimeout(res, 5))
    try {
      resendTo = (await resendResetLink(token, gMeta)).to
      resends.push(200)
    } catch (e) {
      if (!(e instanceof HttpError)) throw e
      resends.push(e.status)
    }
  }
  const gRows = (await outboxFor("gina@example.test")).sort((a, b) => +b.createdAt - +a.createdAt)
  const newest = decodeURIComponent(urlOf(gRows[0]).split("token=")[1] ?? "")
  const newLinkWorks = (await resetLinkStatus(newest, gMeta)).state
  await d.update(authTokens).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(authTokens.tokenHash, (await import("../security/crypto")).sha256hex(newest)))
  const expiredState = (await resetLinkStatus(newest, gMeta)).state
  const invalidState = (await resetLinkStatus("z".repeat(43), gMeta)).state
  const link = {
    used: usedStatus,
    live: liveStatus,
    expired: expiredState,
    invalid: invalidState,
    liveResend,
    resends,
    resendTo,
    outboxAfter: gRows.length - before,
    newLinkWorks,
    note120: renderEmail("reset", { url: `${getEnv().publicOrigin}/auth/reset?token=${"a".repeat(43)}`, expiresMinutes: 120 }, { unsubscribeUrl: null }).html,
    note90: renderEmail("reset", { url: `${getEnv().publicOrigin}/auth/reset?token=${"a".repeat(43)}`, expiresMinutes: 90 }, { unsubscribeUrl: null }).html,
  }

  // A delivery that failed at the provider.
  await sendResetByAdmin(support, "u_sh_fail", { idempotencyKey: "key-fail-00001" }, null)
  await d.update(emailOutbox).set({ status: "failed", lastError: "550 5.1.1 mailbox unavailable" }).where(eq(emailOutbox.toEmail, "fay@example.test"))
  const failed = (await signInHelp("u_sh_fail")).summary.text

  // Forgot password with the Gmail address typed differently.
  await requestPasswordReset("jane.doe@gmail.com", meta)
  await new Promise((res) => setTimeout(res, 5))
  await requestPasswordReset("JaneDoe+shop@googlemail.com", { ipHash: "iphash2", userAgent: null })
  const janeRows = await d.select({ to: emailOutbox.toEmail }).from(emailOutbox).where(eq(emailOutbox.template, "reset"))

  return {
    linkBase: authLinks.resetPassword("x").split("?")[0],
    publicOrigin: getEnv().publicOrigin,
    first,
    retry,
    limit: { second, third, fourth, fourthMessage, otherAdmin, lastHour: patHelp.adminSends.lastHour, canSend: patHelp.canSend.ok },
    refusals,
    google: {
      before: { summary: gBefore.summary.text, password: gBefore.password.set, canSend: gBefore.canSend.ok },
      reset,
      hashSet: !!cred?.passwordHash,
      verifies: await verifyPassword("a-brand-new-password-9", cred?.passwordHash),
      verified: !!cred?.emailVerifiedAt,
      after: { summary: gAfter.summary.text, password: gAfter.password.set, state: gAfter.resets[0]?.state, by: gAfter.resets[0]?.by },
    },
    failed,
    canonical: { outboxTo: janeRows.map((x) => x.to).filter((t) => t.includes("jane")) },
    link,
  }
}

if (CHILD === "run") {
  flow()
    .then((r) => {
      console.log(`RESULT ${JSON.stringify(r)}`)
      process.exit(0)
    })
    .catch((e) => {
      console.error(e)
      process.exit(1)
    })
}
