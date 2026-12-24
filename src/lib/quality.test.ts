import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { cleanApi, cleanFrame, cleanMessage, cleanWhere, failedCode, firstFrame, isBackgroundApi, isFailedCode, namesIn, problemDetail, problemTitle, QUALITY_MAX_API, QUALITY_MAX_MESSAGE, QUALITY_MAX_WHERE, QUALITY_SENT_KINDS, scoreOf, screenReason, tellApart, withoutWords, type BadVisits } from "./quality"
import { screenOf } from "./screens"

describe("cleaning a program's own error text", () => {
  const cleaned: [string, string | null][] = [
    // What it is for: the text stays readable.
    ["Cannot read properties of undefined (reading 'price')", "Cannot read properties of undefined (reading price)"],
    ["Cannot set properties of null (setting 'storeName')", "Cannot set properties of null (setting storeName)"],
    ["undefined is not an object (evaluating 'e.items[0].title')", "undefined is not an object (evaluating title)"],
    ['can\'t access property "price", e is undefined', "can't access property price, e is undefined"],
    ["Cannot destructure property 'price' of 'e.item' as it is undefined.", "Cannot destructure property price of … as it is undefined."],
    // A property that isn't a plain word may be anything somebody looked up.
    ["Cannot read properties of undefined (reading 'Ada Obi')", "Cannot read properties of undefined (reading …)"],
    ["Cannot read properties of undefined (reading 'ada.okafor')", "Cannot read properties of undefined (reading …)"],
    ["Cannot read properties of undefined (reading 'ord_9x2')", "Cannot read properties of undefined (reading …)"],
    ["undefined is not an object (evaluating 'e.items[0]')", "undefined is not an object (evaluating …)"],
    ["Cannot read properties of undefined (reading 'eyJhbGciOiJIUzI')", "Cannot read properties of undefined (reading …)"],
    ['can\'t access property "QmFzZXNpeHR5Rm", e is undefined', "can't access property …, e is undefined"],
    ["Cannot read properties of null (reading 'innerHTML')", "Cannot read properties of null (reading innerHTML)"],
    // What an engine repeats of the text it was given, with that text's own quotes in it.
    ['Unexpected token \'K\', "["Ada Obi",Kemi]" is not valid JSON', "Unexpected token … is not valid JSON"],
    ['Unexpected token \'K\', ..."},{"name":Kemi Bello"... is not valid JSON', "Unexpected token … is not valid JSON"],
    ["Invalid regular expression: /(ada obi/: Unterminated group", "Invalid regular expression: …: Unterminated group"],
    ["Cannot use 'in' operator to search for 'items' in Ada Obi, Lekki", "Cannot use … operator to search for …"],
    ["Can't find variable: Intl", "Can't find variable: Intl"],
    ["Minified React error #418; visit https://react.dev/errors/418?args[]=HTML&args[]= for the full message", "Minified React error #418; visit https://react.dev/errors/418?… for the full message"],
    ["Loading chunk 12 failed after 300 ms", "Loading chunk 12 failed after 300 ms"],
    ["kotlinx.coroutines.TimeoutCancellationException: Timed out waiting for 8000 ms", "kotlinx.coroutines.TimeoutCancellationException: Timed out waiting for … ms"],
    // E-mails and phone numbers, however they are written.
    ["No user ada.obi+shop@mail.example.ng", "No user …"],
    ["to <ada@example.test> failed", "to <…> failed"],
    ["Call +234 803 123 4567 now", "Call … now"],
    ["Call 0803-123-4567, or (0803) 123 4567", "Call …, or (…"],
    ["Call 080\u200b312\u200b34567 now", "Call … now"],
    ["Call ０８０３１２３４５６７ now", "Call … now"],
    ["Call ٠٨٠٣١٢٣٤٥٦٧ now", "Call … now"],
    ["No user ada.okafor%40gmail.com", "No user …"],
    ["No user ada.okafor%2540gmail.com here", "No user … here"],
    ["search=Ada%20Okafor failed", "search=… failed"],
    ["No user ada\\u0040example.test here", "No user … here"],
    ["No user ada @ example.test here", "No user … here"],
    ["Call 0803 – 123 – 4567, 0803·123·4567 or 234_803_123_4567 now", "Call … or … now"],
    ["Call 0803,123,4567 now", "Call … now"],
    // Anything in quotes, whatever the quotes.
    ['Unexpected token "Ada Obi" in JSON', "Unexpected token … in JSON"],
    ["Bad value `12 Allen Avenue`", "Bad value …"],
    ["Bad value “Ada” and ‘Obi’ and «Eko»", "Bad value … and … and …"],
    ["No shop called 'Ada's Bags' here", "No shop called … here"],
    ["Bad ”Ada Obi” and »Kemi« and ’Obi’ here", "Bad … and … and … here"],
    ["Bad ‹Ada› and ‚Obi‘ and 「Kemi」 here", "Bad … and … and … here"],
    ["Said ‘she said ‹Ada› twice’ today", "Said … today"],
    ["'one''two' three", "… three"],
    ['{"name":"Ada","phone":null}', "{…:null}"],
    ['{\\"name\\":\\"Ada Obi\\"}', "{…}"],
    ['Said "she said \\"Ada\\" twice" today', "Said … today"],
    // A quote left open was cut there, so what follows it is still a quote.
    ['Unexpected end of "Ada Obi, 12 All', "Unexpected end of …"],
    ["Unexpected end of 'Ada Obi, 12 All", "Unexpected end of …"],
    // Numbers of four digits or more, addresses, ids and tokens.
    ["Order 48213 costs 12,500 or 1250.50, not 999", "Order … costs … or …, not 999"],
    ["GET /shop?q=red+shoes failed", "GET /shop?… failed"],
    ["Open https://yard.ng/auth/magic#token=abc now", "Open https://yard.ng/auth/… now"],
    // Which piece, shop, order or person an address names.
    ["GET https://yard.ng/brands/ada-okafor failed", "GET https://yard.ng/brands/… failed"],
    ["Page changed from static to dynamic at runtime /products/adas-wedding-dress, reason: cookies", "Page changed from static to dynamic at runtime /products/…, reason: cookies"],
    ["at /you/orders/abc: gone", "at /you/… gone"],
    ["No page /adaeze-okafor here", "No page /… here"],
    ["see /api/orders/ord_9x?as=ada, then /api/catalog/products/boxy-tee", "see /api/orders/[id]?… then /api/catalog/products/[id]"],
    ["key brands/ada-okafor missing", "key brands/… missing"],
    ["GET yard.ng/brands/ada-okafor failed", "GET yard.ng/brands/… failed"],
    ["Failed to load chunk /_next/static/chunks/0-gkyjtqxe_9r.js", "Failed to load chunk /_next/…"],
    ["text/plain and/or 1/2, /bag: gone, / too", "text/plain and/or 1/2, /bag: gone, / too"],
    // Keys and passwords, however short.
    ["Bearer abcdefghijklmnop", "Bearer …"],
    ["Bad key sk_live_abcdefghij", "Bad key …"],
    ["password=hunter and access_token: abc", "password=… and access_token: …"],
    ["Authorization: Basic YWRhOm5v", "Authorization: …"],
    ["connect ECONNREFUSED 10.0.0.5:5432", "connect ECONNREFUSED …"],
    ["from 2001:db8::ff00:42:8329 refused", "from … refused"],
    ["Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0", "Bearer …"],
    ["session 3f2504e0-4f89-41d3-9a0c-0305e82c3301 gone", "session … gone"],
    ["Order ord_mjx3k2a9Qw missing", "Order … missing"],
    ["at 0x7ffee4c2 in thread 1", "at … in thread 1"],
    // One line, nothing hidden.
    ["  two\n\nlines\u0000 and\ttabs ", "two lines and tabs"],
    ["", null],
    [" \n ", null],
  ]
  for (const [raw, want] of cleaned) it(JSON.stringify(raw).slice(0, 90), () => assert.equal(cleanMessage(raw), want))

  it("cleaning again changes nothing", () => {
    for (const [raw] of cleaned) {
      const once = cleanMessage(raw)
      assert.equal(cleanMessage(once), once, raw)
    }
  })

  it("keeps 200 characters, and never the half of something cut off", () => {
    assert.equal(cleanMessage("word ".repeat(200))!.length <= QUALITY_MAX_MESSAGE, true)
    const long = cleanMessage(`${"a ".repeat(99)}ada.obi@example.test`)!
    assert.ok(!long.includes("ada"), long)
    // A text cut at 1,000 characters in the middle of an address loses that half too.
    assert.ok(!cleanMessage(`${'"x" '.repeat(248)}call ada.obi@example.test`)!.includes("ada"))
  })

  it("text that isn't text is nothing, and rubbish is quick", () => {
    for (const v of [null, undefined, 7, {}, ["a"]]) assert.equal(cleanMessage(v), null)
    const started = performance.now()
    for (const s of ["/", "?", "'", '"', "a@", "1 ", "a_", "…", "((", "a/b?", "“„«‘", "aB", "0:"]) cleanMessage(s.repeat(4000))
    assert.ok(performance.now() - started < 500)
  })

  it("HTML stays plain text", () => assert.equal(cleanMessage("<img src=x onerror=alert(1)>"), "<img src=x onerror=alert(1)>"))
})

