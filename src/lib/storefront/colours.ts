/**
 * A shop's own colours: the two a brand picks (the page and its buttons) and every other colour
 * its shop page, collection pages and product pages need, worked out from those two so text stays
 * readable whatever they pick. The looks offered in Studio are here too. Used by the web pages,
 * the Studio editor, the API the apps read and `tsx --test`. Pure: no "server-only", no React.
 *
 * Only the pair is stored (StorefrontConfig.colours). The palette is always worked out again, so a
 * better rule here reaches every shop at once. No pair = the classic black shop with its accent.
 */
import type { ShopColourPair, StorefrontAccent } from "@/lib/data/types"

export type { ShopColourPair }

/** Every colour a coloured shop is drawn with, all "#rrggbb". Text pairs are at least 4.5:1. */
export type ShopPalette = {
  /** "light" when the text is dark (the status bar and `color-scheme` follow it). */
  tone: "light" | "dark"
  /** What the brand picked. */
  page: string
  /** Text, and quieter text: both readable on page, surface, card and elevated. */
  ink: string
  ink2: string
  surface: string
  card: string
  elevated: string
  /** Hairlines on the page. */
  line: string
  lineSoft: string
  /** What the brand picked for its buttons, exactly. */
  main: string
  /** Text and icons on `main`: black or white. */
  onMain: string
  /**
   * `main` while a pointer is on it: 85% of it over the page, or a step the other way when that
   * would make `onMain` hard to read (mid tones, where neither black nor white passes on both).
   */
  mainHover: string
  /** `main` as text on the page or a card: moved towards `ink` only as far as it needs. */
  mainText: string
  /** An outline for `main` when it is too close to the page to be seen, else null. */
  mainEdge: string | null
  danger: string
}

/* ---------- Reading what was saved or sent ---------- */

const HEX = /^#[0-9a-f]{6}$/i

/** "#RRGGBB" in any case as "#rrggbb"; null for anything else (short hex, names, rgb(), alpha). */
export function parseShopColour(value: unknown): string | null {
  return typeof value === "string" && HEX.test(value) ? value.toLowerCase() : null
}

/**
 * A colour being typed or pasted: with or without "#", any case, with stray spaces or words around
 * it. `text` is what the box should show; `colour` is set once the code is whole. With `short`
 * (the seller has left the box), "#abc" counts as "#aabbcc".
 */
export function typedShopColour(raw: string, short = false): { text: string; colour: string | null } {
  const digits = /#([0-9a-f]{6})(?![0-9a-f])/i.exec(raw)?.[1] ?? raw.replace(/[^0-9a-f]/gi, "").slice(0, 6)
  const whole = short && digits.length === 3 ? digits.replace(/./g, "$&$&") : digits
  return { text: digits || raw.includes("#") ? `#${digits.toUpperCase()}` : "", colour: parseShopColour(`#${whole}`) }
}

/** A saved or sent pair, normalised; null when there is none or either colour isn't valid. */
export function parseShopColours(value: unknown): ShopColourPair | null {
  if (!value || typeof value !== "object") return null
  const { page, main } = value as { page?: unknown; main?: unknown }
  const pair = { page: parseShopColour(page), main: parseShopColour(main) }
  return pair.page && pair.main ? { page: pair.page, main: pair.main } : null
}

export function sameShopColours(a: ShopColourPair | null | undefined, b: ShopColourPair | null | undefined) {
  return a && b ? a.page === b.page && a.main === b.main : !a && !b
}

/* ---------- Colour arithmetic (sRGB, WCAG 2 contrast) ---------- */

const BLACK = "#000000"
const WHITE = "#ffffff"
/** Yard's own black and off-white (globals.css --color-obsidian, --color-ink), used wherever they are readable enough. */
const OBSIDIAN = "#080808"
const OFF_WHITE = "#f5f5f5"
const DANGER = "#ff5470"

const linear = Array.from({ length: 256 }, (_, i) => {
  const c = i / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
})

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]

function luminance(hex: string) {
  const [r, g, b] = channels(hex)
  return 0.2126 * linear[r] + 0.7152 * linear[g] + 0.0722 * linear[b]
}

