import { cities, fold } from "../../lib/around/gazetteer"
import { stateForCity } from "../geo/reverse-core"
import { courierOptionKey } from "./courier-core"

/**
 * Yard's own courier price (docs/SHIPPING.md › When there's no live courier price): pure, no I/O
 * and no server-only, so tests run it as it is.
 *
 * A brand that ships by courier has a delivery price for an address the courier service accepts,
 * even when Yard can't ask the service for a live rate (it is down or slow, or the request's time
 * budget ran out) or the brand has no verified point in its state to quote from: checkout then
 * offers ONE Standard courier option at a flat Yard price, YARD_COURIER_FALLBACK_SAME_STATE when the
 * brand's pickup and the shopper are in the same state, YARD_COURIER_FALLBACK_OTHER_STATE otherwise
 * (and whenever Yard can't tell either state: the safer, higher price), for a parcel up to
 * YARD_COURIER_FALLBACK_INCLUDED_GRAMS, plus the per-kg price for each started kilogram above it.
 * It is the TOTAL the shopper pays, Yard's handling charge included, never free, and never the
 * brand's own flat rates (commit 201f61af took those away from courier brands on purpose). An
 * address the courier refuses, or one no door-to-door courier serves, gets no Yard price: booking
 * could never send a rider there (courier-quote.ts). The order keeps a courier choice marked as this
 * fallback, so "Book pickup" re-quotes it and books a courier then.
 */

export type CourierFallbackConfig = {
  fallbackSameStateMinor: number
  fallbackOtherStateMinor: number
  /** The parcel weight the two prices cover (grams); absent: any weight (no per-kg price). */
  fallbackIncludedGrams?: number
  fallbackPerKgSameStateMinor?: number
  fallbackPerKgOtherStateMinor?: number
}

/**
 * Yard's own courier price for a parcel: the flat same-state or other-state price, plus the per-kg
 * price for each started kilogram above the weight it covers (a 2.1 kg parcel over 2 kg pays one).
 * `grams` unknown (0): the flat price.
 */
export function fallbackPrice(sameState: boolean, grams: number, cfg: CourierFallbackConfig): number {
  const flat = sameState ? cfg.fallbackSameStateMinor : cfg.fallbackOtherStateMinor
  const perKg = (sameState ? cfg.fallbackPerKgSameStateMinor : cfg.fallbackPerKgOtherStateMinor) ?? 0
  const over = cfg.fallbackIncludedGrams === undefined || !Number.isFinite(grams) ? 0 : Math.max(0, grams - cfg.fallbackIncludedGrams)
  return flat + Math.ceil(over / 1000) * perKg
}

/** Business days in transit Yard promises with its own price. */
export const FALLBACK_TRANSIT = { sameState: [1, 3] as [number, number], otherState: [2, 5] as [number, number] }

/** The fallback courier choice: no stored quote (booking re-quotes), no courier picked yet. */
export const COURIER_FALLBACK_QUOTE_ID = "fallback"
export const COURIER_FALLBACK_COURIER_ID = "auto"
export const COURIER_FALLBACK_SERVICE_CODE = "fallback"
/** The option key a shopper picks for Yard's own courier price ("c:auto:fallback"). */
export const COURIER_FALLBACK_KEY = courierOptionKey(COURIER_FALLBACK_COURIER_ID, COURIER_FALLBACK_SERVICE_CODE)
/** How Studio names it before booking ("The shopper paid ₦3,500 for a Standard courier, booked at dispatch"). */
export const COURIER_FALLBACK_NAME = "a Standard courier, booked at dispatch"

export const isCourierFallback = (c: { quoteId: string } | null | undefined) => c?.quoteId === COURIER_FALLBACK_QUOTE_ID

