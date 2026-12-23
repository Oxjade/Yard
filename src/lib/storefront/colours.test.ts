import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import type { StorefrontAccent } from "../data/types"
import { accentHex, CLASSIC_PAGE, contrastRatio, currentLook, ownShopColours, parseShopColour, parseShopColours, resolveShopPalette, sameShopColours, shopColoursOf, shopLooks, shopPaletteOf, typedShopColour } from "./colours"

/* Shop colours (colours.ts): whatever two colours a brand picks, every text the palette names is
 * readable and every button can be seen; the black page gives back today's shop; the looks. */

const hex = (...rgb: number[]) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`

/** Greys (with every step around the point where black and white text tie), the corners and middles of the RGB cube, and the looks' own colours. */
const colours = [
  ...new Set([
    ...Array.from({ length: 18 }, (_, i) => hex(i * 15, i * 15, i * 15)),
    ...Array.from({ length: 12 }, (_, i) => hex(112 + i, 112 + i, 112 + i)),
    ...[0, 128, 255].flatMap((r) => [0, 128, 255].flatMap((g) => [0, 128, 255].map((b) => hex(r, g, b)))),
    ...["#e02020", "#c2410c", "#2f7d4f", "#0a7ea4", "#7a3cff", "#b5179e", "#8a6d3b", "#557a00", "#ff5470", "#f8f8f8", "#101010"],
    ...shopLooks.flatMap((l) => (l.colours ? [l.colours.page, l.colours.main] : [accentHex[l.accent]])),
  ]),
]
const pairs = colours.flatMap((page) => colours.map((main) => ({ page, main })))

function assertReadable(pair: { page: string; main: string }) {
  const p = resolveShopPalette(pair)
  const at = `page ${pair.page} main ${pair.main} → ${JSON.stringify(p)}`
  const atLeast = (min: number, a: string, b: string, what: string) => assert.ok(contrastRatio(a, b) >= min, `${what} is ${contrastRatio(a, b).toFixed(2)}, needs ${min}: ${at}`)

  for (const [key, value] of Object.entries(p)) if (key !== "tone" && value !== null) assert.match(value, /^#[0-9a-f]{6}$/, `${key}: ${at}`)
  assert.equal(p.page, pair.page)
  assert.equal(p.main, pair.main, "a button is exactly what the brand chose")
  for (const on of ["page", "surface", "card", "elevated"] as const) for (const text of ["ink", "ink2", "danger"] as const) atLeast(4.5, p[text], p[on], `${text} on ${on}`)
  assert.ok(contrastRatio(p.ink2, p.page) <= contrastRatio(p.ink, p.page), `ink2 is never louder than ink: ${at}`)
  assert.equal(p.tone, contrastRatio(p.ink, "#ffffff") > contrastRatio(p.ink, "#000000") ? "light" : "dark", at)

  assert.ok(["#080808", "#000000", "#ffffff"].includes(p.onMain), at)
  atLeast(4.5, p.onMain, p.main, "onMain on main")
  atLeast(4.5, p.onMain, p.mainHover, "onMain on mainHover")
  for (const on of ["page", "card"] as const) atLeast(4.5, p.mainText, p[on], `mainText on ${on}`)

  if (contrastRatio(p.main, p.page) < 1.6) {
    assert.ok(p.mainEdge, `a button that melts into the page has an outline: ${at}`)
    atLeast(3, p.mainEdge, p.page, "mainEdge on page")
  } else assert.equal(p.mainEdge, null, at)

  atLeast(1.28, p.line, p.page, "line on page")
  atLeast(1.14, p.lineSoft, p.page, "lineSoft on page")
}

describe("shop colours: the palette", () => {
  it("measures contrast as WCAG does", () => {
    assert.equal(contrastRatio("#000000", "#ffffff"), 21)
    assert.equal(contrastRatio("#ffffff", "#767676").toFixed(2), "4.54")
    assert.equal(contrastRatio("#f5ff00", "#f5ff00"), 1)
  })

  it(`is readable for every one of ${pairs.length} pairs, page === main included`, () => {
    assert.ok(pairs.length > 3000)
    assert.ok(pairs.some((p) => p.page === p.main))
    for (const pair of pairs) assertReadable(pair)
  })

  it("gives back Yard's own black for a black page (the tokens in globals.css)", () => {
    const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8")
    const token = (name: string) => css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6});`))?.[1]
    assert.equal(CLASSIC_PAGE, token("obsidian"))
    for (const accent of ["violet", "acid", "ink"] as const) assert.equal(accentHex[accent], token(accent))
    const p = shopPaletteOf({ accent: "acid", colours: null })
    assert.deepEqual(
      { tone: p.tone, page: p.page, surface: p.surface, card: p.card, elevated: p.elevated, line: p.line, lineSoft: p.lineSoft, ink: p.ink, ink2: p.ink2, main: p.main, onMain: p.onMain, danger: p.danger },
      { tone: "dark", page: token("obsidian"), surface: token("surface"), card: token("card"), elevated: token("elevated"), line: token("line"), lineSoft: token("line-soft"), ink: token("ink"), ink2: token("ink-2"), main: token("acid"), onMain: token("obsidian"), danger: token("danger") },
    )
  })

  it("keeps the brand's colour as text where it already reads, and moves it only as far as needed where it doesn't", () => {
    assert.equal(resolveShopPalette({ page: "#ffffff", main: "#6d19d9" }).mainText, "#6d19d9")
    const acidOnWhite = resolveShopPalette({ page: "#ffffff", main: "#f5ff00" })
    assert.notEqual(acidOnWhite.mainText, acidOnWhite.main)
    assert.ok(contrastRatio(acidOnWhite.mainText, acidOnWhite.card) < 4.8, "no further than it takes")
  })

  it("steps surfaces away from the text on a mid tone, so the text keeps its contrast", () => {
    const p = resolveShopPalette({ page: "#767676", main: "#f5ff00" })
    assert.equal(p.ink, "#000000")
    assert.ok(contrastRatio(p.ink, p.elevated) > contrastRatio(p.ink, p.page))
  })
})

