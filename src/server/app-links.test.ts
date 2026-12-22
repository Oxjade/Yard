import assert from "node:assert/strict"
import test from "node:test"
import { androidCertsFromEnv, appleAppSiteAssociation, appLinksStartupLine, assetLinks, certFingerprints, iosAppIds, iosAppIdsFromEnv } from "./app-links"

const fp = (b: string) => Array(32).fill(b).join(":")

test("no fingerprints → an empty list", () => {
  assert.deepEqual(assetLinks(undefined), [])
  assert.deepEqual(assetLinks(""), [])
  assert.deepEqual(assetLinks(" , ,"), [])
  assert.deepEqual(assetLinks("not-a-fingerprint"), [])
})

test("one fingerprint → one android_app statement for space.yardstore.app", () => {
  assert.deepEqual(assetLinks(fp("ab")), [
    { relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "space.yardstore.app", sha256_cert_fingerprints: [fp("AB")] } },
  ])
})

test("many fingerprints become one statement, upper-cased and deduplicated", () => {
  assert.deepEqual(assetLinks(` ${fp("AB")} , ${fp("cd")},${fp("AB")}`), [
    { relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "space.yardstore.app", sha256_cert_fingerprints: [fp("AB"), fp("CD")] } },
  ])
})

test("malformed fingerprints are dropped", () => {
  assert.deepEqual(certFingerprints(`${fp("AB")},AB:CD,${fp("ZZ")},${fp("AB")}:00,${"AB".repeat(32)}`), [fp("AB")])
})

test("YARD_ANDROID_CERT_SHA256 and the older ANDROID_CERT_SHA256 are both read", () => {
  assert.equal(androidCertsFromEnv({}), "")
  assert.deepEqual(certFingerprints(androidCertsFromEnv({ YARD_ANDROID_CERT_SHA256: fp("AB") })), [fp("AB")])
  assert.deepEqual(certFingerprints(androidCertsFromEnv({ ANDROID_CERT_SHA256: fp("CD") })), [fp("CD")])
  assert.deepEqual(certFingerprints(androidCertsFromEnv({ YARD_ANDROID_CERT_SHA256: `${fp("AB")},${fp("CD")}`, ANDROID_CERT_SHA256: fp("CD") })), [fp("AB"), fp("CD")])
})

// One certificate as Play Console, keytool and Play Integrity print it.
const CERT = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 250) % 256))
const CERT_COLON = CERT.toString("hex").toUpperCase().match(/../g)!.join(":")
const androidOf = (env: Record<string, string | undefined>) => certFingerprints(androidCertsFromEnv(env))

test("PLAY_INTEGRITY_CERT_SHA256 (colon hex, hex, base64 or base64url) is served in the colon form", () => {
  for (const v of [CERT_COLON, CERT_COLON.toLowerCase(), CERT.toString("hex"), CERT.toString("base64"), CERT.toString("base64url"), ` ${CERT.toString("base64url")} `])
    assert.deepEqual(androidOf({ PLAY_INTEGRITY_CERT_SHA256: v }), [CERT_COLON], v)
  assert.deepEqual(assetLinks(androidCertsFromEnv({ PLAY_INTEGRITY_CERT_SHA256: CERT.toString("base64url") }))[0].target.sha256_cert_fingerprints, [CERT_COLON])
})

test("Play Integrity's certificate comes after the two settings, without repeats", () => {
  const env = { YARD_ANDROID_CERT_SHA256: fp("AB"), ANDROID_CERT_SHA256: fp("CD"), PLAY_INTEGRITY_CERT_SHA256: `${CERT.toString("base64url")},${"ab".repeat(32)}` }
  assert.deepEqual(androidOf(env), [fp("AB"), fp("CD"), CERT_COLON])
})

test("a certificate for another package, or anything but a SHA-256, is never served", () => {
  const cert = CERT.toString("base64url")
  assert.deepEqual(androidOf({ PLAY_INTEGRITY_PACKAGE_NAME: "space.yardstore.app", PLAY_INTEGRITY_CERT_SHA256: cert }), [CERT_COLON])
  assert.deepEqual(androidOf({ PLAY_INTEGRITY_PACKAGE_NAME: "com.other.app", PLAY_INTEGRITY_CERT_SHA256: cert }), [])
  // A SHA-1, an MD5, a fingerprint cut off at base64's length, a path, and 32 bytes of base64 with stray characters (which Buffer would skip).
  for (const v of ["nope", fp("AB").slice(0, 59), "AB".repeat(16), CERT.toString("hex").slice(0, 43), "/etc/yard/play-integrity.json", `${cert.slice(0, 20)} ${cert.slice(20)}`, `"${cert}"`, `${cert}!`])
    assert.deepEqual(androidOf({ PLAY_INTEGRITY_CERT_SHA256: v }), [], v)
})

const EMPTY_AASA = { applinks: { details: [] }, webcredentials: { apps: [] } }

test("no iOS app ids → a valid, empty apple-app-site-association", () => {
  assert.deepEqual(appleAppSiteAssociation(undefined), EMPTY_AASA)
  assert.deepEqual(appleAppSiteAssociation(""), EMPTY_AASA)
  assert.deepEqual(appleAppSiteAssociation("space.yardstore.app"), EMPTY_AASA)
})

test("one iOS app id → applinks for the admin callback and webcredentials", () => {
  assert.deepEqual(appleAppSiteAssociation("ABCDE12345.space.yardstore.app"), {
    applinks: { details: [{ appIDs: ["ABCDE12345.space.yardstore.app"], components: [{ "/": "/app/admin/complete*", comment: "Yard Admin sign-in callback" }] }] },
    webcredentials: { apps: ["ABCDE12345.space.yardstore.app"] },
  })
})