/** Nigeria's 36 states and the FCT, as checkout lists them (src/components/market/checkout/rules.ts). */
export const NG_STATES = ["Abia", "Adamawa", "Akwa Ibom", "Anambra", "Bauchi", "Bayelsa", "Benue", "Borno", "Cross River", "Delta", "Ebonyi", "Edo", "Ekiti", "Enugu", "Federal Capital Territory", "Gombe", "Imo", "Jigawa", "Kaduna", "Kano", "Katsina", "Kebbi", "Kogi", "Kwara", "Lagos", "Nasarawa", "Niger", "Ogun", "Ondo", "Osun", "Oyo", "Plateau", "Rivers", "Sokoto", "Taraba", "Yobe", "Zamfara"] as const

const FCT = "Federal Capital Territory"
const STATES = new Map<string, string>([
  ...NG_STATES.map((s) => [fold(s), s] as [string, string]),
  // FCT, Abuja and the Federal Capital Territory are one place for pricing.
  ["fct", FCT],
  ["f c t", FCT],
  ["abuja", FCT],
  ["abuja fct", FCT],
  ["fct abuja", FCT],
  ["federal capital territory abuja", FCT],
  ["abuja federal capital territory", FCT],
  ["nassarawa", "Nasarawa"],
])

/** A Nigerian state's name from typed text: "lagos state", " LAGOS ", "FCT", "Abuja", "Akwa-Ibom" → the state; anything else → null. */
export function nigerianState(raw: string | null | undefined): string | null {
  const q = raw ? fold(raw).replace(/\bstate\b/g, " ").replace(/\s+/g, " ").trim() : ""
  return q ? (STATES.get(q) ?? null) : null
}

/**
 * Places people type as their city that Yard's gazetteer doesn't list (it has six Lagos and three
 * Abuja areas, and one city per state at most): common Lagos and Abuja areas, the Ogun towns next
 * to Lagos, other well-known towns and the state capitals the gazetteer lacks. Only names that sit
 * in one state: one shared with a place in another state (Dutse, Karu, Egbeda, Ejigbo, Ogba,
 * Ilupeju, Isheri) or an everyday word (Marina, Chevron) is left out, so it is never guessed.
 */
const NG_PLACES: Record<string, readonly string[]> = {
  Lagos: [
    "Ajah", "Ikorodu", "Gbagada", "Festac", "Festac Town", "Magodo", "Lagos Island", "Lagos Mainland", "Maryland", "Agege", "Alimosho", "Sangotedo", "Ojota", "Oshodi", "Mushin",
    "Apapa", "Isolo", "Ikotun", "Igando", "Ojo", "Badagry", "Epe", "Ogudu", "Ketu", "Ojodu", "Ojodu Berger", "Berger", "Oniru", "Ebute Metta", "Opebi", "Obalende", "Idumota",
    "Akoka", "Bariga", "Shomolu", "Somolu", "Palmgrove", "Onipanu", "Ajegunle", "Amuwo Odofin", "Satellite Town", "VGC", "Victoria Garden City", "Ibeju Lekki", "Lakowe", "Abijo",
    "Ikota", "Osapa", "Osapa London", "Jakande", "Agungi", "Ipaja", "Ayobo", "Iyana Ipaja", "Abule Egba", "Omole", "Alausa", "Oregun", "Ikosi", "Ilasamaja", "Okota", "Iganmu",
    "Obanikoro", "Ikate", "Ikoyi", "Lekki",
  ],
  "Federal Capital Territory": [
    "Wuse", "Wuse 2", "Wuse II", "Garki", "Garki 2", "Maitama", "Asokoro", "Gwarinpa", "Gwarimpa", "Kubwa", "Lugbe", "Jabi", "Utako", "Wuye", "Katampe", "Lokogoma", "Apo", "Gudu",
    "Durumi", "Kado", "Life Camp", "Lifecamp", "Dawaki", "Nyanya", "Mpape", "Galadimawa", "Jahi", "Kuje", "Bwari", "Gwagwalada", "Mabushi", "Guzape", "Jikwoyi", "Karimo", "Dei Dei",
    "Abuja CBD",
  ],
  Ogun: ["Ota", "Sango Ota", "Mowe", "Ibafo", "Arepo", "Sagamu", "Shagamu", "Ijebu Ode", "Ifo", "Ilaro", "Akute", "Agbara"],
  Oyo: ["Ogbomosho", "Ogbomoso", "Iseyin", "Saki"],
  Osun: ["Ile Ife", "Ife", "Ilesa", "Ilesha", "Ede", "Iwo"],
  Enugu: ["Nsukka"],
  Niger: ["Minna", "Suleja", "Bida"],
  Nasarawa: ["Lafia", "Keffi", "Mararaba", "Masaka"],
  Abia: ["Umuahia"],
  Bayelsa: ["Yenagoa"],
  Ebonyi: ["Abakaliki"],
  Kebbi: ["Birnin Kebbi"],
  Taraba: ["Jalingo"],
  Yobe: ["Damaturu"],
  Zamfara: ["Gusau"],
  Delta: ["Sapele", "Ughelli", "Agbor"],
  Edo: ["Auchi", "Ekpoma"],
  Anambra: ["Nnewi"],
  Kogi: ["Okene"],
  Rivers: ["Trans Amadi", "Rumuokoro"],
}
const PLACES = new Map<string, string>(Object.entries(NG_PLACES).flatMap(([state, names]) => names.map((n) => [fold(n), state] as [string, string])))