describe("a property's name", () => {
  const read = (word: string) => `Cannot read properties of undefined (reading ${word})`
  it("goes when the address names it, on a page or in the API", () => {
    for (const address of ["/brands/adaeze", "/products/adaeze-bag?x=1", "/shop?q=red+Adaeze", "/api/catalog/storefronts/adaeze", "/api/search?q=adaeze"]) assert.equal(withoutWords(read("adaeze"), namesIn(address)), read("…"), address)
    for (const address of ["/products", "/products/boxy-tee", "/api/catalog/products/boxy-tee", "/"]) assert.equal(withoutWords(read("products"), namesIn(address)), read("products"), address)
    assert.equal(withoutWords(null, "ada"), null)
  })
})

describe("addresses of Yard's API", () => {
  it("an id or a name becomes [id], and the query goes", () => {
    assert.equal(cleanApi("GET /api/bag"), "GET /api/bag")
    assert.equal(cleanApi("get /api/orders/ord_9x2?as=shopper#x"), "GET /api/orders/[id]")
    assert.equal(cleanApi("GET /api/catalog/products/boxy-tee"), "GET /api/catalog/products/[id]")
    assert.equal(cleanApi("GET /api/catalog/storefronts/lagos-loom/collections/summer"), "GET /api/catalog/storefronts/[id]/collections/[id]")
    assert.equal(cleanApi("GET /api/orders/[id]"), "GET /api/orders/[id]")
    assert.equal(cleanApi("GET /api/orders/Ada%20Obi/"), "GET /api/orders/[id]")
    assert.ok(cleanApi(`GET /api/${"aa/".repeat(300)}`)!.length <= QUALITY_MAX_API)
  })

  it("anything else is refused", () => {
    for (const v of ["/api/bag", "GET https://evil.example/api/bag", "GET /apis", "FETCH /api/bag", "GET //api/bag", 7, null, ""]) assert.equal(cleanApi(v), null, String(v))
  })

  it("every address the site has reads the same whichever piece, shop or order it is about", () => {
    const root = path.join(process.cwd(), "src/app/api")
    const wrong: string[] = []
    let n = 0
    const walk = (dir: string, parts: string[]) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(dir, e.name), [...parts, e.name])
        else if (e.name === "route.ts") {
          n++
          // Words the program itself puts there (which provider, which step) stay; everything else is an id or a name.
          const fixed = /^\[(provider|surface|action|step)\]$/
          const sample = parts.map((p) => (fixed.test(p) ? "google" : p === "[slug]" || p === "[handle]" || p === "[collection]" ? "boxy-tee" : p.startsWith("[") ? "x_9k2" : p))
          const want = parts.map((p) => (fixed.test(p) ? "google" : p.startsWith("[") ? "[id]" : p))
          const got = cleanApi(`GET /api/${sample.join("/")}`)
          if (got !== `GET /api/${want.join("/")}`.replace(/\/$/, "")) wrong.push(`${parts.join("/")} → ${got}`)
        }
      }
    }
    walk(root, [])
    assert.ok(n > 300)
    assert.deepEqual(wrong, [])
  })
})

