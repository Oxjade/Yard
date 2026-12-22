import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { before, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/*
 * GET /.well-known/apple-app-site-association and /.well-known/assetlinks.json through the real
 * routes, in a child under the react-server condition (the route wrapper is server-only): a server
 * set up for push and Play Integrity only, without YARD_IOS_APP_IDS or YARD_ANDROID_CERT_SHA256,
 * names the apps; the settings are read per request; nothing set is a valid empty document. The
 * rules themselves are in app-links.test.ts.
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.APP_LINKS_CHILD

const CERT = "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5"
const NAMES = ["YARD_IOS_APP_IDS", "APNS_TEAM_ID", "APNS_BUNDLE_ID", "APP_ATTEST_TEAM_ID", "APP_ATTEST_BUNDLE_ID", "APPLE_TEAM_ID", "YARD_ANDROID_CERT_SHA256", "ANDROID_CERT_SHA256", "PLAY_INTEGRITY_CERT_SHA256", "PLAY_INTEGRITY_PACKAGE_NAME"]

type Answer = { status: number; type: string | null; cache: string | null; body: unknown }
type Result = { unset: { ios: Answer; android: Answer }; set: { ios: Answer; android: Answer } }

if (!CHILD) {
  describe("the association files' routes", () => {
    let r: Result
    before(() => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-app-links-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, APP_LINKS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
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

    it("answer 200 JSON, public for an hour", () => {
      for (const a of [r.unset.ios, r.unset.android, r.set.ios, r.set.android]) {
        assert.equal(a.status, 200)
        assert.match(a.type ?? "", /^application\/json/)
        assert.match(a.cache ?? "", /public.*max-age=3600/)
      }
    })

    it("name no app when nothing is set", () => {
      assert.deepEqual(r.unset.ios.body, { applinks: { details: [] }, webcredentials: { apps: [] } })
      assert.deepEqual(r.unset.android.body, [])
    })

    it("name the app from the push Team ID and the Play Integrity certificate alone", () => {
      assert.deepEqual(r.set.ios.body, {
        applinks: { details: [{ appIDs: ["ABCDE12345.space.yardstore.app"], components: [{ "/": "/app/admin/complete*", comment: "Yard Admin sign-in callback" }] }] },
        webcredentials: { apps: ["ABCDE12345.space.yardstore.app"] },
      })
      assert.deepEqual(r.set.android.body, [
        { relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "space.yardstore.app", sha256_cert_fingerprints: [CERT] } },
      ])
    })
  })
} else {
  async function flow(): Promise<Result> {
    // As Next's server does at boot: AsyncLocalStorage on globalThis before any Next module loads.
    ;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage
    const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external")
    const { GET: iosGET } = await import("../app/.well-known/apple-app-site-association/route")
    const { GET: androidGET } = await import("../app/.well-known/assetlinks.json/route")
    const get = async (handler: typeof iosGET, url: string): Promise<Answer> => {
      const req = new Request(new URL(url, "http://localhost:3000"))
      const res = await workAsyncStorage.run({ route: url, forceStatic: true } as never, () => handler(req as never, { params: Promise.resolve({}) } as never))
      return { status: res.status, type: res.headers.get("content-type"), cache: res.headers.get("cache-control"), body: await res.json() }
    }
    const both = async () => ({ ios: await get(iosGET, "/.well-known/apple-app-site-association"), android: await get(androidGET, "/.well-known/assetlinks.json") })

    for (const k of NAMES) delete process.env[k]
    const unset = await both()
    Object.assign(process.env, { APNS_TEAM_ID: "ABCDE12345", APNS_BUNDLE_ID: "space.yardstore.app", PLAY_INTEGRITY_PACKAGE_NAME: "space.yardstore.app", PLAY_INTEGRITY_CERT_SHA256: Buffer.from(CERT.replace(/:/g, ""), "hex").toString("base64url") })
    return { unset, set: await both() }
  }

  flow().then(
    (r) => {
      process.stdout.write(`RESULT ${JSON.stringify(r)}\n`)
      process.exit(0)
    },
    (e) => {
      process.stderr.write(`${String(e?.stack ?? e)}\n`)
      process.exit(1)
    },
  )
}