/** The state a city or area name is in: "Ibadan" → Oyo, "Yaba", "Lekki Phase 1" or "Ajah" → Lagos, "PH" → Rivers, "Gwarinpa" → FCT. */
function stateOfPlaceName(raw: string): string | null {
  const direct = stateForCity(raw, "NG")
  if (direct) return direct
  const q = fold(raw)
  if (!q) return null
  const listed = PLACES.get(q)
  if (listed) return listed
  for (const c of cities) {
    if (c.country !== "NG") continue
    const hit = [c.name, ...c.aliases].some((n) => fold(n) === q) || c.neighbourhoods.some((h) => [h.name, ...h.aliases].some((n) => fold(n) === q))
    if (hit) return stateForCity(c.name, "NG")
  }
  return null
}

/**
 * The Nigerian state of an address, compared by name: its state when it says one Yard knows, else
 * the state its city text names ("Ikeja, Lagos" and "Lagos State" → Lagos; "Wuse 2, Abuja" → FCT;
 * "Ibadan" → Oyo, "Ajah" → Lagos, through stateForCity, the gazetteer and NG_PLACES), else the one
 * state the words name ("Yaba Lagos", "Ikeja GRA"). Null when Yard can't tell, or the words name
 * places in two states.
 */
export function stateOfAddress(a: { state?: string | null; city?: string | null }): string | null {
  const own = nigerianState(a.state)
  if (own) return own
  // A state Yard doesn't know by name may still be a city ("Ikeja" typed into the state box).
  const texts = [a.state, a.city].filter((x): x is string => !!x && !!x.trim())
  for (const text of texts) {
    // "Ikeja, Lagos": the state is usually the last part, so the parts are read from the end.
    const parts = [text, ...text.split(",").reverse()].map((p) => p.trim()).filter(Boolean)
    for (const p of parts) {
      const s = nigerianState(p) ?? stateOfPlaceName(p)
      if (s) return s
    }
  }
  // Last: a state or a place named inside the words ("Lagos Island", "Yaba Lagos", "Ikeja GRA"),
  // when they all point at one state. Two-letter words ("VI", "PH") count only on their own above:
  // inside other words they are too often something else ("Phase VI").
  const named = new Set<string>()
  for (const text of texts) {
    const words = fold(text).split(" ").filter(Boolean)
    for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= words.length; i++) {
      const w = words.slice(i, i + n).join(" ")
      const s = nigerianState(w) ?? (w.length > 2 ? stateOfPlaceName(w) : null)
      if (s) named.add(s)
    }
  }
  return named.size === 1 ? [...named][0] : null
}

