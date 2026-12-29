import "server-only"
import { createHash, randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { z } from "zod"
import { googleVerificationFile, indexNowKey, siteVerificationWarnings, verificationTokens } from "../lib/seo/site-verification"
import { yardSocials, yardSocialWarnings, type YardSocial } from "../lib/socials"
import { chargesConfigFrom, retiredVatLine, type ChargesConfig } from "../lib/charges"
import { parseLegacyAppCheckout, type LegacyAppCheckout } from "./http/client-protocol"
import { parseDeliveryCountries } from "../lib/delivery-area"
import { parseResetLinkMinutes } from "../lib/sign-in-help"
import { seedDemoFrom } from "./demo-switch"
import { courierConfigProblems } from "./shipping/providers/courier-config"
import { log } from "./log"
import { yard } from "./state"

/**
 * Server configuration, parsed lazily on first call (§1.2). Nothing parses at import time, so
 * `next build` (which loads every route module with NODE_ENV=production) never throws. Callers:
 * getDb(), the route wrapper, the scheduler runner and instrumentation.
 */
export type Env = {
  nodeEnv: "development" | "production" | "test"
  /** Anything but production. */
  dev: boolean
  /** The data directory (outside the repo by default, mode 0700). */
  dataDir: string
  /** ${dataDir}/${NODE_ENV}: pg/, uploads/ and (development) secrets.json live here. */
  envDir: string
  publicUrl: string
  publicOrigin: string
  /** https:// public URL: Secure cookies with the __Host- prefix. */
  cookieSecure: boolean
  sessionSecret: Buffer
  encryptionKey: Buffer
  encryptionKeyPrevious: Buffer | null
  demoAuth: { shopper: boolean; brand: boolean; admin: boolean; production: boolean }
  /** Sample accounts and marketplace fixtures are seeded only in dev/test or an explicit demo deployment. */
  seedDemo: boolean
  trustedProxyHops: number
  sandboxEnabled: boolean
  resetDb: boolean
  instagram: { appId: string | null; appSecret: string | null; graphVersion: string; configured: boolean }
  tiktok: { clientKey: string | null; clientSecret: string | null; usePkce: boolean; configured: boolean }
  mapStyleUrl: string
  /**
   * DATABASE_URL (postgres:// or postgresql://) when set: the server uses that Postgres through
   * node-postgres. Null: the embedded PGlite under ${envDir}/pg (development, tests, local demo).
   */
  databaseUrl: string | null
  /** Connections in this process's Postgres pool (YARD_PG_POOL_MAX, default 5). */
  pgPoolMax: number
  /** How long a password reset link works (YARD_RESET_LINK_MINUTES, 15–1440, default 120). */
  resetLinkMinutes: number
  /** A label for logs and /api/health: YARD_ENV_NAME (production, staging…), else NODE_ENV. */
  envName: string
  /**
   * Which payment provider checkout uses (YARD_PAYMENTS): "off" = checkout is closed ("Payments
   * open soon"), "stub" = nothing is charged (development, or an isolated demo deployment),
   * "paystack" = PAYSTACK_SECRET_KEY, "bachs" = BACHS_SECRET_KEY + BACHS_WEBHOOK_SECRET (Bachs
   * collects into Yard's own account; Yard's ledger pays brands). Production defaults to off.
   */
  payments: "off" | "stub" | "paystack" | "bachs"
  /**
   * What the shopper pays on top of items and delivery (src/lib/charges.ts, docs/APP.md):
   * YARD_VAT_BPS (default 0 = no VAT; 750 = 7.5% on Nigeria-delivered NGN orders only),
   * YARD_BUYER_FEE_BPS (default 200 = 2% of the items; 0 = off), YARD_BUYER_FEE_MIN_MINOR /
   * YARD_BUYER_FEE_MAX_MINOR (NGN minor units, default 10000 = ₦100 / 250000 = ₦2,500).
   */
  charges: ChargesConfig
  /**
   * What a shipped app's checkout (X-Yard-Client: 1) gets, YARD_LEGACY_APP_CHECKOUT
   * (src/server/http/client-protocol.ts): "refuse" (default, "update the app") or "waive" (priced
   * without the service fee and VAT; any script can claim it, so only until the updated apps ship).
   */
  legacyAppCheckout: LegacyAppCheckout
  /**
   * Search engines (docs/SEO-AI.md). Optional; a malformed value is warned about and ignored, never
   * fatal. The meta tokens are also read by the root layout, at build time (see the docs).
   * - GOOGLE_SITE_VERIFICATION / BING_SITE_VERIFICATION: meta-tag tokens, comma separated.
   * - GOOGLE_SITE_VERIFICATION_FILE: googleXXXX.html, served at /googleXXXX.html.
   * - INDEXNOW_KEY: 8-128 hex characters; null = IndexNow off. Served at /<key>.txt.
   * - INDEXNOW_ENDPOINT: where submissions go (default https://api.indexnow.org/indexnow; a mock for tests).
   */
  seo: { googleVerification: string[]; bingVerification: string[]; googleFile: string | null; indexNowKey: string | null; indexNowEndpoint: string }
  /** Yard's own social profiles (YARD_SOCIAL_*), validated, in display order; unset or invalid ones are left out. */
  socials: YardSocial[]
}

const raw = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).catch("development"),
  NEXT_PHASE: z.string().optional(),
  YARD_DATA_DIR: z.string().optional(),
  YARD_PUBLIC_URL: z.string().optional(),
  YARD_SESSION_SECRET: z.string().optional(),
  YARD_ENCRYPTION_KEY: z.string().optional(),
  YARD_ENCRYPTION_KEY_PREVIOUS: z.string().optional(),
  YARD_DEMO_AUTH: z.string().optional(),
  YARD_DEMO_ADMIN: z.string().optional(),
  YARD_SEED_DEMO: z.string().optional(),
  YARD_TRUSTED_PROXY_HOPS: z.string().optional(),
  YARD_SOCIAL_SANDBOX: z.string().optional(),
  YARD_RESET_DB: z.string().optional(),
  NEXT_PUBLIC_MAP_STYLE_URL: z.string().optional(),
  INSTAGRAM_APP_ID: z.string().optional(),
  INSTAGRAM_APP_SECRET: z.string().optional(),
  INSTAGRAM_GRAPH_VERSION: z.string().optional(),
  TIKTOK_CLIENT_KEY: z.string().optional(),
  TIKTOK_CLIENT_SECRET: z.string().optional(),
  TIKTOK_USE_PKCE: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  YARD_PG_POOL_MAX: z.string().optional(),
  YARD_RESET_LINK_MINUTES: z.string().optional(),
  YARD_ENV_NAME: z.string().optional(),
  YARD_PAYMENTS: z.string().optional(),
  YARD_VAT_BPS: z.string().optional(),
  /** Retired name of YARD_VAT_BPS: not read, only named in one boot line (retiredVatLine). */
  YARD_VAT_RATE_BPS: z.string().optional(),
  YARD_BUYER_FEE_BPS: z.string().optional(),
  YARD_LEGACY_APP_CHECKOUT: z.string().optional(),
  YARD_BUYER_FEE_MIN_MINOR: z.string().optional(),
  YARD_BUYER_FEE_MAX_MINOR: z.string().optional(),
  YARD_ALLOW_PGLITE_PRODUCTION: z.string().optional(),
  YARD_ALLOW_HTTP: z.string().optional(),
  PAYSTACK_SECRET_KEY: z.string().optional(),
  BACHS_SECRET_KEY: z.string().optional(),
  BACHS_WEBHOOK_SECRET: z.string().optional(),
  BACHS_API_BASE: z.string().optional(),
  BACHS_CHARGE_CURRENCIES: z.string().optional(),
  GOOGLE_SITE_VERIFICATION: z.string().optional(),
  BING_SITE_VERIFICATION: z.string().optional(),
  GOOGLE_SITE_VERIFICATION_FILE: z.string().optional(),
  INDEXNOW_KEY: z.string().optional(),
  INDEXNOW_ENDPOINT: z.string().optional(),
  // Yard's own social profiles (src/lib/socials.ts): full https URLs, each optional.
  YARD_SOCIAL_INSTAGRAM: z.string().optional(),
  YARD_SOCIAL_TIKTOK: z.string().optional(),
  YARD_SOCIAL_X: z.string().optional(),
  YARD_SOCIAL_YOUTUBE: z.string().optional(),
  YARD_SOCIAL_THREADS: z.string().optional(),
  YARD_SOCIAL_FACEBOOK: z.string().optional(),
  YARD_SOCIAL_SNAPCHAT: z.string().optional(),
  YARD_SOCIAL_WHATSAPP: z.string().optional(),
  YARD_SOCIAL_LINKEDIN: z.string().optional(),
})