/** WCAG contrast ratio of two "#rrggbb" colours, 1 to 21. */
export function contrastRatio(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** `amount` (0–1) of the way from one colour to another: what `to` at that opacity over `from` paints. */
function mix(from: string, to: string, amount: number) {
  const [a, b] = [channels(from), channels(to)]
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * amount).toString(16).padStart(2, "0")).join("")}`
}

const lowest = (colour: string, on: string[]) => Math.min(...on.map((c) => contrastRatio(colour, c)))

/** `from`, moved towards `to` only as far as it takes to reach `min` on every one of `on`. */
function towards(from: string, to: string, on: string[], min: number) {
  for (let step = 0; step < 100; step++) {
    const c = mix(from, to, step / 100)
    if (lowest(c, on) >= min) return c
  }
  return to
}

/* ---------- The palette ---------- */

/** WCAG AA for text. */
const TEXT = 4.5
/** What an outline or icon needs. */
const EDGE = 3
/** Below this a button melts into the page. */
const SEEN = 1.6

/*
 * How far each colour sits from the page. The steps are the ones Yard's own black theme has
 * (#080808 → #0f0f0f, #131313, #1b1b1b, #242424, #1a1a1a, #858585 in globals.css), so a black page
 * gives back exactly today's shop.
 */
const SURFACE = 0.03
const CARD = 0.0465
const ELEVATED = 0.08
const LINE = { amount: 0.118, min: 1.28 }
const LINE_SOFT = { amount: 0.076, min: 1.14 }
/** The quietest second text gets, and the contrast it keeps when the page allows it. */
const QUIET = { amount: 0.473, min: 4.6 }
/** Contrast the text needs on every surface before surfaces may move towards it. */
const SPARE = 5.5

export function resolveShopPalette({ page, main }: ShopColourPair): ShopPalette {
  const darkInk = contrastRatio(BLACK, page) >= contrastRatio(WHITE, page)
  const [soft, pure, opposite] = darkInk ? [OBSIDIAN, BLACK, WHITE] : [OFF_WHITE, WHITE, BLACK]

  // Surfaces step from the page towards the text, as on Yard's black. On mid tones that would eat
  // the text's contrast, so the text goes pure black or white first, then the surfaces step away
  // from it instead (pure black or white is always at least 4.58:1 on the page itself).
  const planes = (to: string) => ({ surface: mix(page, to, SURFACE), card: mix(page, to, CARD), elevated: mix(page, to, ELEVATED) })
  const options = [
    { ink: soft, ...planes(soft) },
    { ink: pure, ...planes(pure) },
    { ink: pure, ...planes(opposite) },
  ]
  const { ink, surface, card, elevated } = options.find((o) => lowest(o.ink, [page, o.surface, o.card, o.elevated]) >= SPARE) ?? options[2]
  const all = [page, surface, card, elevated]

  let ink2 = ink
  for (let fade = QUIET.amount; fade > 0; fade -= 0.01) {
    const c = mix(ink, page, fade)
    if (lowest(c, all) < QUIET.min) continue
    ink2 = c
    break
  }

  const hairline = ({ amount, min }: typeof LINE) => {
    let c = mix(page, ink, amount)
    for (let a = amount; contrastRatio(c, page) < min; a += 0.01) c = mix(page, ink, a)
    return c
  }

  return {
    tone: darkInk ? "light" : "dark",
    page,
    ink,
    ink2,
    surface,
    card,
    elevated,
    line: hairline(LINE),
    lineSoft: hairline(LINE_SOFT),
    main,
    ...onButton(main, page),
    mainText: towards(main, ink, [page, card], TEXT),
    mainEdge: contrastRatio(main, page) < SEEN ? towards(main, ink, [page], EDGE) : null,
    danger: towards(DANGER, ink, all, TEXT),
  }
}

/** The text on a button, and the button's fill under a pointer: readable on both. */
function onButton(main: string, page: string): Pick<ShopPalette, "onMain" | "mainHover"> {
  const hover = mix(main, page, 0.15)
  const passes = (c: string, on: string[]) => lowest(c, on) >= TEXT
  // Best first: readable on the button and its hover, then on the button alone (one of black and
  // white always is). Yard's own black where it is enough, pure black where it isn't.
  const inks = [OBSIDIAN, BLACK, WHITE]
  const both = inks.find((c) => passes(c, [main, hover]))
  if (both) return { onMain: both, mainHover: hover }
  const onMain = inks.find((c) => passes(c, [main])) ?? WHITE
  return { onMain, mainHover: mix(main, onMain === WHITE ? BLACK : WHITE, 0.15) }
}

/* ---------- The classic black shop ---------- */

/** The page every shop without its own colours has (globals.css --color-obsidian). */
export const CLASSIC_PAGE = OBSIDIAN

/** The six classic accents as plain hex (components/storefront/theme.ts has them as theme tokens). */
export const accentHex: Record<StorefrontAccent, string> = {
  violet: "#9452ff",
  acid: "#f5ff00",
  ink: "#f5f5f5",
  ember: "#ff8a4c",
  aqua: "#4fe3c9",
  rose: "#ff8dbe",
}

/** What a config says about colour, read leniently: an unknown accent is violet, a broken pair is no pair. */
export function shopColoursOf(config: { accent?: unknown; colours?: unknown } | null | undefined): { accent: StorefrontAccent; colours: ShopColourPair | null } {
  const accent = config?.accent
  return { accent: typeof accent === "string" && Object.hasOwn(accentHex, accent) ? (accent as StorefrontAccent) : "violet", colours: parseShopColours(config?.colours) }
}

/** The complete palette of any shop. One without its own colours is the black page with its accent. */
export function shopPaletteOf({ accent, colours }: { accent: StorefrontAccent; colours: ShopColourPair | null }): ShopPalette {
  return resolveShopPalette(colours ?? { page: CLASSIC_PAGE, main: accentHex[accent] })
}

/* ---------- Looks ---------- */

export type ShopLook = {
  id: string
  name: string
  /** The accent saved with it: what an app version without shop colours shows on its black page. */
  accent: StorefrontAccent
  /** null: the classic black shop in that accent. */
  colours: ShopColourPair | null
}

/** Every look Studio offers, in order: the six classic black shops, the seller film's three, then the rest. */
export const shopLooks: readonly ShopLook[] = [
  { id: "violet", name: "Violet", accent: "violet", colours: null },
  { id: "acid", name: "Acid", accent: "acid", colours: null },
  { id: "ink", name: "Ink", accent: "ink", colours: null },
  { id: "ember", name: "Ember", accent: "ember", colours: null },
  { id: "aqua", name: "Aqua", accent: "aqua", colours: null },
  { id: "rose", name: "Rose", accent: "rose", colours: null },
  { id: "loud", name: "Loud", accent: "violet", colours: { page: "#f5ff00", main: "#6d19d9" } },
  { id: "paper", name: "Paper", accent: "ink", colours: { page: "#ffffff", main: "#080808" } },
  { id: "grape", name: "Grape", accent: "violet", colours: { page: "#ffffff", main: "#9452ff" } },
  { id: "neon", name: "Neon", accent: "acid", colours: { page: "#6d19d9", main: "#f5ff00" } },
  { id: "danfo", name: "Danfo", accent: "ember", colours: { page: "#ffc414", main: "#080808" } },
  { id: "forest", name: "Forest", accent: "acid", colours: { page: "#10291f", main: "#c8ff3d" } },
  { id: "navy", name: "Navy", accent: "ember", colours: { page: "#0b1a3d", main: "#ff7a1a" } },
  { id: "cherry", name: "Cherry", accent: "ink", colours: { page: "#cf1020", main: "#ffffff" } },
  { id: "cobalt", name: "Cobalt", accent: "ink", colours: { page: "#1a3cff", main: "#ffffff" } },
  { id: "pink", name: "Pink", accent: "rose", colours: { page: "#ff3d9a", main: "#080808" } },
  { id: "cream", name: "Cream", accent: "ember", colours: { page: "#f3e9d6", main: "#2e1a10" } },
  { id: "sand", name: "Sand", accent: "ember", colours: { page: "#dfc7a0", main: "#9c3413" } },
]

/** The look a shop has now, or null for the brand's own mix. A coloured look matches on its pair, a classic one on its accent. */
export function currentLook({ accent, colours }: { accent: StorefrontAccent; colours: ShopColourPair | null }): ShopLook | null {
  return shopLooks.find((l) => (colours ? sameShopColours(l.colours, colours) : !l.colours && l.accent === accent)) ?? null
}

/** What a classic shop's page and buttons really are: Yard's black and Yard yellow, whatever its accent (the accent is for details). */
export const CLASSIC_PAIR: ShopColourPair = { page: CLASSIC_PAGE, main: accentHex.acid }

/**
 * What to save when a brand changes one of its two colours itself. The pair becomes the ready look
 * it happens to be, if it is one, else it is kept as it is with the accent the shop has. Only the
 * pair every classic shop has goes back to a classic one: a black page with violet buttons is not
 * the classic Violet shop, whose buttons are yellow.
 */
export function ownShopColours(now: { accent: StorefrontAccent; colours: ShopColourPair | null }, patch: Partial<ShopColourPair>): { accent: StorefrontAccent; colours: ShopColourPair | null } {
  const pair = { ...(now.colours ?? CLASSIC_PAIR), ...patch }
  if (sameShopColours(pair, CLASSIC_PAIR)) return now.colours ? { accent: "acid", colours: null } : now
  const look = shopLooks.find((l) => sameShopColours(l.colours, pair))
  return { accent: look?.accent ?? now.accent, colours: pair }
}