type Place = { state?: string | null; city?: string | null } | string | null | undefined
const stateOfPlace = (p: Place) => (p == null ? null : typeof p === "string" ? stateOfAddress({ state: p, city: p }) : stateOfAddress(p))

/**
 * Yard's own courier price between the brand's pickup (`sender`) and the shopper (`receiver`) for a
 * parcel of `grams` (fallbackPrice): same state → YARD_COURIER_FALLBACK_SAME_STATE, 1–3 days; other
 * states, or either state unknown → YARD_COURIER_FALLBACK_OTHER_STATE, 2–5 days. A side is a state,
 * or `{ state, city }` (the state is then read from the city when it's missing). `known`: both
 * states could be read.
 */
export function fallbackCourierQuote(sender: Place, receiver: Place, cfg: CourierFallbackConfig, grams = 0): { priceMinor: number; transit: [number, number]; sameState: boolean; known: boolean } {
  const a = stateOfPlace(sender)
  const b = stateOfPlace(receiver)
  const sameState = !!a && a === b
  const known = !!a && !!b
  return { priceMinor: fallbackPrice(sameState, grams, cfg), transit: [...(sameState ? FALLBACK_TRANSIT.sameState : FALLBACK_TRANSIT.otherState)] as [number, number], sameState, known }
}

/** Yard's fallback total split like a live price: the courier money and Yard's handling charge (never more than the total). */
export function fallbackAmounts(totalMinor: number, handlingMinor: number): { amountMinor: number; handlingMinor: number } {
  const handling = Math.max(0, Math.min(handlingMinor, totalMinor))
  return { amountMinor: totalMinor - handling, handlingMinor: handling }
}

/**
 * The option Place order charges for a brand, from the fresh quote (payments/checkout.ts):
 *  - the option the shopper chose, by key (or by service without one), when it is still offered;
 *  - Yard's own courier price when they chose it (a bag priced while the courier was down or slow)
 *    and the courier gives no live rate now, or its cheapest live rate (the Standard that booking
 *    books for Yard's price) costs no more than it: the courier is then booked for no more than the
 *    shopper paid. When even the cheapest live rate costs more (a heavy parcel, a far state) it is
 *    never honoured, so a client can't pick Yard's flat price over a dearer live one;
 *  - Yard's own courier price in place of a live courier rate they chose when the courier gives no
 *    live rate now (`substituted`: the caller's total check refuses a price change);
 *  - null otherwise ("A delivery option changed. Choose again.").
 */
export function checkoutOption<O extends { available: boolean; key: string; service: string; priceMinor: number }, C>(
  q: { options: O[]; courier?: Record<string, C>; fallback?: { option: O; courier: C } },
  chosen: { service: string; option?: string },
): { option: O; courier: C | undefined; substituted: boolean } | null {
  const fb = q.fallback
  const liveRates = q.options.filter((o) => o.available && o.key.startsWith("c:") && o.key !== COURIER_FALLBACK_KEY)
  if (chosen.option === COURIER_FALLBACK_KEY) {
    if (!fb) return null
    // Live rates now: Yard's price only when it covers the cheapest of them (booking books Standard).
    if (liveRates.length && Math.min(...liveRates.map((o) => o.priceMinor)) > fb.option.priceMinor) return null
    return { option: fb.option, courier: fb.courier, substituted: false }
  }
  const option = q.options.find((o) => o.available && (chosen.option ? o.key === chosen.option : o.service === chosen.service))
  if (option) return { option, courier: q.courier?.[option.key], substituted: false }
  if (!fb || !chosen.option) return null
  if (chosen.option.startsWith("c:") && !liveRates.length) return { option: fb.option, courier: fb.courier, substituted: true }
  return null
}