const blank = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined)
const on = (v: string | undefined) => blank(v) === "1"

/** `~/.yard/<repo folder>-<first 8 hex of sha256(absolute repo path)>` (§1.1). */
export function defaultDataDir(repoRoot = process.cwd()) {
  // Runtime-only paths: keep Turbopack from tracing the whole project for them.
  const abs = path.resolve(/*turbopackIgnore: true*/ repoRoot)
  const hash = createHash("sha256").update(abs).digest("hex").slice(0, 8)
  return path.join(homedir(), ".yard", `${path.basename(abs)}-${hash}`)
}

export const isBuildPhase = () => process.env.NEXT_PHASE === "phase-production-build"

function decode(value: string) {
  // Node's base64 decoder accepts both the standard and the URL-safe alphabet.
  return Buffer.from(value, "base64")
}

/** Development secrets: generated once into ${envDir}/secrets.json (mode 0600) and reused. */
function devSecrets(envDir: string): { session: string; encryption: string } {
  const file = path.join(envDir, "secrets.json")
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { YARD_SESSION_SECRET?: string; YARD_ENCRYPTION_KEY?: string }
      if (parsed.YARD_SESSION_SECRET && parsed.YARD_ENCRYPTION_KEY) return { session: parsed.YARD_SESSION_SECRET, encryption: parsed.YARD_ENCRYPTION_KEY }
    } catch {
      log.warn(`[yard] ${file} is unreadable; generating new development secrets (existing sessions end).`)
    }
  }
  const secrets = { YARD_SESSION_SECRET: randomBytes(32).toString("base64url"), YARD_ENCRYPTION_KEY: randomBytes(32).toString("base64") }
  mkdirSync(envDir, { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify(secrets, null, 2) + "\n", { mode: 0o600 })
  chmodSync(file, 0o600)
  return { session: secrets.YARD_SESSION_SECRET, encryption: secrets.YARD_ENCRYPTION_KEY }
}

