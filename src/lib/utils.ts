import { createCn } from "cn/config"

/**
 * Class merging that knows the project's custom theme: without this, `cn` treats
 * `text-display-*` as a colour and drops it (or the colour next to it).
 */
export const cn = createCn({
  extend: { classGroups: { "font-size": [{ text: ["display-sm", "display-md", "display-lg", "display-xl", "display-2xl"] }] } },
})

/** A count with the noun that agrees with it: "1 piece", "12 pieces", "1,200 units". */
export function pluralize(n: number, one: string, many = `${one}s`) {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`
}

/**
 * A name in the possessive, as Yard writes it: "Paystack's", and an apostrophe alone after a final
 * s ("Bachs' page", never "Bachs's").
 */
export function possessive(name: string) {
  const n = name.trim()
  return /s$/i.test(n) ? `${n}'` : `${n}'s`
}
