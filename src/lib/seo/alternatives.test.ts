import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { site } from "../../config/site"
import { commissionTerms } from "../commission"
import {
  alternativesPages,
  breakEvenSales,
  CHECKED_ON,
  competitors,
  faqMarkup,
  HUB_ROWS,
  hub,
  hubTable,
  lastChecked,
  sharedFaq,
  sourcesOf,
  trademarkNote,
  yardSolves,
} from "./alternatives"
import { faqPageJsonLd, webPageJsonLd } from "./json-ld"
import { llmsTxt, type LlmsInput } from "./llms"
import { isPrivatePage, META_DESCRIPTION_MAX } from "./meta"
import { sellFaq } from "./sell-faq"
import { STATIC_PAGES, staticSitemapEntries } from "./static-pages"

const base = "https://yardstore.space"
const pages = [hub, ...competitors]
/** The title as the browser shows it: the root layout's template adds " — Yard". */
const fullTitle = (t: string) => `${t} — ${site.name}`
const plain = /[<>*_`[\]]/
const isoDate = /^\d{4}-\d{2}-\d{2}$/
const sentences = (t: string) => t.split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean)

describe("comparison pages: facts about other platforms", () => {
  it("every row about another platform cites at least one dated source with what it says", () => {
    for (const c of competitors) {
      assert.ok(c.rows.length >= 5, c.name)
      for (const r of c.rows) {
        assert.ok(r.them.text.trim(), `${c.name} ${r.key}`)
        assert.ok(r.them.sources.length >= 1, `${c.name} ${r.key}: no source`)
        for (const s of r.them.sources) {
          assert.match(s.url, /^https:\/\//, `${c.name} ${r.key}`)
          assert.ok(s.title.trim() && s.evidence.trim(), `${c.name} ${r.key}: ${s.url}`)
          assert.match(s.checkedOn, isoDate)
          assert.ok(s.checkedOn <= new Date().toISOString().slice(0, 10), "checked in the future")
          assert.ok(s.readVia === "page" || s.readVia === "search-excerpt")
        }
      }
    }
  })

  it("links each platform's own pricing page and home page", () => {
    for (const c of competitors) {
      assert.match(c.pricingUrl, /^https:\/\//)
      assert.match(c.homeUrl, /^https:\/\//)
    }
  })

  it("every platform has the hub's rows, and the hub table has a claim per platform", () => {
    for (const c of competitors) for (const key of HUB_ROWS) assert.ok(c.rows.some((r) => r.key === key), `${c.name} lacks ${key}`)
    assert.equal(hubTable.length, HUB_ROWS.length)
    for (const r of hubTable) assert.deepEqual(r.them.map((t) => t.name), competitors.map((c) => c.name))
  })

  it("says nothing disparaging, never 'free forever', never a hard-coded commission", () => {
    const text = JSON.stringify({ hub, competitors, yardSolves })
    assert.doesNotMatch(text, /expensive|hidden fee|scam|rip-?off|terrible|worst|free forever/i)
    // Yard's terms come from site.ts through the commission helpers, so they can't drift.
    const source = readFileSync(path.join(import.meta.dirname, "alternatives.ts"), "utf8")
    assert.doesNotMatch(source, /3\.5%|0\.035|12 February|2027/)
  })

  it("is dated: the sources list, the page's lastModified and the trademark note agree", () => {
    for (const c of competitors) {
      const claims = c.rows.map((r) => r.them)
      assert.equal(lastChecked(claims), CHECKED_ON)
      assert.ok(sourcesOf(claims).length >= 1)
      assert.equal(new Set(sourcesOf(claims).map((s) => s.url)).size, sourcesOf(claims).length, "deduplicated")
    }
    assert.match(trademarkNote(["Selar"]), /^Selar is a trademark of its owner\. Yard isn't affiliated with, endorsed by or sponsored by it\./)
    assert.match(trademarkNote(["Selar", "Bumpa", "Labeld"]), /^Selar, Bumpa and Labeld are trademarks of their owners\./)
  })

  it("break-even sales follow the commission rate in site.ts", () => {
    assert.equal(breakEvenSales(5_000, 0.035), 143_000)
    assert.equal(breakEvenSales(15_000, 0.035), 429_000)
    assert.equal(breakEvenSales(5_000), Math.round(5_000 / site.commissionRate / 1000) * 1000)
  })
})

describe("comparison pages: what search engines and AI assistants read", () => {
  it("titles fit 60 characters with the site name, descriptions 155, both say free", () => {
    for (const p of pages) {
      assert.ok(fullTitle(p.title).length <= 60, `${fullTitle(p.title)} (${fullTitle(p.title).length})`)
      assert.ok(p.description.length <= META_DESCRIPTION_MAX, `${p.path}: ${p.description.length}`)
      assert.match(p.title, /free/i)
      assert.match(p.description, /free/i)
      assert.match(p.h1, /free/i)
      assert.ok(p.description.includes(commissionTerms), `${p.path}: commission wording`)
    }
  })

  it("opens with a direct answer of two or three sentences that states the commission", () => {
    for (const p of pages) {
      const n = sentences(p.answer).length
      assert.ok(n >= 2 && n <= 3, `${p.path}: ${n} sentences`)
      assert.ok(p.answer.includes(commissionTerms), p.path)
    }
  })

  it("answers the questions brands search for, in plain text", () => {
    for (const c of competitors) {
      const qs = c.faq.map((f) => f.question)
      assert.ok(qs.includes(`Is there a free alternative to ${c.name}?`), c.name)
      assert.ok(qs.includes(`Is ${site.name} free?`), c.name)
      assert.ok(qs.includes(`Does ${site.name} handle delivery?`), c.name)
      assert.ok(qs.includes(`Can I move my products from ${c.name} to ${site.name}?`), c.name)
    }
    for (const p of pages) {
      for (const f of p.faq) {
        assert.ok(f.question.endsWith("?"), f.question)
        assert.doesNotMatch(`${f.question} ${f.answer}`, plain, "no markup")
      }
      const yardFree = p.faq.find((f) => f.question === `Is ${site.name} free?`)!
      assert.ok(yardFree.answer.includes(`commission is ${commissionTerms} on completed sales`))
    }
  })

  it("marks up only visible questions, word for word, and each repeated question once across the site", () => {
    const marked = new Map<string, string>()
    for (const p of pages) {
      const node = faqPageJsonLd(base, p.path, faqMarkup(p))!
      assert.equal(node["@id"], `${base}${p.path}#faq`)
      const qs = node.mainEntity as { name: string; acceptedAnswer: { text: string } }[]
      const visible = new Map(p.faq.map((f) => [f.question, f.answer]))
      for (const q of qs) {
        assert.equal(visible.get(q.name), q.acceptedAnswer.text, `${p.path}: "${q.name}" is not on the page as marked up`)
        assert.ok(!marked.has(q.name), `"${q.name}" is marked up on ${marked.get(q.name)} and ${p.path}`)
        marked.set(q.name, p.path)
      }
      assert.ok(qs.length >= 3, `${p.path}: FAQPage has ${qs.length} questions`)
    }
    // /sell's FAQPage is another one on the site: none of its questions are repeated here.
    for (const f of sellFaq(site.name)) assert.ok(!marked.has(f.question), f.question)
    // The shared questions are shown on every page and marked up on the hub.
    for (const f of sharedFaq) {
      for (const p of pages) assert.ok(p.faq.includes(f), `${p.path} doesn't show "${f.question}"`)
      assert.equal(marked.get(f.question), hub.path)
    }
  })

  it("has a WebPage about each platform", () => {
    for (const c of competitors) {
      const page = webPageJsonLd(base, { path: c.path, name: c.h1, description: c.answer, dateModified: CHECKED_ON, mentions: [{ name: c.name, url: c.homeUrl }] })
      assert.equal(page["@type"], "WebPage")
      assert.equal(page.url, `${base}${c.path}`)
      assert.equal(page.inLanguage, "en-NG")
      assert.deepEqual(page.mentions, [{ "@type": "Organization", name: c.name, url: c.homeUrl }])
    }
  })

  it("every page is a route, public, in the sitemap with its date, and not private", () => {
    const routes = path.join(import.meta.dirname, "../../app/(market)")
    const entries = staticSitemapEntries(base)
    assert.equal(alternativesPages.length, pages.length)
    for (const p of pages) {
      assert.ok(existsSync(path.join(routes, p.path, "page.tsx")), `no route for ${p.path}`)
      assert.equal(isPrivatePage(p.path), false)
      const entry = entries.find((e) => e.url === `${base}${p.path}`)
      assert.ok(entry, `${p.path} not in the sitemap`)
      assert.match(entry.lastModified ?? "", isoDate)
      assert.equal(entry.changeFrequency, "monthly")
      assert.ok((entry.priority ?? 0) > 0.5)
    }
    assert.equal(new Set(STATIC_PAGES.map((p) => p.path)).size, STATIC_PAGES.length, "no duplicate paths")
    assert.ok(entries.some((e) => e.url === `${base}/sell`))
  })

  it("is in llms.txt: the hub under Key pages, and each page's direct answer", () => {
    const input: LlmsInput = { base, name: site.name, tagline: site.tagline, description: site.description, categories: [], totals: { brands: 0, products: 0 }, checkout: "bachs", generatedAt: "2026-12-20T12:00:00.000Z" }
    const txt = llmsTxt(input)
    assert.ok(txt.includes(`\n## ${site.name} compared with Selar, Bumpa and Labeld\n`))
    for (const p of pages) assert.ok(txt.includes(`- [${p.title}](${base}${p.path}): ${p.answer}`), p.path)
    const keyPages = txt.slice(txt.indexOf("## Key pages"))
    assert.ok(keyPages.includes(`(${base}/alternatives)`))
  })
})