function parse(): Env {
  const e = raw.parse(process.env)
  const nodeEnv = e.NODE_ENV
  const dev = nodeEnv !== "production"
  const building = isBuildPhase()
  const problems: string[] = []
  const seedDemo = seedDemoFrom({ NODE_ENV: nodeEnv, YARD_SEED_DEMO: e.YARD_SEED_DEMO })
  if (!dev && on(e.YARD_DEMO_AUTH) && !seedDemo) problems.push("YARD_DEMO_AUTH=1 requires YARD_SEED_DEMO=1 so demo accounts and fixtures exist")
  if (!dev && on(e.YARD_SEED_DEMO) && !on(e.YARD_DEMO_AUTH)) problems.push("YARD_SEED_DEMO=1 requires YARD_DEMO_AUTH=1; do not seed demo data into a production environment")

  const dataDir = path.resolve(/*turbopackIgnore: true*/ blank(e.YARD_DATA_DIR) ?? defaultDataDir())
  const envDir = path.join(dataDir, nodeEnv)

  const publicUrl = (blank(e.YARD_PUBLIC_URL) ?? "http://localhost:3000").replace(/\/+$/, "")
  let publicOrigin = publicUrl
  try {
    publicOrigin = new URL(publicUrl).origin
  } catch {
    problems.push("YARD_PUBLIC_URL is not a URL")
  }
  const cookieSecure = publicUrl.startsWith("https://")
  if (!dev && !cookieSecure && !building) log.once("env:http", "warn", `[yard] YARD_PUBLIC_URL is ${publicUrl}: production cookies are not Secure over http://.`)

  // Secrets. Development falls back to secrets.json; production must provide both (except at build).
  let sessionRaw = blank(e.YARD_SESSION_SECRET)
  let encryptionRaw = blank(e.YARD_ENCRYPTION_KEY)
  if (!sessionRaw || !encryptionRaw) {
    if (dev) {
      const s = devSecrets(envDir)
      sessionRaw ??= s.session
      encryptionRaw ??= s.encryption
    } else if (building) {
      // Never used: nothing touches sessions or the vault during next build.
      sessionRaw ??= randomBytes(32).toString("base64url")
      encryptionRaw ??= randomBytes(32).toString("base64")
    } else {
      // Production: every missing or invalid variable is listed at once (below), not one per restart.
      if (!sessionRaw) problems.push("YARD_SESSION_SECRET is required (≥ 32 random bytes, base64url; e.g. openssl rand -base64 32)")
      if (!encryptionRaw) problems.push("YARD_ENCRYPTION_KEY is required (exactly 32 random bytes, base64; e.g. openssl rand -base64 32). Keep a copy: encrypted data can't be read without it")
    }
  }
  let sessionSecret = sessionRaw ? decode(sessionRaw) : Buffer.alloc(0)
  let encryptionKey = encryptionRaw ? decode(encryptionRaw) : Buffer.alloc(0)
  if (sessionRaw && sessionSecret.length < 32) problems.push("YARD_SESSION_SECRET must decode to at least 32 bytes")
  if (encryptionRaw && encryptionKey.length !== 32) problems.push("YARD_ENCRYPTION_KEY must decode to exactly 32 bytes")
  const prevRaw = blank(e.YARD_ENCRYPTION_KEY_PREVIOUS)
  let encryptionKeyPrevious = prevRaw ? decode(prevRaw) : null
  if (encryptionKeyPrevious && encryptionKeyPrevious.length !== 32) {
    problems.push("YARD_ENCRYPTION_KEY_PREVIOUS must decode to exactly 32 bytes")
    encryptionKeyPrevious = null
  }

  const hopsRaw = blank(e.YARD_TRUSTED_PROXY_HOPS) ?? "0"
  let trustedProxyHops = Number(hopsRaw)
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 0 || trustedProxyHops > 5) {
    problems.push("YARD_TRUSTED_PROXY_HOPS must be an integer from 0 to 5")
    trustedProxyHops = 0
  }

  // Provider secrets shorter than 16 characters count as not configured (§1.2, §6.1).
  const providerSecret = (name: string, v: string | undefined) => {
    const s = blank(v)
    if (s && s.length < 16) {
      log.once(`env:${name}`, "warn", `[yard] ${name} is shorter than 16 characters; treating it as not configured.`)
      return null
    }
    return s ?? null
  }
  const igId = blank(e.INSTAGRAM_APP_ID) ?? null
  const igSecret = providerSecret("INSTAGRAM_APP_SECRET", e.INSTAGRAM_APP_SECRET)
  const ttKey = blank(e.TIKTOK_CLIENT_KEY) ?? null
  const ttSecret = providerSecret("TIKTOK_CLIENT_SECRET", e.TIKTOK_CLIENT_SECRET)

  // Postgres. Production needs it unless this is a local demo of the production build (PGlite).
  const databaseUrl = blank(e.DATABASE_URL) ?? null
  if (databaseUrl && !/^postgres(ql)?:\/\/[^\s]+$/.test(databaseUrl)) problems.push("DATABASE_URL must be a postgres:// or postgresql:// URL")
  if (!dev && !building && !databaseUrl && !seedDemo && !on(e.YARD_ALLOW_PGLITE_PRODUCTION))
    problems.push("DATABASE_URL is required in production (postgres://user:password@127.0.0.1:5432/db). Set YARD_ALLOW_PGLITE_PRODUCTION=1 only for a local test of the production build on PGlite")
  // A real deployment (production on Postgres, not a local demo): its address and data directory are explicit.
  if (!dev && !building && databaseUrl && !seedDemo) {
    if (!blank(e.YARD_PUBLIC_URL)) problems.push("YARD_PUBLIC_URL is required (the public https:// address, e.g. https://example.com)")
    else if (!cookieSecure && !on(e.YARD_ALLOW_HTTP)) problems.push("YARD_PUBLIC_URL must start with https:// in production (YARD_ALLOW_HTTP=1 only for a local test)")
    if (!blank(e.YARD_DATA_DIR) || !path.isAbsolute(blank(e.YARD_DATA_DIR)!)) problems.push("YARD_DATA_DIR is required and must be an absolute path (uploads live there)")
    if (trustedProxyHops === 0) log.once("env:hops", "warn", "[yard] YARD_TRUSTED_PROXY_HOPS=0: behind Caddy or another reverse proxy set it to 1, or every visitor shares one rate limit.")
  }
  const poolRaw = blank(e.YARD_PG_POOL_MAX) ?? "5"
  let pgPoolMax = Number(poolRaw)
  if (!Number.isInteger(pgPoolMax) || pgPoolMax < 1 || pgPoolMax > 50) {
    problems.push("YARD_PG_POOL_MAX must be an integer from 1 to 50")
    pgPoolMax = 5
  }
  const resetLink = parseResetLinkMinutes(e.YARD_RESET_LINK_MINUTES)
  if (resetLink.problem) problems.push(resetLink.problem)
  const resetLinkMinutes = resetLink.minutes
  // Operations knobs read where they're used (src/proxy.ts, shutdown.ts): checked here so a typo is
  // reported at boot instead of silently falling back to the default.
  const ops = [
    ["YARD_RATE_API_PER_MIN", 1, 100_000],
    ["YARD_RATE_AUTH_PER_MIN", 1, 100_000],
    ["YARD_MAX_JSON_BODY_BYTES", 1024, 64 * 1024 * 1024],
    ["YARD_SHUTDOWN_GRACE_MS", 1000, 600_000],
  ] as const
  for (const [name, min, max] of ops) {
    const v = blank(process.env[name])
    if (v !== undefined && !(Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max)) problems.push(`${name} must be an integer from ${min} to ${max}`)
  }
  const reqLog = blank(process.env.YARD_REQUEST_LOG)
  if (reqLog !== undefined && reqLog !== "0" && reqLog !== "1") problems.push("YARD_REQUEST_LOG must be 0 or 1 (empty = on in production)")
  const envName = blank(e.YARD_ENV_NAME) ?? nodeEnv
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(envName)) problems.push("YARD_ENV_NAME must be lowercase letters, digits and dashes (e.g. production, staging)")

  // Payments (YARD_PAYMENTS). A real deployment never falls back to the stub on its own: without a
  // provider it takes no orders at all.
  const paystackKey = blank(e.PAYSTACK_SECRET_KEY)
  const paymentsRaw = blank(e.YARD_PAYMENTS)?.toLowerCase()
  let payments: Env["payments"]
  if (paymentsRaw && paymentsRaw !== "off" && paymentsRaw !== "stub" && paymentsRaw !== "paystack" && paymentsRaw !== "bachs") {
    problems.push("YARD_PAYMENTS must be off, stub, paystack or bachs")
    payments = "off"
  } else if (paymentsRaw) payments = paymentsRaw as Env["payments"]
  else payments = dev ? (paystackKey ? "paystack" : "stub") : "off"
  if (payments === "paystack" && (!paystackKey || paystackKey.length < 16)) {
    if (dev || building) payments = "stub"
    problems.push("YARD_PAYMENTS=paystack needs PAYSTACK_SECRET_KEY (sk_live_… or sk_test_…)")
  }
  if (payments === "bachs") {
    const bachsProblems = bachsConfigProblems(e, { dev, building })
    if (bachsProblems.length) {
      if (dev || building) payments = "stub"
      problems.push(...bachsProblems)
    }
  }
  if (payments === "stub" && !dev && !seedDemo) problems.push("YARD_PAYMENTS=stub is for development or an isolated demo deployment (YARD_SEED_DEMO=1) only; use off until a provider is connected")
  if (!dev && !building && !paymentsRaw && paystackKey) log.once("env:paystack-off", "warn", "[yard] PAYSTACK_SECRET_KEY is set but YARD_PAYMENTS isn't: payments stay off. Set YARD_PAYMENTS=paystack to take payments.")

  // Courier aggregator (YARD_SHIPPING_PROVIDER, docs/SHIPPING.md): off unless set; a bad key or
  // setting is fatal in production like the payment keys, and turns couriers off elsewhere.
  problems.push(...courierConfigProblems(process.env, { dev, allowHttp: on(e.YARD_ALLOW_HTTP) }))

  // VAT and the buyer service fee (src/lib/charges.ts): a bad value is fatal in production like the
  // payment keys (it changes what shoppers are charged); elsewhere the default is used.
  const charges = chargesConfigFrom(e)
  problems.push(...charges.problems)
  const retiredVat = retiredVatLine(e)
  if (retiredVat && !building) log.once("env:vat-retired", "info", retiredVat)
  const legacyAppCheckout = parseLegacyAppCheckout(e.YARD_LEGACY_APP_CHECKOUT)
  if (legacyAppCheckout.problem) problems.push(legacyAppCheckout.problem)

  // Where Yard delivers (YARD_DELIVERY_COUNTRIES, src/lib/delivery-area.ts): unknown codes are
  // ignored with a warning; nothing valid left means Nigeria alone.
  const delivery = parseDeliveryCountries(process.env.YARD_DELIVERY_COUNTRIES)
  if (delivery.invalid.length) log.once("env:delivery-countries", "warn", `[yard] YARD_DELIVERY_COUNTRIES lists codes that aren't Yard markets (${delivery.invalid.join(", ")}): ignored. Delivering to ${delivery.countries.join(", ")}.`)

  // Search engines: optional, so a typo is a warning (the site keeps running), never a boot failure.
  for (const w of siteVerificationWarnings(e)) log.once(`env:seo:${w}`, "warn", `[yard] ${w}.`)
  // Yard's own social profiles (YARD_SOCIAL_*): a malformed URL hides that icon, with a warning.
  for (const w of yardSocialWarnings(e)) log.once(`env:social:${w}`, "warn", `[yard] ${w}.`)
  let indexNowEndpoint = "https://api.indexnow.org/indexnow"
  const endpointRaw = blank(e.INDEXNOW_ENDPOINT)
  if (endpointRaw) {
    try {
      const u = new URL(endpointRaw)
      if (u.protocol === "https:" || (u.protocol === "http:" && (dev || on(e.YARD_ALLOW_HTTP)))) indexNowEndpoint = u.toString()
      else log.once("env:indexnow-endpoint", "warn", "[yard] INDEXNOW_ENDPOINT must start with https://; using https://api.indexnow.org/indexnow.")
    } catch {
      log.once("env:indexnow-endpoint", "warn", "[yard] INDEXNOW_ENDPOINT is not a URL; using https://api.indexnow.org/indexnow.")
    }
  }

  if (problems.length) {
    const msg = dev || building ? `[yard] Invalid configuration: ${problems.join("; ")}.` : ["[yard] Invalid production configuration. Fix each line, then restart:", ...problems.map((p) => `  - ${p}`)].join("\n")
    if (!dev && !building) throw new Error(msg)
    log.once("env:problems", "error", msg)
    // Development keeps working on generated secrets rather than refusing to start.
    if (dev && (sessionSecret.length < 32 || encryptionKey.length !== 32)) {
      const s = devSecrets(envDir)
      if (sessionSecret.length < 32) sessionSecret = decode(s.session)
      if (encryptionKey.length !== 32) encryptionKey = decode(s.encryption)
    }
  }

  const demoAuth = {
    shopper: dev || on(e.YARD_DEMO_AUTH),
    brand: dev || on(e.YARD_DEMO_AUTH),
    admin: dev || (on(e.YARD_DEMO_AUTH) && on(e.YARD_DEMO_ADMIN)),
    production: !dev,
  }

  return {
    nodeEnv,
    dev,
    dataDir,
    envDir,
    publicUrl,
    publicOrigin,
    cookieSecure,
    sessionSecret,
    encryptionKey,
    encryptionKeyPrevious,
    demoAuth,
    seedDemo,
    trustedProxyHops,
    sandboxEnabled: dev && blank(e.YARD_SOCIAL_SANDBOX) !== "0",
    resetDb: dev && on(e.YARD_RESET_DB),
    instagram: { appId: igId, appSecret: igSecret, graphVersion: blank(e.INSTAGRAM_GRAPH_VERSION) ?? "v23.0", configured: !!(igId && igSecret) },
    tiktok: { clientKey: ttKey, clientSecret: ttSecret, usePkce: blank(e.TIKTOK_USE_PKCE) !== "0", configured: !!(ttKey && ttSecret) },
    mapStyleUrl: blank(e.NEXT_PUBLIC_MAP_STYLE_URL) ?? "https://tiles.openfreemap.org/styles/dark",
    databaseUrl,
    pgPoolMax,
    resetLinkMinutes,
    envName,
    payments,
    charges: charges.config,
    legacyAppCheckout: legacyAppCheckout.mode,
    seo: {
      googleVerification: verificationTokens(e.GOOGLE_SITE_VERIFICATION),
      bingVerification: verificationTokens(e.BING_SITE_VERIFICATION),
      googleFile: googleVerificationFile(e),
      indexNowKey: indexNowKey(e),
      indexNowEndpoint,
    },
    socials: yardSocials(e),
  }
}

