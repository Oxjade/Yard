import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { commissionTerms } from "../commission"
import { faqPageJsonLd } from "./json-ld"
import { llmsTxt, type LlmsInput } from "./llms"
import { sellFaq } from "./sell-faq"

const input: LlmsInput = {
  base: "https://yardstore.space",
  name: "Yard",
  tagline: "Buy anything. Sell anything.",
  description: "A marketplace of brands and trusted stores.",
  categories: [],
  totals: { brands: 0, products: 0 },
  checkout: "bachs",
  generatedAt: "2026-12-06T12:00:00.000Z",
}

describe("selling on Yard: the questions brands ask", () => {
  const faq = sellFaq("Yard")

  it("answers in plain text, with the commission as /sell states it", () => {
    assert.ok(faq.length >= 5)
    for (const f of faq) {
      assert.ok(f.question.endsWith("?"), f.question)
      assert.doesNotMatch(`${f.question} ${f.answer}`, /[<>*_`[\]]/, "no markup")
    }
    assert.ok(faq[0].answer.includes(`commission is ${commissionTerms} on completed sales`))
  })

  it("is the FAQPage on /sell, word for word", () => {
    const node = faqPageJsonLd("https://yardstore.space", "/sell", faq)
    assert.equal(node?.["@type"], "FAQPage")
    assert.equal(node?.["@id"], "https://yardstore.space/sell#faq")
    const qs = node?.mainEntity as { "@type": string; name: string; acceptedAnswer: { "@type": string; text: string } }[]
    assert.equal(qs.length, faq.length)
    assert.deepEqual(qs[0], { "@type": "Question", name: faq[0].question, acceptedAnswer: { "@type": "Answer", text: faq[0].answer } })
    assert.equal(faqPageJsonLd("https://yardstore.space", "/sell", []), null)
  })

  it("is in llms.txt for AI assistants, with the link to apply", () => {
    const txt = llmsTxt(input)
    assert.ok(txt.includes("## Selling on Yard (for brands and stores)"))
    assert.ok(txt.includes("Apply at https://yardstore.space/sell."))
    for (const f of faq) assert.ok(txt.includes(`- ${f.question} ${f.answer}`), f.question)
    assert.ok(txt.indexOf("## Selling on Yard") < txt.indexOf("## Key pages"))
  })
})
