import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { storefrontBrandFromApi } from "../../lib/api/storefront"

/*
 * The follower count a shop page shows (catalog/public.ts publicStorefront, through the web's
 * mapper) moves with real follows, straight after each one. Run on the real functions in a child
 * under the react-server condition, on a throwaway PGlite data directory (like
 * admin/overview-stats.test.ts).
 */

const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.FOLLOWER_COUNTS_CHILD

type Result = { before: number; followed: number; twice: number; second: number; unfollowed: number; studio: number; other: number }

if (!CHILD) {
  describe("a shop's follower count", () => {
    it("counts real follows on top of the baseline, as they happen", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "yard-followers-"))
      try {
        const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], {
          env: { ...process.env, FOLLOWER_COUNTS_CHILD: "run", NODE_ENV: "test", NODE_TEST_CONTEXT: "", YARD_DATA_DIR: dir, DATABASE_URL: "" },
          encoding: "utf8",
          timeout: 180_000,
        })
        const line = out.trim().split("\n").filter((l) => l.startsWith("{")).pop()
        assert.deepEqual(JSON.parse(line!) as Result, { before: 0, followed: 1, twice: 1, second: 2, unfollowed: 1, studio: 1, other: 40 })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
} else {
  async function run(): Promise<Result> {
    const { db } = await import("../db")
    const { brands, users } = await import("../db/schema")
    const { ownStorefrontContext, publicStorefront } = await import("../catalog/public")
    const { followBrand, unfollowBrand } = await import("./index")
    const d = await db()
    const brand = { city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], timeZone: "Africa/Lagos", reviewStatus: "verified" as const, verified: true }
    await d.insert(brands).values([
      { ...brand, id: "b_fc", handle: "fc", name: "Followed", followersBase: 0 },
      { ...brand, id: "b_fc_other", handle: "fc-other", name: "Other", followersBase: 40 },
    ])
    const shopper = async (id: string) => {
      const [u] = await d.insert(users).values({ id, kind: "shopper", name: id, email: `${id}@example.test` }).returning()
      return { kind: "shopper", userId: u.id, createdAt: u.createdAt, status: "active" } as Parameters<typeof followBrand>[0]
    }
    const [ada, bola] = [await shopper("u_fc_ada"), await shopper("u_fc_bola")]
    const meta = { ipHash: null, userAgent: null }
    // What the page shows: read before each step too, so a memoised count would show up as an old number.
    const shown = async (handle = "fc") => storefrontBrandFromApi((await publicStorefront(handle)).brand as Parameters<typeof storefrontBrandFromApi>[0], null, []).followers

    const before = await shown()
    await followBrand(ada, "b_fc", meta)
    const followed = await shown()
    await followBrand(ada, "b_fc", meta)
    const twice = await shown()
    await followBrand(bola, "b_fc", meta)
    const second = await shown()
    await unfollowBrand(ada, "b_fc", meta)
    const unfollowed = await shown()
    const studio = storefrontBrandFromApi((await ownStorefrontContext("b_fc")).published.brand as Parameters<typeof storefrontBrandFromApi>[0], null, [], "brand").followers
    return { before, followed, twice, second, unfollowed, studio, other: await shown("fc-other") }
  }
  // The public reads start with connection() (requestScope), which needs a request scope: a static
  // work store stands in for one, with AsyncLocalStorage on globalThis first (as in catalog/fresh-sort.test.ts).
  ;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage
  import("next/dist/server/app-render/work-async-storage.external")
    .then(({ workAsyncStorage }) => workAsyncStorage.run({ route: "/api/catalog/storefronts/[handle]", forceStatic: true } as never, run))
    .then(
      (r) => {
        process.stdout.write(`${JSON.stringify(r)}\n`, () => process.exit(0))
      },
      (e) => {
        process.stderr.write(String(e?.stack ?? e))
        process.exit(1)
      },
    )
}
