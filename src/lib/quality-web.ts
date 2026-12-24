import { cleanMessage, cleanWhere, QUALITY_CODE, QUALITY_MAX_BODY, QUALITY_MAX_FRAMES, QUALITY_MAX_PROBLEMS, QUALITY_MAX_VISITS, type QualityProblem, type QualityVisit } from "./quality"

/**
 * What the website's recorder (src/components/quality/report-quality.ts) decides without a page:
 * which errors are Yard's own, and how a report is cut into bodies the server takes. Plain module,
 * so the tests run it as it is.
 */

type Thrown = { name?: unknown; message?: unknown; stack?: unknown; digest?: unknown } | null | undefined
const textOf = (v: unknown) => (typeof v === "string" ? v : "")

/** Every place in a stack that has an address, nearest first. Lines without one (native code) say nothing about whose code it is. */
const placesIn = (stack: string) => stack.split("\n").flatMap((line) => /(?:^|[\s(@])([a-z][a-z-]*:\/\/[^\s()]+:\d+(?::\d+)?)\)?\s*$/i.exec(line)?.[1] ?? [])

/**
 * The nearest frames of Yard's own built code, one a line, or null when the error started anywhere
 * else: a browser extension, another company's script, or something an in-app browser put in the page.
 */
export function ownFrames(stack: unknown, origin: string): string | null {
  const places = placesIn(textOf(stack))
  const isOwn = (place: string) => place.startsWith(`${origin}/_next/`)
  if (!places.length || !isOwn(places[0])) return null
  return places.filter(isOwn).slice(0, QUALITY_MAX_FRAMES).join("\n")
}

/** "TypeError" → "type_error"; null for a plain Error, whose name says nothing. */
export function errorCode(error: unknown): string | null {
  const name = textOf((error as Thrown)?.name)
  const code = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()
  return code !== "error" && QUALITY_CODE.test(code) ? code : null
}

/** A part of the site that is gone since a newer version went live, or that didn't arrive. Reloading the page cures it. */
export function isMissingChunk(error: unknown): boolean {
  const e = error as Thrown
  return e?.name === "ChunkLoadError" || /Loading (?:CSS )?chunk .+ failed|Failed to load chunk|dynamically imported module|Importing a module script failed/i.test(textOf(e?.message))
}

/**
 * Errors that are nobody's fault or already told: something cancelled, a request that failed (sent
 * as `failed`), what the browser or the person didn't allow, the browser's own ResizeObserver note, the
 * way Next leaves a page on purpose, and a page React put right by itself, which extensions and
 * translators cause by changing the page.
 */
export function isNoise(error: unknown): boolean {
  const e = error as Thrown
  const [name, message, digest] = [textOf(e?.name), textOf(e?.message), textOf(e?.digest)]
  return (
    /^(AbortError|ApiError|NotAllowedError|TimeoutError)$/.test(name) ||
    /^(NEXT_|BAILOUT|DYNAMIC_SERVER)/.test(digest) ||
    /ResizeObserver loop|Failed to fetch|Load failed|NetworkError when attempting|network connection was lost|Internet connection appears/i.test(message) ||
    /React error #(418|419|421|422|423|424|425)\b|Hydration failed|while hydrating|hydrated but some attributes|finished hydrating|could not finish this Suspense boundary/i.test(message)
  )
}

/** A program may have looked something up by a word a person typed or opened, and an error names it: "(reading ada)". One of `words` goes. */
const withoutWords = (message: string | null, words: string) => {
  const here = words.toLowerCase().split(/[^a-z]+/)
  return message?.replace(/\b(reading|setting|property) ([A-Za-z]+)/g, (all, how: string, word: string) => (here.includes(word.toLowerCase()) ? `${how} …` : all)) ?? null
}

/** What may be told about an error: its class, its own cleaned text and the nearest frames of Yard's code (`place` when it has no stack). `words`: what the page's address names and its fields hold. */
export const errorFacts = (error: unknown, origin: string, place = "", words = "") => ({
  code: errorCode(error),
  message: withoutWords(cleanMessage((error as Thrown)?.message), words),
  where: cleanWhere(ownFrames(textOf((error as Thrown)?.stack) || place, origin)),
})

/** Splits what is waiting into bodies the server takes: at most 20 visits, 20 problems and 8 KB each. */
export function qualityBodies(visits: readonly QualityVisit[], problems: readonly QualityProblem[]): string[] {
  const bodies: string[] = []
  const size = (s: string) => new TextEncoder().encode(s).length
  const empty = size('{"visits":[],"problems":[]}')
  let batch = { visits: [] as string[], problems: [] as string[] }
  let bytes = empty
  const close = () => {
    if (batch.visits.length || batch.problems.length) bodies.push(`{"visits":[${batch.visits.join(",")}],"problems":[${batch.problems.join(",")}]}`)
    batch = { visits: [], problems: [] }
    bytes = empty
  }
  const add = (list: "visits" | "problems", max: number, item: unknown) => {
    const text = JSON.stringify(item)
    const n = size(text) + 1
    if (empty + n > QUALITY_MAX_BODY) return
    if (batch[list].length === max || bytes + n > QUALITY_MAX_BODY) close()
    batch[list].push(text)
    bytes += n
  }
  for (const v of visits) add("visits", QUALITY_MAX_VISITS, v)
  for (const p of problems) add("problems", QUALITY_MAX_PROBLEMS, p)
  close()
  return bodies
}
