/**
 * The association files that tie the Yard apps to this site. Pure (no "server-only"), so
 * `tsx --test` checks them (app-links.test.ts). The values are public identifiers, not secrets.
 *
 *  - /.well-known/assetlinks.json (Android App Links, Digital Asset Links): lets the Android app
 *    (space.yardstore.app) open https links to this site, among them the admin sign-in callback
 *    /app/admin/complete, which only a VERIFIED app may receive. YARD_ANDROID_CERT_SHA256 lists the
 *    signing certificates' SHA-256 fingerprints, comma-separated, in the colon form (AA:BB:…:FF,
 *    32 bytes; any case). ANDROID_CERT_SHA256 is the older name, still read (both are merged).
 *  - /.well-known/apple-app-site-association (iOS Associated Domains): `applinks` for
 *    /app/admin/complete* (Universal Links) and `webcredentials` (the domain association
 *    ASWebAuthenticationSession's https callback checks, and password AutoFill). YARD_IOS_APP_IDS
 *    lists the app ids, comma-separated, as TEAMID.bundleid (TEAMID: 10 letters or digits), e.g.
 *    ABCDE12345.space.yardstore.app.
 *
 * Malformed entries are ignored, duplicates dropped; with nothing valid each file is still a valid,
 * empty document (no app is associated, so links open in the browser).
 */
export const ANDROID_PACKAGE = "space.yardstore.app"

/** The admin sign-in callback's path (src/lib/auth/admin-app.ts ADMIN_APP_CALLBACK_PATH). */
export const APP_LINK_ADMIN_PATH = "/app/admin/complete"

const FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/
const APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/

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

/** The fingerprints the server is configured with: YARD_ANDROID_CERT_SHA256, then the older ANDROID_CERT_SHA256. */
export function androidCertsFromEnv(env: Record<string, string | undefined>) {
  return [env.YARD_ANDROID_CERT_SHA256, env.ANDROID_CERT_SHA256].filter(Boolean).join(",")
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

export function appleAppSiteAssociation(raw: string | undefined | null) {
  const appIDs = iosAppIds(raw)
  return {
    applinks: {
      details: appIDs.length ? [{ appIDs, components: [{ "/": `${APP_LINK_ADMIN_PATH}*`, comment: "Yard Admin sign-in callback" }] }] : [],
    },
    webcredentials: { apps: appIDs },
  }
}
