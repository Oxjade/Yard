import { FUNNEL_DEVICES, type FunnelDevice } from "./funnel"
import { isNamed, type Screen } from "./screens"

/**
 * Faults and experience (POST /api/quality, src/server/quality): the kinds of problem Yard notices
 * by itself, the limits on what is sent, how a program's own error text is cleaned, and the plain
 * words the Control Center uses. Plain module (no server-only): the website, the server, the
 * schema's checks and the tests read it. An unknown kind is skipped, never refused, so old and new
 * app versions can live side by side.
 */

/** Kinds a page or an app may send. */
export const QUALITY_SENT_KINDS = ["crash", "error", "failed", "slow", "frozen", "stuck", "photo"] as const
export type QualitySentKind = (typeof QUALITY_SENT_KINDS)[number]
/** And `server`: a fault on Yard's own server, which only the server records. */
export const QUALITY_KINDS = [...QUALITY_SENT_KINDS, "server"] as const
export type QualityKind = (typeof QUALITY_KINDS)[number]

export const QUALITY_MAX_BODY = 8 * 1024
export const QUALITY_MAX_VISITS = 20
export const QUALITY_MAX_PROBLEMS = 20
/** Different problems sent for one screen visit, and problems sent in an hour by one browser or app run. */
export const QUALITY_MAX_PER_VISIT = 10
export const QUALITY_MAX_PER_HOUR = 50
/** Longer than this until a screen's content is there is slow, and so is one request over this. */
export const QUALITY_SLOW_MS = 4000
export const QUALITY_SLOW_REQUEST_MS = 8000
export const QUALITY_MAX_MS = 120_000
export const QUALITY_MAX_SECONDS = 3600
/** `stuck`: this many taps on one spot within this long, with nothing happening. */
export const QUALITY_STUCK_TAPS = 4
export const QUALITY_STUCK_MS = 1500
export const QUALITY_MAX_MESSAGE = 200
export const QUALITY_MAX_WHERE = 200
export const QUALITY_MAX_FRAMES = 3
export const QUALITY_MAX_API = 160
export const QUALITY_APP_VERSION = /^[0-9A-Za-z .()_-]{1,24}$/
export const QUALITY_CODE = /^[a-z0-9_]{1,40}$/

/** Someone who stayed at most this many seconds left straight away. */
export const QUALITY_LEFT_EARLY_SECONDS = 5
/** Fewer visits than this are too few to judge a screen by. */
export const QUALITY_MIN_VISITS = 20
/** A screen works well from this score on, and needs work below it. */
export const QUALITY_GOOD_SCORE = 90

/** One screen visit, sent when it ends. */
export type QualityVisit = {
  /** The website's path for the screen: no query, fragment or host. */
  path: string
  /** Milliseconds until the content was there; null when unknown, or when they left before it was. */
  ms: number | null
  /** Seconds in front. */
  seconds: number
  bad: QualitySentKind[]
}

export type QualityProblem = {
  kind: QualitySentKind
  path: string
  code: string | null
  /** "GET /api/bag", without its query. */
  api: string | null
  message: string | null
  /** Up to three frames of Yard's own code. */
  where: string | null
  /** Only from an app that died and tells it at its next start. */
  killed: boolean
}

/** `app`: apps only, "1.4.0 (12)". */
export type QualityBody = { app?: string; visits: QualityVisit[]; problems: QualityProblem[] }

/** A failed answer's `code`, or null for one that isn't a fault (4xx answers that say something normal). */
export const failedCode = (status: number): string | null => ((status >= 500 && status <= 599) || status === 408 || status === 429 ? `http_${status}` : null)
/** Every `code` a `failed` problem may have. */
export const isFailedCode = (code: string | null) => !!code && /^(http_(5\d\d|408|429)|timeout|network)$/.test(code)

/** Background senders, live streams and the apps' own proof that they are real: what fails there is nobody's experience, so it is never sent. */
export const isBackgroundApi = (path: string) => /^\/api\/(quality|activity|funnel|signals|realtime|app\/attest)(\/|$)/.test(path)

/* ---------- Cleaning ---------- */

const GAP = "…"
const digits = (s: string) => s.replace(/\P{Nd}/gu, "").length