describe("where in the program", () => {
  it("keeps the file and line, or the type and method; of a built file the exact place", () => {
    const frames: [string, string | null][] = [
      ["src/lib/cart.ts:41", "src/lib/cart.ts:41"],
      ["at addToBag (/home/ada/yard/src/lib/cart.ts:41:7)", "src/lib/cart.ts:41"],
      ["at /srv/yard/src/app/(market)/products/[slug]/page.tsx:12:3", "src/app/(market)/products/[slug]/page.tsx:12"],
      ["C:\\Users\\Ada\\yard\\src\\lib\\cart.ts:41", "src/lib/cart.ts:41"],
      ["load@https://yard.ng/_next/static/chunks/0-gkyjtqxe_9r.js?dpl=abc:1:2345", "0-gkyjtqxe_9r.js:1:2345"],
      ["0-gkyjtqxe_9r.js:1:2345", "0-gkyjtqxe_9r.js:1:2345"],
      ["https://yard.ng/_next/static/chunks/app-page-0a1b2c3d4e5f6a7b.js:1:2345", "app-page-0a1b2c3d4e5f6a7b.js:1:2345"],
      ["at n (/srv/.next/server/chunks/ssr/[root-of-the-server]__0--or7vwwjygz._.js:2:991)", "[root-of-the-server]__0--or7vwwjygz._.js:2:991"],
      ["BagViewModel.kt:123", "BagViewModel.kt:123"],
      ["BagView.load", "BagView.load"],
      ["com.yard.bag.BagViewModel$load$1.invokeSuspend", "com.yard.bag.BagViewModel$load$1.invokeSuspend"],
      ["BagView.load() + 212", "BagView.load"],
      ["0x00000001045c2f1c BagView.load + 212", "BagView.load"],
      ["0x00000001045c2f1c", null],
      ["/Users/ada/secret notes", null],
      ["at x (/srv/node_modules/react/index.js:1:2)", null],
      ["at process.processTicksAndRejections (node:internal/process/task_queues:105:5)", null],
      ["at Array.map (<anonymous>)", null],
      ["ada@example.test:12", null],
      ["<script>alert(1)</script>", null],
      ["", null],
    ]
    for (const [raw, want] of frames) assert.equal(cleanFrame(raw), want, raw)
  })

  it("the first frame is the same in every build", () => {
    assert.equal(firstFrame("0-gkyjtqxe_9r.js:1:2345, 1mnyjtqxe_9r2.js:1:9"), "chunk.js")
    assert.equal(firstFrame("abcdefghijklm.js:7:9"), "chunk.js", "a hash of letters only")
    assert.equal(firstFrame("app-page-0a1b2c3d4e5f6a7b.js:1:2345"), "app-page.js")
    assert.equal(firstFrame("[root-of-the-server]__0--or7vwwjygz._.js:2:991"), "[root-of-the-server].js")
    assert.deepEqual(["src/lib/cart.ts:41, src/b.ts:2", "BagView.load, Bag.b", null].map(firstFrame), ["src/lib/cart.ts:41", "BagView.load", null])
  })

  it("three frames at most, on lines or with commas", () => {
    assert.equal(cleanWhere("a.ts:1\nb.ts:2\nc.ts:3\nd.ts:4"), "a.ts:1, b.ts:2, c.ts:3")
    assert.equal(cleanWhere("a.ts:1, 12 Allen Avenue, b.ts:2"), "a.ts:1, b.ts:2")
    assert.equal(cleanWhere("Bag.a < Bag.b"), "Bag.a, Bag.b")
    assert.equal(cleanWhere(cleanWhere("a.ts:1\nb.ts:2")), "a.ts:1, b.ts:2")
    assert.ok(cleanWhere(`${"a".repeat(130)}.ts:1\n${"b".repeat(130)}.ts:2`)!.length <= QUALITY_MAX_WHERE)
    for (const v of ["12 Allen Avenue", "", null, 7]) assert.equal(cleanWhere(v), null)
  })
})