describe("shop colours: what counts as a colour", () => {
  it("takes #rrggbb in any case and nothing else", () => {
    assert.equal(parseShopColour("#F5FF00"), "#f5ff00")
    for (const bad of ["f5ff00", "#fff", "#f5ff0", "#f5ff000", "#f5ff00ff", " #f5ff00", "#f5ff00\n", "red", "rgb(0,0,0)", "#gggggg", "", null, undefined, 0xf5ff00, ["#f5ff00"]]) assert.equal(parseShopColour(bad), null, String(bad))
  })

  it("needs both colours", () => {
    assert.deepEqual(parseShopColours({ page: "#FFFFFF", main: "#080808", extra: 1 }), { page: "#ffffff", main: "#080808" })
    for (const bad of [null, undefined, "#ffffff", {}, { page: "#ffffff" }, { page: "#ffffff", main: "black" }]) assert.equal(parseShopColours(bad), null)
  })

  it("reads a saved config leniently: a broken pair is the classic shop, an unknown accent is violet", () => {
    assert.deepEqual(shopColoursOf({ accent: "ember" }), { accent: "ember", colours: null })
    assert.deepEqual(shopColoursOf({ accent: "toString", colours: { page: "#fff" } }), { accent: "violet", colours: null })
    assert.deepEqual(shopColoursOf(null), { accent: "violet", colours: null })
  })

  it("a typed or pasted code counts with or without #, in any case, with words or spaces round it", () => {
    for (const raw of ["#F5FF00", "f5ff00", " #f5ff00 ", "F5FF00;", "background: #F5ff00;"]) assert.deepEqual(typedShopColour(raw), { text: "#F5FF00", colour: "#f5ff00" }, raw)
    assert.deepEqual(typedShopColour("#f5f"), { text: "#F5F", colour: null })
    assert.deepEqual(typedShopColour("#f5f", true), { text: "#F5F", colour: "#ff55ff" })
    assert.deepEqual(typedShopColour("#f5f0", true), { text: "#F5F0", colour: null })
    assert.deepEqual(typedShopColour("#"), { text: "#", colour: null })
    assert.deepEqual(typedShopColour(""), { text: "", colour: null })
  })

  it("no pair equals null equals absent", () => {
    assert.ok(sameShopColours(null, undefined))
    assert.ok(!sameShopColours(null, { page: "#ffffff", main: "#080808" }))
    assert.ok(sameShopColours({ page: "#ffffff", main: "#080808" }, { page: "#ffffff", main: "#080808" }))
  })
})

