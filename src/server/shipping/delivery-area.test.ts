import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

/**
 * The server's delivery area (delivery-area.ts) is "server-only", so it runs in a child with the
 * react-server condition, under the env each case sets. The pure rules are in
 * src/lib/delivery-area.test.ts.
 */
const SELF = fileURLToPath(import.meta.url)
const CHILD = process.env.DELIVERY_AREA_CHILD === "1"

function run(countries: string | undefined) {
  const env: NodeJS.ProcessEnv = { ...process.env, DELIVERY_AREA_CHILD: "1", NODE_ENV: "test", NODE_TEST_CONTEXT: "" }
  if (countries === undefined) delete env.YARD_DELIVERY_COUNTRIES
  else env.YARD_DELIVERY_COUNTRIES = countries
  const out = execFileSync(process.execPath, ["--conditions=react-server", "--import", "tsx", SELF], { env, encoding: "utf8", timeout: 60_000 })
  const line = out.split("\n").find((l) => l.startsWith("RESULT "))
  assert.ok(line, `child printed no result:\n${out.slice(-2000)}`)
  return JSON.parse(line.slice(7)) as Awaited<ReturnType<typeof child>>
}

if (!CHILD) {
  describe("server delivery area (YARD_DELIVERY_COUNTRIES)", () => {
    it("defaults to Nigeria: a checkout to the US is refused with 409 and the reason, Nigeria passes", () => {
      const r = run(undefined)
      assert.deepEqual(r.countries, ["NG"])
      assert.deepEqual(r.us, { status: 409, code: "conflict", message: "Yard delivers within Nigeria only for now.", fields: { "shipTo.country": "Yard delivers within Nigeria only for now." } })
      assert.equal(r.ng, null)
      assert.equal(r.reasonUs, "Yard delivers within Nigeria only for now.")
      assert.equal(r.reasonNg, null)
    })

    it("follows the setting: NG,GH delivers to Ghana too and words the reason from the list", () => {
      const r = run("NG,GH")
      assert.deepEqual(r.countries, ["NG", "GH"])
      assert.equal(r.gh, null)
      assert.equal(r.us?.message, "Yard delivers to Nigeria and Ghana only for now.")
    })

    it("ignores codes that aren't Yard markets", () => {
      assert.deepEqual(run("NG,XX").countries, ["NG"])
    })
  })
}

async function child() {
  const { HttpError } = await import("../http/errors")
  const { assertDeliversTo, deliveryCountries, outsideDeliveryReason } = await import("./delivery-area")
  const refusal = (c: string) => {
    try {
      assertDeliversTo(c)
      return null
    } catch (e) {
      if (!(e instanceof HttpError)) throw e
      return { status: e.status, code: e.code, message: e.message, fields: e.fields }
    }
  }
  return { countries: deliveryCountries(), us: refusal("US"), ng: refusal("NG"), gh: refusal("GH"), reasonUs: outsideDeliveryReason("US"), reasonNg: outsideDeliveryReason("NG") }
}

if (CHILD) {
  child().then(
    (r) => process.stdout.write(`RESULT ${JSON.stringify(r)}\n`),
    (e) => {
      process.stderr.write(String(e?.stack ?? e))
      process.exit(1)
    },
  )
}