describe("plain words", () => {
  const say = (kind: Parameters<typeof problemTitle>[0]["kind"], page: string, over: object = {}) => problemTitle({ kind, screen: screenOf(page), code: null, api: null, devices: ["phone"], ...over })
  it("says what happened, where", () => {
    assert.equal(say("crash", "/products/x", { devices: ["iphone_app"] }), "Product page broke on the iPhone app")
    assert.equal(say("crash", "/products/x", { devices: ["phone", "desktop"] }), "Product page broke on the website")
    assert.equal(say("crash", "/products/x", { devices: ["phone", "android_app"] }), "Product page broke")
    assert.equal(say("failed", "/products/x", { code: "http_500", api: "POST /api/cart/lines" }), "Adding to the bag failed on the Product page")
    assert.equal(say("failed", "/", { code: "timeout", api: "GET /api/something/new" }), "Loading “something new” failed on Home")
    assert.equal(say("failed", "/bag", { code: "http_500", api: "GET /api/studio/setup/[id]/check-list" }), "Loading “setup check list” failed on the Bag page")
    assert.equal(say("failed", "/bag", { code: "http_500", api: "POST /api/[id]" }), "Saving something failed on the Bag page")
    assert.equal(say("failed", "/nowhere", { code: "network" }), "Loading something failed on another page")
    assert.equal(say("slow", "/brands/x", { code: "screen" }), "Shop page took too long")
    assert.equal(say("slow", "/brands/x", { code: "request", api: "GET /api/search" }), "Searching took too long on the Shop page")
    assert.equal(say("frozen", "/bag", { devices: ["android_app"] }), "Bag page froze on the Android app")
    assert.equal(say("stuck", "/checkout"), "Taps did nothing on the Checkout page")
    assert.equal(say("photo", "/brands/x"), "A photo didn't load on the Shop page")
    assert.equal(say("error", "/you/orders/1"), "Something went wrong on the Order page")
    assert.equal(say("server", "/products/x"), "Product page failed on Yard's server")
    assert.equal(problemTitle({ kind: "server", screen: null, code: null, api: "GET /api/cart", devices: [] }), "Opening the bag failed on Yard's server")
  })

  it("tells problems with the same title apart", () => {
    const detail = (over: Partial<Parameters<typeof problemDetail>[0]>) => problemDetail({ code: null, api: null, message: null, where: null, ...over })
    assert.equal(detail({ code: "http_503", api: "GET /api/cart" }), "Loading “cart” · Yard's server answered with error 503")
    assert.equal(detail({ code: "timeout", api: "DELETE /api/wishlist/[id]" }), "Removing “wishlist” · No answer in time")
    assert.equal(detail({ code: "network" }), "No answer from Yard")
    assert.equal(detail({ code: "type_error", message: "x is not a function", where: "a.js:1:2" }), "x is not a function")
    assert.equal(detail({ code: "sigabrt", where: "BagView.load, Bag.b" }), "BagView.load")
    assert.deepEqual([detail({ code: "sigabrt" }), detail({})], ["sigabrt", null])
    const row = (title: string, over: Partial<Parameters<typeof problemDetail>[0]> = {}) => ({ title, code: null, api: null, message: null, where: null, ...over })
    assert.deepEqual(tellApart([]), [])
    assert.deepEqual(tellApart([row("A", { message: "x is null" }), row("B", { message: "x is null" }), row("B", { message: "y is null" })]), [null, "x is null", "y is null"])
    // The same words from two places, or of two classes.
    const broke = (where: string | null, code: string | null = null) => row("B", { message: "x is null", where, code })
    assert.deepEqual(tellApart([broke("a.js:1:2, b.js:1:3"), broke("c.js:1:9")]), ["x is null · a.js:1:2", "x is null · c.js:1:9"])
    assert.deepEqual(tellApart([broke(null), broke(null, "type_error")]), ["x is null", "x is null · type_error"])
    assert.deepEqual(tellApart([row("B"), row("B", { code: "sigabrt" })]), [null, "sigabrt"])
  })

  it("gives a screen's main reason", () => {
    const bad = (over: Partial<BadVisits>): BadVisits => ({ ...(Object.fromEntries(QUALITY_SENT_KINDS.map((k) => [k, 0])) as BadVisits), ...over })
    assert.equal(screenReason(100, bad({ slow: 20, failed: 3 })), "Slow for 1 in 5 visits")
    assert.equal(screenReason(100, bad({ failed: 50 })), "Something failed for 1 in 2 visits")
    assert.equal(screenReason(100, bad({ crash: 70 })), "Broke for most visits")
    assert.equal(screenReason(100, bad({ slow: 100 })), "Slow for nearly every visit")
    assert.equal(screenReason(100, bad({})), null)
    assert.equal(screenReason(0, bad({})), null)
  })

  it("the score is the share that went well, and 100 only when all did", () => {
    assert.deepEqual([scoreOf(94, 100), scoreOf(0, 9), scoreOf(9, 9), scoreOf(999, 1000), scoreOf(0, 0)], [94, 0, 100, 99, null])
  })
})

it("only a real fault has a failed code", () => {
  assert.deepEqual([500, 503, 599, 408, 429].map(failedCode), ["http_500", "http_503", "http_599", "http_408", "http_429"])
  assert.deepEqual([200, 400, 401, 403, 404, 409, 422, 600].map(failedCode), Array(8).fill(null))
  for (const c of ["http_500", "http_408", "timeout", "network"]) assert.equal(isFailedCode(c), true)
  for (const c of ["http_404", "http_5000", "offline", null]) assert.equal(isFailedCode(c), false)
  for (const path of ["/api/realtime/market", "/api/app/attest", "/api/app/attest/challenge"]) assert.equal(isBackgroundApi(path), true, path)
  for (const path of ["/api/cart", "/api/app", "/api/app/attestation"]) assert.equal(isBackgroundApi(path), false, path)
})