describe("shop looks", () => {
  it("start with the six classic black shops, then the film's three", () => {
    const classic = shopLooks.slice(0, 6)
    assert.deepEqual(classic.map((l) => l.accent), Object.keys(accentHex) as StorefrontAccent[])
    assert.ok(classic.every((l) => l.colours === null && l.id === l.accent))
    assert.deepEqual(shopLooks.slice(6, 9).map((l) => l.colours), [
      { page: "#f5ff00", main: "#6d19d9" },
      { page: "#ffffff", main: "#080808" },
      { page: "#ffffff", main: "#9452ff" },
    ])
    assert.ok(shopLooks.slice(6).every((l) => l.colours))
  })

  it("each have their own id, one-word name and colours, and a button that needs no help", () => {
    assert.equal(new Set(shopLooks.map((l) => l.id)).size, shopLooks.length)
    assert.equal(new Set(shopLooks.map((l) => l.name)).size, shopLooks.length)
    for (const l of shopLooks) {
      assert.match(l.name, /^[A-Z][a-z]+$/)
      assert.equal(currentLook(l), l, `${l.name} is found again from what it saves`)
      assert.deepEqual(parseShopColours(l.colours), l.colours)
      assert.equal(shopPaletteOf(l).mainEdge, null, l.name)
    }
  })

  it("a brand's own mix is no look; a coloured look matches whatever accent was saved with it", () => {
    assert.equal(currentLook({ accent: "violet", colours: { page: "#123456", main: "#ffffff" } }), null)
    assert.equal(currentLook({ accent: "rose", colours: { page: "#ffffff", main: "#080808" } })?.name, "Paper")
  })

  it("mixing a ready look by hand picks that look; anything else keeps the accent the shop has", () => {
    const loud = { accent: "violet", colours: { page: "#f5ff00", main: "#6d19d9" } } as const
    assert.deepEqual(ownShopColours({ accent: "violet", colours: { page: "#ffffff", main: "#6d19d9" } }, { main: "#080808" }), { accent: "ink", colours: { page: "#ffffff", main: "#080808" } })
    assert.deepEqual(ownShopColours(loud, { page: "#123456" }), { accent: "violet", colours: { page: "#123456", main: "#6d19d9" } })
  })

  it("a change to a classic shop starts from the yellow buttons it has, whatever its accent", () => {
    assert.deepEqual(ownShopColours({ accent: "aqua", colours: null }, { page: "#10291f" }), { accent: "aqua", colours: { page: "#10291f", main: "#f5ff00" } })
    // Typing what is already there changes nothing.
    assert.deepEqual(ownShopColours({ accent: "aqua", colours: null }, { main: "#f5ff00" }), { accent: "aqua", colours: null })
  })

  it("a black page keeps the buttons the brand chose; only with yellow ones is it a classic shop", () => {
    for (const main of Object.values(accentHex).filter((hex) => hex !== "#f5ff00")) {
      const own = ownShopColours({ accent: "ink", colours: { page: "#ffffff", main } }, { page: "#080808" })
      assert.deepEqual(own, { accent: "ink", colours: { page: "#080808", main } })
      assert.equal(currentLook(own), null)
    }
    assert.deepEqual(ownShopColours({ accent: "rose", colours: { page: "#080808", main: "#9452ff" } }, { main: "#f5ff00" }), { accent: "acid", colours: null })
  })
})
