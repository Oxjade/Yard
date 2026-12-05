import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * Payout accounts checked with the bank (docs/APP.md › Payout account): the bank list, the name
 * check and the save, on a real throwaway database against a LOCAL mock of Bachs' payout
 * destinations, in a child under the react-server condition because the code is server-only.
 * Nothing here talks to Bachs.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.PAYOUT_BANKS_CHILD

type Result = {
  banks: { lookup: boolean; names: string[] }
  found: { accountName: string; bankName: string; accountLast4: string; destinationId: string }
  notFound: { status: number; field: string | null }
  unusable: { status: number; field: string | null }
  nonOwner: { status: number }
  withoutReauth: { status: number; reauth: string | null }
  saved: { accountName: string; recipientProvider: string; verified: boolean; bankName: string; accountLast4: string; cooldown: boolean }
  stored: { accountName: string; recipientCode: string | null; sealed: boolean }
  audits: string[]
  destinationsCreated: number
}

if (!CHILD) {
  describe("payout account checked with the bank, on a real database against a local Bachs mock", () => {
    let r: Result
    it("runs", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-payout-banks-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, PAYOUT_BANKS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
          encoding: "utf8",
          timeout: 240_000,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("RESULT ")).pop()
        assert.ok(line, `child printed no result:\n${out.slice(-3000)}`)
        r = JSON.parse(line.slice(7)) as Result
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
    it("lists Bachs' banks and says accounts are checked", () => {
      assert.equal(r.banks.lookup, true)
      assert.deepEqual(r.banks.names, ["Access Bank", "GTBank"])
    })
    it("the check answers the bank's name for the account", () => {
      assert.equal(r.found.accountName, "ADA OBI")
      assert.equal(r.found.bankName, "GTBank")
      assert.equal(r.found.accountLast4, "6789")
      assert.match(r.found.destinationId, /^pd_/)
    })
    it("an account the bank doesn't know, or can't pay out to, is a field error on the number", () => {
      assert.deepEqual(r.notFound, { status: 400, field: "We couldn't find this account at that bank. Check the bank and the 10-digit number." })
      assert.equal(r.unusable.status, 400)
      assert.match(r.unusable.field ?? "", /couldn't confirm/)
    })
    it("only the owner can check or change it, and saving needs a recent re-confirmation", () => {
      assert.equal(r.nonOwner.status, 403)
      assert.deepEqual(r.withoutReauth, { status: 403, reauth: "required" })
    })
    it("saving checks with the bank again and keeps the bank's name, never the one sent", () => {
      assert.deepEqual(r.saved, { accountName: "ADA OBI", recipientProvider: "bachs", verified: true, bankName: "GTBank", accountLast4: "6789", cooldown: true })
      assert.equal(r.stored.accountName, "ADA OBI")
      assert.match(r.stored.recipientCode ?? "", /^pd_/)
      assert.equal(r.stored.sealed, true, "the full number is sealed, never stored plain")
      assert.equal(r.destinationsCreated, 4, "one Bachs check per lookup and one at save; refusals before reaching Bachs make none")
    })
    it("each check and the change are audited", () => {
      assert.deepEqual(r.audits, ["payout_account.changed", "payout_account.checked", "payout_account.checked", "payout_account.checked"], "found, not found and unusable checks, then the change")
    })
  })
}

/* ---------- A local mock of Bachs (banks and payout destinations) ---------- */

function startBachsMock() {
  const state = { created: 0 }
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" })
    res.end(JSON.stringify(body))
  }
  const server = http.createServer(async (req, res) => {
    let raw = ""
    for await (const c of req) raw += c
    const u = new URL(req.url ?? "/", "http://mock")
    const body = raw ? JSON.parse(raw) : null
    if (req.headers.authorization !== "Bearer sk_sandbox_mock_0123456789abcdef") return send(res, 401, { error_code: "UNAUTHORIZED", detail: "bad key" })
    if (req.method === "GET" && u.pathname === "/v1/reference/banks") return send(res, 200, { country: "NG", banks: [{ name: "GTBank", code: "058" }, { name: "Access Bank", code: "044" }] })
    if (req.method === "POST" && u.pathname === "/v1/payouts/destinations") {
      state.created++
      if (body.account_number === "0000000000") return send(res, 422, { error_code: "ACCOUNT_NOT_FOUND", detail: "Could not resolve account" })
      const id = `pd_${state.created}`
      return send(res, 201, { id, type: "bank_account", currency: body.currency, bank_code: body.bank_code, account_number: `******${body.account_number.slice(-4)}`, account_name: "ADA  OBI", is_usable: body.account_number !== "1111111111" })
    }
    return send(res, 404, { error_code: "NOT_FOUND", detail: "no route" })
  })
  return new Promise<{ url: string; state: typeof state; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state, close: () => server.close() })),
  )
}