/** Text between two of the same straight quotes goes. An odd one out takes the rest with it: the text may have been cut there. */
function withoutPairs(s: string, q: string) {
  const escaped = new RegExp(`\\\\${q}`, "g")
  const at = s.replace(escaped, "..").indexOf(q)
  if (at === -1) return s
  const odd = s.replace(escaped, "").split(q).length % 2 === 0
  return odd ? s.slice(0, at) + GAP : s.replace(new RegExp(`${q}(?:\\\\.|[^${q}\\\\])*${q}`, "g"), GAP)
}

/** Quoted text goes, whatever the quotes. (No lookbehind in this file: older iPhones can't read a script that has one.) */
function withoutQuotes(raw: string) {
  let s = raw
  for (const q of ['"', "`"]) s = withoutPairs(withoutPairs(s, q).replace(new RegExp(`\\\\+${q}`, "g"), q), q)
  // “Ada”, „Ada“, «Ada», 「Ada」, and what other languages open with: ”Ada”, »Ada«.
  s = s.replace(/“[^”]*(?:”|$)|„[^“”]*(?:[“”]|$)|«[^»]*(?:»|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|[”»][^”»«]*(?:[”»«]|$)/g, GAP)
  // An apostrophe has a letter on both sides (Can't): it opens and closes nothing. Twice, for quotes side by side.
  for (let i = 0; i < 2; i++) s = s.replace(/(^|[^\p{L}\p{N}])(?:'.*?(?:'(?![\p{L}\p{N}])|$)|‘.*?(?:’(?![\p{L}\p{N}])|$)|[’‚‛‹›].*?(?:[‘’‛‹›](?![\p{L}\p{N}])|$))/gu, `$1${GAP}`)
  return s
}

/**
 * What an engine repeats of the text it was given, bare or with that text's own quotes inside its quotes: a
 * piece of an answer that isn't JSON, a regular expression made of a search, and what was looked through.
 */
const withoutValues = (s: string) =>
  s
    .replace(/\b(Unexpected token) .*(?= is not valid JSON)/, `$1 ${GAP}`)
    .replace(/\b(Invalid regular expression:) .*(?=: )/, `$1 ${GAP}`)
    .replace(/\b(operator to search for) .*/, `$1 ${GAP}`)

/** "price", "storeName", "innerHTML": words run together as a program names things, not letters thrown together. */
const isPropertyName = (s: string) => s.length < 31 && /^[a-z]{2,}(?:[A-Z][a-z]+)*[A-Z]{0,4}$/.test(s)

/**
 * An engine's own words for the property a program asked for, as "(reading price)", because it tells two
 * faults apart and says where to look. Only a plain word stays: Safari quotes a piece of the program,
 * the others the property itself.
 */
