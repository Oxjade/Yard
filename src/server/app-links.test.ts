import assert from "node:assert/strict"
import test from "node:test"
import { androidCertsFromEnv, appleAppSiteAssociation, assetLinks, certFingerprints, iosAppIds } from "./app-links"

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