async function flow(): Promise<Result> {
  const bachs = await startBachsMock()
  Object.assign(process.env, { YARD_PAYMENTS: "bachs", BACHS_SECRET_KEY: "sk_sandbox_mock_0123456789abcdef", BACHS_API_BASE: bachs.url, YARD_ALLOW_HTTP: "1" })
  const { eq } = await import("drizzle-orm")
  const { db } = await import("../db")
  const { brands } = await import("../db/schema/brands")
  const { users, sessions } = await import("../db/schema/people")
  const { sessionAuth } = await import("../db/schema/identity")
  const { brandPayoutAccounts } = await import("../db/schema/ledger")
  const { auditLog } = await import("../db/schema/platform")
  const { HttpError } = await import("../http/errors")
  const { payoutBanks, lookupPayoutAccount } = await import("./payout-banks")
  const { savePayoutAccount } = await import("./payouts")

  const d = await db()
  await d.insert(users).values([{ id: "u_pb_owner", kind: "brand_staff", name: "Ada", email: "ada@example.test" }])
  await d.insert(brands).values({ id: "b_pb", handle: "pb", name: "Payout Test", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "verified", verified: true })
  const later = new Date(Date.now() + 86_400_000)
  await d.insert(sessions).values({ id: "s_pb", tokenHash: "x", userId: "u_pb_owner", actor: "brand", activeBrandId: "b_pb", idleExpiresAt: later, absoluteExpiresAt: later })
  await d.insert(sessionAuth).values({ sessionId: "s_pb", userId: "u_pb_owner", method: "password", reauthAt: null })

  type Actor = Parameters<typeof payoutBanks>[0]
  const owner = { kind: "brand", sessionId: "s_pb", userId: "u_pb_owner", name: "Ada", brandId: "b_pb", brand: { id: "b_pb", handle: "pb", name: "Payout Test" }, role: "owner", permissions: [], demo: false } as unknown as Actor
  const finance = { ...owner, role: "finance" } as unknown as Actor
  const fail = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
      return { status: 200, fields: {} as Record<string, string> }
    } catch (e) {
      if (!(e instanceof HttpError)) throw e
      return { status: e.status, fields: (e.fields ?? {}) as Record<string, string> }
    }
  }

  const banks = await payoutBanks(owner)
  const found = await lookupPayoutAccount(owner, { bankCode: "058", accountNumber: "0123456789" }, null)
  const nf = await fail(() => lookupPayoutAccount(owner, { bankCode: "058", accountNumber: "0000000000" }, null))
  const un = await fail(() => lookupPayoutAccount(owner, { bankCode: "058", accountNumber: "1111111111" }, null))
  const no = await fail(() => lookupPayoutAccount(finance, { bankCode: "058", accountNumber: "0123456789" }, null))
  const input = { country: "NG", currency: "NGN", bankCode: "058", bankName: "Guaranty", accountName: "SOMEONE ELSE", accountNumber: "0123456789" }
  const wr = await fail(() => savePayoutAccount(owner, input, null))
  await d.update(sessionAuth).set({ reauthAt: new Date() }).where(eq(sessionAuth.sessionId, "s_pb"))
  const saved = await savePayoutAccount(owner, input, null)
  const [row] = await d.select().from(brandPayoutAccounts).where(eq(brandPayoutAccounts.brandId, "b_pb"))
  const audits = (await d.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.subjectId, "b_pb"))).map((a) => a.action).sort()
  bachs.close()
  return {
    banks: { lookup: banks.lookup, names: banks.banks.map((b) => b.name) },
    found,
    notFound: { status: nf.status, field: nf.fields.accountNumber ?? null },
    unusable: { status: un.status, field: un.fields.accountNumber ?? null },
    nonOwner: { status: no.status },
    withoutReauth: { status: wr.status, reauth: wr.fields.reauth ?? null },
    saved: { accountName: saved.accountName, recipientProvider: saved.recipientProvider, verified: saved.verified, bankName: saved.bankName, accountLast4: saved.accountLast4, cooldown: !!saved.cooldownUntil },
    stored: { accountName: row.accountName, recipientCode: row.recipientCode, sealed: !row.accountNumberEnc.includes("0123456789") },
    audits,
    destinationsCreated: bachs.state.created,
  }
}

if (CHILD) {
  flow().then(
    (r) => {
      process.stdout.write(`RESULT ${JSON.stringify(r)}\n`)
      process.exit(0)
    },
    (e) => {
      process.stderr.write(`${String(e?.stack ?? e)}\n${e?.cause ? String(e.cause) : ""}`)
      process.exit(1)
    },
  )
}