const withProperty = (s: string) =>
  s
    .replace(/\((reading|setting) '([A-Za-z]+)'\)/g, (all, how: string, name: string) => (isPropertyName(name) ? `(${how} ${name})` : all))
    .replace(/\(evaluating '[^']*\.([A-Za-z]+)'\)/g, (all, name: string) => (isPropertyName(name) ? `(evaluating ${name})` : all))
    .replace(/\b((?:access|destructure) property) (["'])([A-Za-z]+)\2/g, (all, how: string, _quote: string, name: string) => (isPropertyName(name) ? `${how} ${name}` : all))

/** Keys, passwords and what stands behind the name of one. */
const withoutSecrets = (s: string) =>
  s
    .replace(/\b(Bearer)\s+\S+/gi, `$1 ${GAP}`)
    .replace(/\b(?:sk|pk|rk|whsec)[_-][\w-]{4,}/gi, GAP)
    .replace(/\b([\w-]*(?:token|password|passcode|pwd|secret|api[_-]?key|otp|pin|signature|session|authorization))(\s*[=:]\s*)(?:Basic\s+)?[^\s,;&)]+/gi, `$1$2${GAP}`)

/** The first part of Yard's own addresses. What comes below it can name a piece, a shop, an order or a person. */
const SECTION = /^\/(?:admin|around|auth|bag|brands|categories|checkout|collections|drops|following|inbox|legal|notifications|orders|pickup|products|sell|shop|sign-in|stories|studio|support|wishlist|you|_next)(?![\w-])/

/** "/brands/ada-okafor" → "/brands/…", and an address nobody knows → "/…". */
function withoutName(address: string) {
  const at = address.search(/[?#]/)
  const page = at === -1 ? address : address.slice(0, at)
  const query = address.slice(page.length)
  if (/^\/api(\/|$)/.test(page)) return apiPath(page) + query
  const section = SECTION.exec(page)?.[0]
  if (!section) return `/${GAP}`
  return page.charAt(section.length) === "/" && page.length > section.length + 1 ? `${section}/${GAP}` : page + query
}

/** Every address in a text, with or without its host. The pages that explain an error of React's or Next's stay as they are. */
const withoutNames = (s: string) =>
  s
    .replace(/(^|[\s(<=:,;[{|])((?:[a-z][a-z0-9+.-]*:)?\/\/[^\s/?#,;)}|<>]+|[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?=\/))?(\/[^\s,;)}|<>]+)/gi, (all, before: string, host: string | undefined, address: string) =>
      (!host && before === "<") || /^https:\/\/(?:react\.dev|nextjs\.org)$/.test(host ?? "") ? all : `${before}${host ?? ""}${withoutName(address)}`,
    )
    .replace(/(^|[\s(=:,])((?:products|brands|collections|stories|drops|orders)\/)[^\s,;)]+/g, `$1$2${GAP}`)

/** "https://yard.ng/shop?q=red" → "https://yard.ng/shop?…" */
function withoutQuery(word: string) {
  const at = word.search(/[?#]/)
  return at > 0 && at < word.length - 1 && word.lastIndexOf("/", at) !== -1 ? `${word.slice(0, at)}?${GAP}` : word
}

/** Letters and numbers thrown together, or far longer than a name in a program is. */
const isToken = (s: string) => s.length >= 40 || (/\d/.test(s) && /[A-Za-z]/.test(s)) || (s.match(/[a-z][A-Z]/g)?.length ?? 0) * 4 > s.length

/**
 * A program's own error text as it may be sent and kept: at most 200 characters, with e-mail
 * addresses, phone numbers, anything in quotes (but the plain name of a property the browser names),
 * numbers of four digits or more, keys and passwords, the query of an address and whatever it names,
 * internet addresses and long tokens as "…". The sender cleans it and the server cleans it again;
 * cleaning twice changes nothing. Null when nothing is left. It can't know a name nobody put in
 * quotes, so only an error's own text belongs here, never what a person typed or an answer's body.
 */
export function cleanMessage(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const cut = raw.length > 1000 ? raw.slice(0, 1000).replace(/\S*$/, "") : raw
  const plain = cut
    .split(GAP)
    .map((s) => s.normalize("NFKC"))
    .join(GAP)
    .replace(/\p{Cf}+/gu, "")
    .replace(/[\p{Cc}\p{Z}]+/gu, " ")
  // Written for an address, "%40" is an @ and "%20" a space, and in JSON "\\u0040" is one: a word like that is a value, never the program's own.
  const plainer = withoutQuotes(withProperty(withoutValues(plain))).replace(/[^\s/?#&=()<>]*(?:%[0-9a-f]{2}|\\u[0-9a-f]{4})[^\s/?#&=()<>]*/gi, GAP)
  const clean = withoutNames(withoutSecrets(plainer).replace(/(^|[\s<>()])[^\s<>()@]*(?: @ |@)[^\s<>()]*/g, `$1${GAP}`))
    .replace(/\S+/g, withoutQuery)
    .replace(/\b(?:[0-9a-f]{1,4}:){2,}:?[0-9a-f:]*/gi, GAP)
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, GAP)
    .replace(/\b0x[0-9a-f]+\b/gi, GAP)
    .replace(/[A-Za-z0-9_-]{16,}/g, (s) => (isToken(s) ? GAP : s))
    .replace(/\b[A-Za-z]{1,8}_(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{4,}/g, GAP)
    .replace(/\+?\p{Nd}[\p{Nd}\p{Pd}\s()./,_·•]{5,}\p{Nd}/gu, (s) => (digits(s) >= 7 ? GAP : s))
    .replace(/\p{Nd}+(?:,\p{Nd}{3})*(?:\.\p{Nd}+)?/gu, (s) => (digits(s) >= 4 ? GAP : s))
    .replace(/…(?:[\s,;:/-]*…)+/g, GAP)
    .trim()
  return [...clean].slice(0, QUALITY_MAX_MESSAGE).join("").trim() || null
}

/**
 * A program may have looked something up by a word a person typed or opened, and an error names it: "(reading
 * ada)". One of `words` goes: what the address names and what was typed.
 */
export function withoutWords(message: string | null, words: string): string | null {
  const here = words.toLowerCase().split(/[^a-z]+/)
  return message?.replace(/\b(reading|setting|property) ([A-Za-z]+)/g, (all, how: string, word: string) => (here.includes(word.toLowerCase()) ? `${how} ${GAP}` : all)) ?? null
}

/** An id, or a piece's or shop's name in an address: the parts of Yard's own addresses are lower-case words. */
const isIdPart = (part: string, before: string) => !/^[a-z]{1,24}(?:-[a-z]{1,24})*$/.test(part) || part.length > 32 || /^\/api\/catalog\/(?:products|storefronts(?:\/\[id\]\/collections)?)$/.test(before)

const apiPath = (path: string) =>
  path
    .split("/")
    .filter(Boolean)
    .slice(0, 14)
    .reduce((before, part) => `${before}/${isIdPart(part, before) ? "[id]" : part}`, "")

/** "get /api/orders/ord_1?x=1" → "GET /api/orders/[id]"; null for anything that isn't one of Yard's addresses. */
export function cleanApi(raw: unknown): string | null {
  const m = typeof raw === "string" ? /^(GET|HEAD|POST|PUT|PATCH|DELETE) (\/api(?:\/[^\s?#]*)?)(?:[\s?#]|$)/i.exec(raw.slice(0, 600)) : null
  if (!m) return null
  return `${m[1].toUpperCase()} ${apiPath(m[2])}`.slice(0, QUALITY_MAX_API)
}

/** What an address names, for withoutWords: the ids and names in one of the API's, and all below the first part of a page's. With its query. */
export function namesIn(address: string): string {
  const [path, query = ""] = address.split("?")
  if (!/^\/api(\/|$)/.test(path)) return `${path.replace(/^\/[^/]*/, "")} ${query}`
  const plain = apiPath(path).split("/")
  return `${path.split("/").filter(Boolean).filter((part, i) => part !== plain[i + 1]).join(" ")} ${query}`
}

/** Yard is written in TypeScript, so a .js file is always a built one. */
const isBuilt = (file: string) => /\.m?js$/.test(file)

/** A built file's name without the part that changes with every build; a name that is only that is "chunk". */
function withoutBuildHash(file: string) {
  const name = file.replace(/^[0-9a-z_-]{13}(?=\.m?js$)/, "").replace(/([0-9a-z_-]{13}|[0-9a-f]{8,})(?=(?:\._)?\.m?js$)/, (hash) => (/\d/.test(hash) ? "" : hash))
  return name === file ? file : name.replace(/[_.~-]*(?=\.m?js$)/, "").replace(/^(?=\.m?js$)/, "chunk")
}

/**
 * One line of a stack as it may be kept: "src/lib/cart.ts:41" or "BagView.load". A built file has nearly
 * all of its code on one line, so it keeps its whole name and the column too: "0-gkyjtqxe_9r.js:1:2345".
 * A folder on somebody's machine, a host and a memory address go. Null when it is neither.
 */
export function cleanFrame(raw: string): string | null {
  if (/node_modules|\bnode:/.test(raw)) return null
  const s = raw
    .slice(0, 500)
    .trim()
    .replace(/^at\s+/, "")
    .replace(/\?[^:\s()]*/g, "")
  // "load (https://yard.ng/a.js:1:2)" or "load@https://yard.ng/a.js:1:2": the place is what counts.
  const place = /\((.*:\d+)\)$/.exec(s)?.[1] ?? s.replace(/^[^/]*@(?=[a-z-]+:|\/)/, "")
  const line = /^(.*?):(\d{1,7})(:\d{1,7})?$/.exec(place)
  if (line) {
    const file = line[1].replace(/\\/g, "/")
    const own = /(?:^|\/)(src\/.*)$/.exec(file)?.[1] ?? file.split("/").at(-1)!
    return /^[\w$()[\]./~-]{1,140}$/.test(own) && /[A-Za-z]/.test(own) ? `${own}:${line[2]}${isBuilt(own) ? (line[3] ?? "") : ""}` : null
  }
  const method = s
    .replace(/\b0x[0-9a-f]+\b/gi, "")
    .replace(/\s*\+\s*\d+$/, "")
    .replace(/\(\)$/, "")
    .trim()
  return /^(?=.*[A-Za-z])[\w$<>.-]{1,140}$/.test(method) ? method : null
}

/** What stays the same of the first frame when the site is built again, to tell problems apart by: in a built file even the line changes. */
export function firstFrame(where: string | null): string | null {
  const frame = where?.split(", ")[0] ?? null
  const file = frame && /^(.*?):\d+(?::\d+)?$/.exec(frame)?.[1]
  return file && isBuilt(file) ? withoutBuildHash(file) : frame
}

/** Up to three frames, nearest first, as "a.ts:1, b.ts:2". They may be sent on separate lines or with commas. */
export function cleanWhere(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  let out = ""
  const frames = raw.slice(0, 4000).split(/[\r\n]+|[,;]\s+|\s+[<>|←→]\s+/)
  let n = 0
  for (const frame of frames) {
    const clean = cleanFrame(frame)
    if (!clean) continue
    const next = out ? `${out}, ${clean}` : clean
    if (next.length > QUALITY_MAX_WHERE || ++n > QUALITY_MAX_FRAMES) break
    out = next
  }
  return out || null
}

/* ---------- Plain words ---------- */

/** What someone was doing when a request failed. The first that fits. */
const DOING: readonly (readonly [api: RegExp, words: string])[] = [
  [/^POST \/api\/cart\/lines$/, "Adding to the bag"],
  [/^GET \/api\/cart/, "Opening the bag"],
  [/^\S+ \/api\/cart/, "Changing the bag"],
  [/^GET \/api\/checkout\/options/, "Opening checkout"],
  [/^POST \/api\/checkout\/\[id\]/, "Checking a payment"],
  [/^POST \/api\/checkout$/, "Placing an order"],
  [/^\S+ \/api\/shipping\//, "Getting delivery prices"],
  [/^\S+ \/api\/auth\/(sign-in|oauth|magic-link|mfa)/, "Signing in"],
  [/^\S+ \/api\/auth\/(sign-up|verify-email)/, "Signing up"],
  [/^\S+ \/api\/auth\/password/, "Changing a password"],
  [/^GET \/api\/search/, "Searching"],
  [/^GET \/api\/wishlist/, "Opening the wishlist"],
  [/^\S+ \/api\/wishlist/, "Saving a piece"],
  [/^GET \/api\/follows/, "Loading followed shops"],
  [/^\S+ \/api\/follows/, "Following a shop"],
  [/^POST \/api\/uploads/, "Uploading a photo"],
  [/^GET \/api\/media/, "Loading a photo"],
  [/^GET \/api\/(studio\/catalog|catalog)\/products/, "Loading pieces"],
  [/^\S+ \/api\/studio\/catalog\/products/, "Saving a piece"],
  [/^GET \/api\/catalog\/storefronts/, "Loading a shop"],
  [/^GET \/api\/(studio\/)?orders/, "Loading orders"],
  [/^\S+ \/api\/(studio\/)?orders/, "Changing an order"],
  [/^GET \/api\/(studio\/)?(inbox|support)/, "Loading messages"],
  [/^\S+ \/api\/(studio\/)?(inbox|support)/, "Sending a message"],
  [/^\S+ \/api\/studio\/payouts/, "Payouts"],
  [/^\S+ \/api\/webhooks/, "News from a payment or delivery company"],
]
/** "GET /api/shipping/pickup-points/[id]" → "shipping pickup points" */
const thingIn = (api: string) => api.replace(/^\S+ \/api(\/(studio|admin)(?=\/))?/, "").replace(/\[id\]/g, "").split(/[/-]+/).filter(Boolean).join(" ")
function doing(api: string | null) {
  const known = api && DOING.find(([re]) => re.test(api))?.[1]
  if (known) return known
  const thing = api && thingIn(api)
  return `${!api || /^(GET|HEAD) /.test(api) ? "Loading" : "Saving"} ${thing ? `“${thing}”` : "something"}`
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
const onScreen = (s: Screen) => (s.key === "home" ? "on Home" : isNamed(s) ? `on the ${s.name}` : `on ${lower(s.name)}`)
const isWeb = (d: FunnelDevice) => d !== "iphone_app" && d !== "android_app"

/** "on the iPhone app", when that is the only place it happens. */
function onlyOn(devices: readonly string[]) {
  const known = FUNNEL_DEVICES.filter((d) => devices.includes(d))
  if (!known.length) return ""
  if (known.every(isWeb)) return " on the website"
  return known.length > 1 ? "" : known[0] === "iphone_app" ? " on the iPhone app" : " on the Android app"
}

export type ProblemFacts = { kind: QualityKind; screen: Screen | null; code: string | null; api: string | null; devices: readonly string[] }

/** What went wrong, in plain words: "Product page broke on the iPhone app", "Adding to the bag failed on the Product page". */
export function problemTitle(p: ProblemFacts): string {
  const page = p.screen?.name ?? "A page"
  const on = p.screen ? ` ${onScreen(p.screen)}` : ""
  switch (p.kind) {
    case "crash":
      return `${page} broke${onlyOn(p.devices)}`
    case "error":
      return `Something went wrong${on}`
    case "failed":
      return `${doing(p.api)} failed${on}`
    case "slow":
      return p.code === "request" ? `${doing(p.api)} took too long${on}` : `${page} took too long`
    case "frozen":
      return `${page} froze${onlyOn(p.devices)}`
    case "stuck":
      return `Taps did nothing${on}`
    case "photo":
      return `A photo didn't load${on}`
    case "server":
      return `${p.api ? doing(p.api) : page} failed on Yard's server`
  }
}

const DID: Record<string, string> = { GET: "Loading", HEAD: "Loading", POST: "Sending", PUT: "Changing", PATCH: "Changing", DELETE: "Removing" }
/** How a request ended, in plain words. */
function ending(code: string | null) {
  if (code === "network") return "No answer from Yard"
  if (code === "timeout" || code === "http_408") return "No answer in time"
  if (code === "http_429") return "Too many requests at once"
  return code?.startsWith("http_") ? `Yard's server answered with error ${code.slice(5)}` : null
}

/** What tells two problems with the same title apart, in one short line: what was asked for and how it ended, or the start of the program's own text. */
export function problemDetail(p: { code: string | null; api: string | null; message: string | null; where: string | null }): string | null {
  const thing = p.api && thingIn(p.api)
  return [thing && `${DID[p.api!.split(" ")[0]]} “${thing}”`, ending(p.code), p.message].filter(Boolean).join(" · ") || firstFrame(p.where) || p.code
}

const twice = (all: readonly string[]) => new Set(all.filter((x, i) => all.indexOf(x) !== i))

/** For each problem in a list: null when nothing else there has its title, or what tells it apart. When even that is the same, the place in the program and the code too. */
export function tellApart(problems: readonly (Parameters<typeof problemDetail>[0] & { title: string })[]): (string | null)[] {
  const titles = twice(problems.map((p) => p.title))
  const details = problems.map((p) => (titles.has(p.title) ? problemDetail(p) : null))
  const lines = problems.map((p, i) => `${p.title}\n${details[i]}`)
  const same = twice(lines)
  return problems.map((p, i) => (titles.has(p.title) && same.has(lines[i]) ? [...new Set([details[i], p.where?.split(", ")[0], p.code])].filter(Boolean).join(" · ") || null : details[i]))
}

/** How many of a screen's visits had each kind of problem. */
export type BadVisits = Record<QualitySentKind, number>
const REASONS: Record<QualitySentKind, string> = {
  crash: "Broke",
  error: "Something went wrong",
  failed: "Something failed",
  slow: "Slow",
  frozen: "Froze",
  stuck: "Taps did nothing",
  photo: "A photo didn't load",
}
const oneIn = (share: number) => (share >= 0.9 ? "nearly every visit" : share >= 0.6 ? "most visits" : `1 in ${Math.max(2, Math.round(1 / share))} visits`)

/** The main reason a screen's score isn't 100: "Slow for 1 in 5 visits". Null when every visit went well. */
export function screenReason(visits: number, bad: BadVisits): string | null {
  const [worst] = [...QUALITY_SENT_KINDS].sort((a, b) => bad[b] - bad[a])
  return visits > 0 && bad[worst] > 0 ? `${REASONS[worst]} for ${oneIn(bad[worst] / visits)}` : null
}

/** The share of visits that went well, 0 to 100, or null without visits. 100 only when every one did. */
export const scoreOf = (well: number, visits: number): number | null => (visits <= 0 ? null : well >= visits ? 100 : Math.min(99, Math.round((well / visits) * 100)))
