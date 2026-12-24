import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { QUALITY_MAX_BODY, type QualityProblem, type QualityVisit } from "./quality"
import { errorCode, errorFacts, isMissingChunk, isNoise, ownFrames, qualityBodies } from "./quality-web"

const SITE = "https://yard.ng"
const chunk = (n: number, at = "1:2345") => `${SITE}/_next/static/chunks/0a1b2c3d4e5f${n}.js:${at}`
const thrown = (name: string, message: string, stack?: string) => Object.assign(new Error(message), { name, stack })

describe("whose error it is", () => {
  it("reads the stacks of Chrome, Safari and Firefox", () => {
    const chrome = `TypeError: x is undefined\n    at load (${chunk(1)})\n    at async ${chunk(2)}\n    at Array.map (<anonymous>)`
    const safari = `load@${chunk(1)}\n@${chunk(2)}\n[native code]`
    const firefox = `load@${chunk(1)}\nonClick/<@${chunk(2)}\n`
    for (const stack of [chrome, safari, firefox]) assert.equal(ownFrames(stack, SITE), `${chunk(1)}\n${chunk(2)}`)
  })
  it("keeps the nearest three frames, of Yard's code only", () => {
    const stack = ["Error", `    at a (${chunk(1)})`, "    at b (https://example.com/tag.js:1:1)", ...[2, 3, 4].map((n) => `    at c (${chunk(n)})`)].join("\n")
    assert.equal(ownFrames(stack, SITE), [1, 2, 3].map((n) => chunk(n)).join("\n"))
  })
  it("leaves out what started somewhere else", () => {
    for (const first of [
      "    at f (chrome-extension://abcdefgh/content.js:1:1)",
      "f@safari-web-extension://1-2-3/content.js:1:1",
      "f@moz-extension://1-2-3/content.js:1:1",
      "    at f (https://example.com/tag.js:1:1)",
      // Put in the page by an in-app browser: the page itself is the file.
      `    at f (${SITE}/products/boxy-tee:1:1)`,
    ])
      assert.equal(ownFrames(`Error: x\n${first}\n    at g (${chunk(1)})`, SITE), null)
    for (const stack of [undefined, null, "", "Error: x", "    at Array.map (<anonymous>)", `Error: see ${SITE}/_next/a.js`]) assert.equal(ownFrames(stack, SITE), null)
  })
})

describe("what is told about an error", () => {
  it("its class, cleaned text and the exact place in the built file, without the address", () => {
    const e = thrown("TypeError", 'Cannot read "Ada Obi" of undefined, ada@example.com', `TypeError: x\n    at load (${SITE}/_next/static/chunks/src_lib_cart_ts_0a1b2c3d4e5f6.js:41:7)`)
    const facts = errorFacts(e, SITE)
    assert.equal(facts.code, "type_error")
    assert.equal(facts.message, "Cannot read … of undefined, …")
    assert.equal(facts.where, "src_lib_cart_ts_0a1b2c3d4e5f6.js:41:7")
  })
  it("a property's name, unless it is a word the person typed or opened", () => {
    const message = (word: string, words: string) => errorFacts(thrown("TypeError", `Cannot read properties of undefined (reading '${word}')`), SITE, "", words).message
    assert.equal(message("price", "/boxy-tee red shoes"), "Cannot read properties of undefined (reading price)")
    for (const words of ["/adaeze", "/adaeze-store?", "red ADAEZE shoes"]) assert.equal(message("adaeze", words), "Cannot read properties of undefined (reading …)", words)
  })
  it("uses the place the browser gives when nothing was thrown with a stack", () => {
    assert.equal(errorFacts({ message: "Out of memory" }, SITE, chunk(1, "7:9")).where, "0a1b2c3d4e5f1.js:7:9")
    assert.equal(errorFacts({ message: "Script error." }, SITE, ":0").where, null)
  })
  it("survives anything thrown", () => {
    for (const e of [null, undefined, "text", 5, {}, { message: 5, stack: {} }]) assert.deepEqual(errorFacts(e, SITE), { code: null, message: null, where: null })
  })
  it("names the class only when it says something", () => {
    assert.equal(errorCode(thrown("Error", "x")), null)
    assert.equal(errorCode(thrown("InvalidStateError", "x")), "invalid_state_error")
    assert.equal(errorCode(thrown("Ada Obi", "x")), null)
  })
})

describe("errors that are nobody's fault", () => {
  it("skips cancelled work, failed requests, the browser's own notes and what Next does on purpose", () => {
    for (const e of [
      thrown("AbortError", "signal is aborted without reason"),
      thrown("ApiError", "Something went wrong."),
      thrown("NotAllowedError", "play() failed"),
      { message: "ResizeObserver loop completed with undelivered notifications." },
      thrown("TypeError", "Failed to fetch"),
      thrown("TypeError", "Load failed"),
      thrown("TypeError", "NetworkError when attempting to fetch resource."),
      Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" }),
      thrown("Error", "Minified React error #418; visit https://react.dev/errors/418"),
    ])
      assert.equal(isNoise(e), true, String(e.message))
    for (const e of [thrown("TypeError", "x is not a function"), thrown("Error", "Minified React error #310; visit https://react.dev/errors/310"), "text", null]) assert.equal(isNoise(e), false)
  })
  it("knows a missing part of the site from any other error", () => {
    for (const e of [thrown("ChunkLoadError", "x"), thrown("Error", "Failed to load chunk /_next/static/chunks/a.js"), thrown("TypeError", "Failed to fetch dynamically imported module: x"), thrown("TypeError", "Importing a module script failed.")]) assert.equal(isMissingChunk(e), true)
    for (const e of [thrown("TypeError", "x is not a function"), null, "text"]) assert.equal(isMissingChunk(e), false)
  })
})

describe("a report", () => {
  const visit = (n: number): QualityVisit => ({ path: `/products/piece-${n}`, ms: 900, seconds: 12, bad: [] })
  const problem = (n: number, message = "x"): QualityProblem => ({ kind: "error", path: "/bag", code: `e${n}`, api: null, message, where: "a.js:1", killed: false })
  const read = (bodies: string[]) => bodies.map((b) => JSON.parse(b) as { visits: QualityVisit[]; problems: QualityProblem[] })

  it("is nothing when there is nothing to tell", () => assert.deepEqual(qualityBodies([], []), []))
  it("holds at most 20 of each, in order, and loses none", () => {
    const visits = Array.from({ length: 45 }, (_, i) => visit(i))
    const problems = Array.from({ length: 21 }, (_, i) => problem(i))
    const bodies = read(qualityBodies(visits, problems))
    assert.ok(bodies.every((b) => b.visits.length <= 20 && b.problems.length <= 20))
    assert.deepEqual(bodies.flatMap((b) => b.visits), visits)
    assert.deepEqual(bodies.flatMap((b) => b.problems), problems)
  })
  it("stays under the size limit in bytes, not letters", () => {
    const problems = Array.from({ length: 20 }, (_, i) => problem(i, "ọ".repeat(200)))
    const bodies = qualityBodies([visit(1)], problems)
    assert.ok(bodies.length > 1)
    for (const b of bodies) assert.ok(new TextEncoder().encode(b).length <= QUALITY_MAX_BODY)
    assert.deepEqual(read(bodies).flatMap((b) => b.problems), problems)
  })
})