/**
 * YARD_PAYMENTS=bachs needs (every problem is listed at once):
 *  - BACHS_SECRET_KEY: sk_live_… (real payments) or sk_sandbox_…, at least 16 characters.
 *  - BACHS_WEBHOOK_SECRET: the webhook endpoint's signing secret (whsec_…). Without it no Bachs
 *    webhook can be verified, so payments would only be confirmed when the shopper comes back:
 *    required in production.
 *  - BACHS_API_BASE (optional): defaults to https://api.bachs.io for sk_live_ keys and
 *    https://sandbox-api.bachs.io for sk_sandbox_ keys. Must be https:// in production
 *    (YARD_ALLOW_HTTP=1 allows http:// for a local test against a mock).
 *  - BACHS_CHARGE_CURRENCIES (optional, default NGN): comma separated, from NGN, GHS, KES, USD.
 */
function bachsConfigProblems(e: z.infer<typeof raw>, ctx: { dev: boolean; building: boolean }): string[] {
  const out: string[] = []
  const key = blank(e.BACHS_SECRET_KEY)
  if (!key || key.length < 16) out.push("YARD_PAYMENTS=bachs needs BACHS_SECRET_KEY (sk_live_… for real payments)")
  else if (!/^sk_(live|sandbox)_\S+$/.test(key)) out.push("BACHS_SECRET_KEY must be a Bachs secret key (sk_live_… or sk_sandbox_…)")
  const hook = blank(e.BACHS_WEBHOOK_SECRET)
  if (!hook || hook.length < 16) {
    if (!ctx.dev && !ctx.building) out.push("YARD_PAYMENTS=bachs needs BACHS_WEBHOOK_SECRET (the whsec_… signing secret of the webhook endpoint registered at https://<domain>/api/webhooks/bachs)")
    else log.once("env:bachs-webhook", "warn", "[yard] BACHS_WEBHOOK_SECRET is not set: Bachs webhooks are refused, so payments are confirmed only when the shopper returns.")
  }
  const base = blank(e.BACHS_API_BASE)
  if (base) {
    let u: URL | null = null
    try {
      u = new URL(base)
    } catch {
      out.push("BACHS_API_BASE must be a URL (default https://api.bachs.io)")
    }
    if (u && u.protocol !== "https:" && !(u.protocol === "http:" && (ctx.dev || on(e.YARD_ALLOW_HTTP)))) out.push("BACHS_API_BASE must start with https://")
  }
  const listed = (blank(e.BACHS_CHARGE_CURRENCIES) ?? "")
    .split(",")
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean)
  const bad = listed.filter((c) => !["NGN", "GHS", "KES", "USD"].includes(c))
  if (bad.length) out.push(`BACHS_CHARGE_CURRENCIES can only list NGN, GHS, KES and USD (not ${bad.join(", ")})`)
  return out
}

/** The parsed configuration, memoised on globalThis. */
export function getEnv(): Env {
  return (yard.env ??= parse()) as Env
}

/** The one-line production warning when any demo sign-in flag is on (§1.2). Null otherwise. */
export function demoAuthWarning(env = getEnv()) {
  if (env.dev) return null
  const on = (["shopper", "brand", "admin"] as const).filter((k) => env.demoAuth[k])
  if (!on.length) return null
  return `[yard] Demo sign-in is ON in production (${on.join(", ")}). Anyone can sign in without a password.`
}
