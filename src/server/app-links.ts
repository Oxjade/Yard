/**
 * The association files that tie the Yard apps to this site. Pure (no "server-only"), so
 * `tsx --test` checks them (app-links.test.ts). The values are public identifiers, not secrets.
 *
 *  - /.well-known/assetlinks.json (Android App Links, Digital Asset Links): lets the Android app
 *    (space.yardstore.app) open https links to this site, among them the admin sign-in callback
 *    /app/admin/complete, which only a VERIFIED app may receive. YARD_ANDROID_CERT_SHA256 lists the
 *    signing certificates' SHA-256 fingerprints, comma-separated, in the colon form (AA:BB:…:FF,
 *    32 bytes; any case). ANDROID_CERT_SHA256 is the older name, still read, and so is the app
 *    signing certificate Play Integrity checks (PLAY_INTEGRITY_CERT_SHA256); all are merged.
 *  - /.well-known/apple-app-site-association (iOS Associated Domains): `applinks` for
 *    /app/admin/complete* (Universal Links) and `webcredentials` (the domain association
 *    ASWebAuthenticationSession's https callback checks, and password AutoFill). YARD_IOS_APP_IDS
 *    lists the app ids, comma-separated, as TEAMID.bundleid (TEAMID: 10 letters or digits), e.g.
 *    ABCDE12345.space.yardstore.app. The Team IDs the server already has for push, App Attest and
 *    Sign in with Apple give the same id, so it works without that setting (iosAppIdsFromEnv).
 *
 * Malformed entries are ignored, duplicates dropped; with nothing valid each file is still a valid,
 * empty document (no app is associated, so links open in the browser and iOS ends the admin
 * sign-in at once). The boot log says so (appLinksStartupLine).
 */
import { normaliseCertDigest } from "./app-attest/config"

export const ANDROID_PACKAGE = "space.yardstore.app"

/** The iOS app's bundle id (ios/project.yml, target Yard). Its widget extension (….LiveActivity) opens no links and is never named. */
export const IOS_BUNDLE_ID = "space.yardstore.app"

/** The admin sign-in callback's path (src/lib/auth/admin-app.ts ADMIN_APP_CALLBACK_PATH). */
export const APP_LINK_ADMIN_PATH = "/app/admin/complete"

const FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/
const APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/
const TEAM_ID = /^[A-Za-z0-9]{10}$/
/** A SHA-256 as hex (colons optional) or base64 / base64url, and nothing around it. All hex digits but too few: a cut-off fingerprint, not base64. */
const CERT_DIGEST = /^(?:(?:[0-9A-Fa-f]{2}:?){32}|(?![0-9A-Fa-f]+=?$)[A-Za-z0-9+/_-]{43}=?)$/

type EnvLike = Record<string, string | undefined>

const list = (raw: string | undefined | null) =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)

export function certFingerprints(raw: string | undefined | null) {
  const out: string[] = []
  for (const part of list(raw)) {
    const f = part.toUpperCase()
    if (FINGERPRINT.test(f) && !out.includes(f)) out.push(f)
  }
  return out
}

/**
 * PLAY_INTEGRITY_CERT_SHA256 in the colon form: the certificate Google must report for the installed
 * app (app-attest/play-integrity.ts), so the app's own signing certificate. An app this file names
 * can receive the admin sign-in code, so:
 *  - when PLAY_INTEGRITY_PACKAGE_NAME is another app, the certificate is that app's: not used;
 *  - the whole value must be a SHA-256 (Buffer's base64 decoding would skip stray characters).
 * assetLinks also fixes the package, so a certificate never lets in an app with another name.
 */
function playSigningCerts(env: EnvLike) {
  if ((env.PLAY_INTEGRITY_PACKAGE_NAME?.trim() || ANDROID_PACKAGE) !== ANDROID_PACKAGE) return []
  return list(env.PLAY_INTEGRITY_CERT_SHA256).flatMap((part) => {
    const digest = CERT_DIGEST.test(part) ? normaliseCertDigest(part) : null
    return digest ? [Buffer.from(digest, "base64url").toString("hex").toUpperCase().replace(/..(?=.)/g, "$&:")] : []
  })
}

/** The fingerprints the server is configured with: YARD_ANDROID_CERT_SHA256, the older ANDROID_CERT_SHA256, then Play Integrity's. */
export function androidCertsFromEnv(env: EnvLike) {
  return [env.YARD_ANDROID_CERT_SHA256, env.ANDROID_CERT_SHA256, ...playSigningCerts(env)].filter(Boolean).join(",")
}

export function assetLinks(raw: string | undefined | null) {
  const fingerprints = certFingerprints(raw)
  if (!fingerprints.length) return []
  return [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints } }]
}

/** TEAMID.bundleid entries (team id upper-cased; the bundle id kept as written). */
export function iosAppIds(raw: string | undefined | null) {
  const out: string[] = []
  for (const part of list(raw)) {
    const dot = part.indexOf(".")
    const id = dot === 10 ? part.slice(0, 10).toUpperCase() + part.slice(10) : part
    if (APP_ID.test(id) && id.length <= 255 && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * The app ids the server is configured with: YARD_IOS_APP_IDS, then the app's own id under each Team
 * ID set for something else: push (APNS_*), App Attest (APP_ATTEST_*), Sign in with Apple (APPLE_TEAM_ID).
 * Only space.yardstore.app is ever derived. A bundle id left empty means ours; one that says anything
 * else (another app, the widget extension, a push topic) describes some other app, so its Team ID is
 * no proof of who signs this one and is skipped: name the app in YARD_IOS_APP_IDS instead.
 */
export function iosAppIdsFromEnv(env: EnvLike) {
  const derived = (team: string | undefined, bundle?: string) => {
    const t = team?.trim() ?? ""
    return TEAM_ID.test(t) && (bundle?.trim() || IOS_BUNDLE_ID) === IOS_BUNDLE_ID ? `${t}.${IOS_BUNDLE_ID}` : ""
  }
  return iosAppIds(
    [env.YARD_IOS_APP_IDS, derived(env.APNS_TEAM_ID, env.APNS_BUNDLE_ID), derived(env.APP_ATTEST_TEAM_ID, env.APP_ATTEST_BUNDLE_ID), derived(env.APPLE_TEAM_ID)].filter(Boolean).join(","),
  )
}

export function appleAppSiteAssociation(raw: string | undefined | null) {
  const appIDs = iosAppIds(raw)
  return {
    applinks: {
      details: appIDs.length ? [{ appIDs, components: [{ "/": `${APP_LINK_ADMIN_PATH}*`, comment: "Yard Admin sign-in callback" }] }] : [],
    },
    webcredentials: { apps: appIDs },
  }
}

/** One line for the boot log: which app each file names, or that it names none and what to set. */
export function appLinksStartupLine(env: EnvLike): string {
  const ios = iosAppIdsFromEnv(env)
  const certs = certFingerprints(androidCertsFromEnv(env)).length
  const iosPart = ios.length ? `iOS names ${ios.join(", ")}` : `iOS names no app, so sign-in there closes at once (set YARD_IOS_APP_IDS=TEAMID.${IOS_BUNDLE_ID})`
  const androidPart = certs ? `Android names ${certs} signing ${certs === 1 ? "certificate" : "certificates"}` : "Android names no app, so sign-in there stays in the browser (set YARD_ANDROID_CERT_SHA256)"
  return `[yard] App links (admin sign-in in the apps): ${iosPart}; ${androidPart}.`
}