test("many iOS app ids: trimmed, team id upper-cased, deduplicated, in order", () => {
  const a = appleAppSiteAssociation(" abcde12345.space.yardstore.app , ZYXWV98765.space.yardstore.app,ABCDE12345.space.yardstore.app")
  assert.deepEqual(a.webcredentials.apps, ["ABCDE12345.space.yardstore.app", "ZYXWV98765.space.yardstore.app"])
  assert.deepEqual(a.applinks.details[0].appIDs, a.webcredentials.apps)
  assert.equal(a.applinks.details.length, 1)
})

test("malformed iOS app ids are ignored", () => {
  assert.deepEqual(
    iosAppIds("ABCDE1234.space.yardstore.app,ABCDE123456.space.yardstore.app,ABCDE12345,ABCDE12345.,ABCDE12345.app,ABCDE12345.space yard.app,ABC!E12345.space.yardstore.app,ABCDE12345.space.yardstore.app"),
    ["ABCDE12345.space.yardstore.app"],
  )
})

const TEAM = "ABCDE12345"
const APP = "ABCDE12345.space.yardstore.app"

test("each Team ID the server already has names the app, with its bundle id set or empty", () => {
  assert.deepEqual(iosAppIdsFromEnv({}), [])
  assert.deepEqual(iosAppIdsFromEnv({ YARD_IOS_APP_IDS: APP }), [APP])
  assert.deepEqual(iosAppIdsFromEnv({ APNS_TEAM_ID: TEAM, APNS_BUNDLE_ID: "space.yardstore.app" }), [APP])
  assert.deepEqual(iosAppIdsFromEnv({ APNS_TEAM_ID: ` ${TEAM.toLowerCase()} `, APNS_BUNDLE_ID: "" }), [APP])
  assert.deepEqual(iosAppIdsFromEnv({ APP_ATTEST_TEAM_ID: TEAM, APP_ATTEST_BUNDLE_ID: "space.yardstore.app" }), [APP])
  assert.deepEqual(iosAppIdsFromEnv({ APP_ATTEST_TEAM_ID: TEAM }), [APP])
  assert.deepEqual(iosAppIdsFromEnv({ APPLE_TEAM_ID: TEAM }), [APP])
})

test("YARD_IOS_APP_IDS comes first, then push, App Attest and Sign in with Apple, without repeats", () => {
  const env = { APPLE_TEAM_ID: "TEAM000003", APP_ATTEST_TEAM_ID: "TEAM000002", APNS_TEAM_ID: TEAM, YARD_IOS_APP_IDS: `TEAM000009.space.yardstore.app,${APP}` }
  assert.deepEqual(iosAppIdsFromEnv(env), ["TEAM000009.space.yardstore.app", APP, "TEAM000002.space.yardstore.app", "TEAM000003.space.yardstore.app"])
  assert.deepEqual(iosAppIdsFromEnv({ APNS_TEAM_ID: TEAM, APP_ATTEST_TEAM_ID: TEAM, APPLE_TEAM_ID: TEAM }), [APP])
})

test("only space.yardstore.app is ever derived: another bundle id next to a Team ID skips that Team ID", () => {
  for (const bundle of ["com.other.app", "space.yardstore.app.LiveActivity", "space.yardstore.app.push-type.liveactivity", "space.yardstore.app.tests", "Space.Yardstore.App"]) {
    assert.deepEqual(iosAppIdsFromEnv({ APNS_TEAM_ID: TEAM, APNS_BUNDLE_ID: bundle }), [], bundle)
    assert.deepEqual(iosAppIdsFromEnv({ APP_ATTEST_TEAM_ID: TEAM, APP_ATTEST_BUNDLE_ID: bundle }), [], bundle)
  }
  // One source about another app doesn't take away the others.
  assert.deepEqual(iosAppIdsFromEnv({ APNS_TEAM_ID: "OTHER00001", APNS_BUNDLE_ID: "com.other.app", APPLE_TEAM_ID: TEAM }), [APP])
})

test("a Team ID that isn't 10 letters or digits derives nothing, and can't smuggle in an app id", () => {
  for (const team of ["", "ABCDE1234", "ABCDE123456", "ABCDE-1234", "<TEAM_ID>", "OTHER00001.com.other.app,ABCDE12345", `${TEAM}.com.other.app`]) assert.deepEqual(iosAppIdsFromEnv({ APNS_TEAM_ID: team, APP_ATTEST_TEAM_ID: team, APPLE_TEAM_ID: team }), [], team)
})

test("the boot line says which app each file names, or that it names none and what to set", () => {
  assert.equal(
    appLinksStartupLine({}),
    "[yard] App links (admin sign-in in the apps): iOS names no app, so sign-in there closes at once (set YARD_IOS_APP_IDS=TEAMID.space.yardstore.app); Android names no app, so sign-in there stays in the browser (set YARD_ANDROID_CERT_SHA256).",
  )
  assert.equal(appLinksStartupLine({ APNS_TEAM_ID: TEAM, YARD_ANDROID_CERT_SHA256: fp("AB") }), `[yard] App links (admin sign-in in the apps): iOS names ${APP}; Android names 1 signing certificate.`)
  assert.match(appLinksStartupLine({ YARD_ANDROID_CERT_SHA256: fp("AB"), PLAY_INTEGRITY_CERT_SHA256: CERT_COLON }), /iOS names no app.*Android names 2 signing certificates\.$/)
})
