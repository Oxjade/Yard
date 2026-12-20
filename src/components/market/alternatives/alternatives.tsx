import type { Metadata } from "next"
import Link from "next/link"
import type { ReactNode } from "react"
import { defaultShareImage } from "@/components/brand/yard-images"
import { LegalList } from "@/components/market/legal-page"
import { JsonLd } from "@/components/seo/json-ld"
import { Button } from "@/components/ui/button"
import { site } from "@/config/site"
import {
  competitors,
  faqMarkup,
  hub,
  hubTable,
  lastChecked,
  longDate,
  monthYear,
  sourcesOf,
  trademarkNote,
  yardSolves,
  type Competitor,
  type Source,
  type SourcedClaim,
  type Step,
} from "@/lib/seo/alternatives"
import { breadcrumbJsonLd, faqPageJsonLd, webPageJsonLd, type Crumb } from "@/lib/seo/json-ld"
import { metaDescription } from "@/lib/seo/meta"
import type { SellFaq } from "@/lib/seo/sell-faq"
import { publicOrigin } from "@/lib/seo/url"

/**
 * The comparison pages (/alternatives and /alternatives/<slug>), written like /sell: the same
 * column, hero, card grids, steps, FAQ and closing card. Every word comes from
 * src/lib/seo/alternatives.ts; the facts about other platforms carry their sources on the page.
 * No photos: a brand's photo next to another platform's name could read as that brand's choice.
 */

const LINK = "text-violet underline-offset-4 hover:underline"
const LINK_CARD = "group rounded-lg border border-line-soft bg-card p-5 transition-colors hover:border-ink-2/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet"

/** Title, description, canonical and share cards for a comparison page. */
export function alternativesMetadata(page: { path: string; title: string; description: string }): Metadata {
  const description = metaDescription(page.description)
  return {
    title: page.title,
    description,
    alternates: { canonical: page.path },
    openGraph: { type: "website", siteName: site.name, locale: "en_NG", url: page.path, title: page.title, description, images: [defaultShareImage] },
    twitter: { card: "summary_large_image", title: page.title, description, images: [defaultShareImage] },
  }
}

export const sellCrumb: Crumb = { name: `Sell on ${site.name}`, path: "/sell" }
export const hubCrumb: Crumb = { name: hub.crumb, path: hub.path }

/** Sell on Yard / Free alternatives / … : the visible trail, the page itself last. */
function Trail({ crumbs }: { crumbs: Crumb[] }) {
  const last = crumbs.length - 1
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-2">
        {crumbs.map((c, i) => (
          <li key={c.path} className="flex min-w-0 items-center gap-2">
            {i > 0 ? (
              <span aria-hidden className="text-ink-3">
                /
              </span>
            ) : null}
            {i === last ? (
              <span aria-current="page" className="truncate text-ink">
                {c.name}
              </span>
            ) : (
              <Link href={c.path} className="-my-2 inline-flex min-h-10 items-center rounded-md transition-colors duration-150 hover:text-ink">
                {c.name}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  )
}

function Hero({ crumbs, h1, answer, note }: { crumbs: Crumb[]; h1: string; answer: string; note: ReactNode }) {
  return (
    <section className="min-w-0 max-w-4xl">
      <Trail crumbs={crumbs} />
      <h1 className="mt-3 font-display text-display-lg text-balance text-ink">{h1}</h1>
      <p className="mt-5 max-w-3xl text-base leading-relaxed text-pretty text-ink-2">{answer}</p>
      <div className="mt-8 flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
        <Button asChild variant="primary" size="lg">
          <Link href="/studio/onboarding">Apply to sell</Link>
        </Button>
        <Button asChild variant="secondary" size="lg">
          <Link href="/sell">How selling on {site.name} works</Link>
        </Button>
      </div>
      <p className="mt-4 text-sm text-ink-3">{note}</p>
    </section>
  )
}

function Section({ id, title, intro, children }: { id: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-20" aria-labelledby={id}>
      <h2 id={id} className="font-display text-display-sm text-ink">
        {title}
      </h2>
      {intro ? <p className="mt-3 max-w-3xl text-sm leading-relaxed text-pretty text-ink-2">{intro}</p> : null}
      <div className="mt-8">{children}</div>
    </section>
  )
}

/** Links a claim to its entries in the source list below the table ("1", "2"). */
function SourceMarks({ claim, numbers, idPrefix }: { claim: SourcedClaim; numbers: Map<string, number>; idPrefix: string }) {
  return (
    <span className="ml-1 inline-flex gap-1 align-super text-xs">
      {claim.sources
        .map((s) => ({ s, n: numbers.get(s.url)! }))
        .sort((a, b) => a.n - b.n)
        .map(({ s, n }) => (
          <a key={s.url} href={`#${idPrefix}-${n}`} className={LINK} aria-label={`Source ${n}: ${s.title}`}>
            {n}
          </a>
        ))}
    </span>
  )
}

type TableRow = { key: string; topic: string; yard: string; them: SourcedClaim[] }

/** Topic column on phones and the width of every other column, in rem: a column fits beside the pinned topic on a 360px phone. */
const TOPIC_REM = 7
const COLUMN_REM = 13

/**
 * Yard beside one or more other platforms, a row per topic; a sideways scroll on phones, the topic
 * column pinned. Fixed layout, so each platform's column is as wide as the others and, on a phone,
 * one whole column shows beside the topic without cutting its lines. On the page background, not a
 * card: the violet source links keep 4.5:1 there (on bg-card they would be 4.3:1).
 */
function ComparisonTable({ caption, names, rows, idPrefix }: { caption: string; names: string[]; rows: TableRow[]; idPrefix: string }) {
  const sources = sourcesOf(rows.flatMap((r) => r.them))
  const numbers = new Map(sources.map((s, i) => [s.url, i + 1]))
  return (
    <>
      <div className="overflow-x-auto overscroll-x-contain rounded-lg border border-line-soft">
        <table className="w-full table-fixed text-sm" style={{ minWidth: `${TOPIC_REM + (names.length + 1) * COLUMN_REM}rem` }}>
          <caption className="sr-only">{caption}</caption>
          <thead className="border-b border-line-soft text-xs text-ink-3">
            <tr>
              <th scope="col" className="sticky left-0 z-10 w-28 bg-obsidian px-3 py-2.5 text-left font-normal md:w-48 md:px-4">
                <span className="sr-only">Topic</span>
              </th>
              <th scope="col" className="px-3 py-2.5 text-left font-normal text-ink md:px-4">
                {site.name}
              </th>
              {names.map((n) => (
                <th key={n} scope="col" className="px-3 py-2.5 text-left font-normal md:px-4">
                  {n}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line-soft">
            {rows.map((r) => (
              <tr key={r.key} className="align-top">
                <th scope="row" className="sticky left-0 z-10 bg-obsidian px-3 py-3 text-left font-medium text-ink md:px-4">
                  {r.topic}
                </th>
                <td className="px-3 py-3 leading-relaxed text-pretty text-ink-2 md:px-4">{r.yard}</td>
                {r.them.map((claim, i) => (
                  <td key={names[i]} className="px-3 py-3 leading-relaxed text-pretty text-ink-2 md:px-4">
                    {claim.text}
                    <SourceMarks claim={claim} numbers={numbers} idPrefix={idPrefix} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <SourceList sources={sources} idPrefix={idPrefix} />
    </>
  )
}

function SourceList({ sources, idPrefix }: { sources: Source[]; idPrefix: string }) {
  return (
    <div className="mt-6 max-w-3xl">
      <h3 className="text-base text-ink">Sources</h3>
      <ol className="mt-3 grid list-decimal gap-2 pl-5 text-sm leading-relaxed text-ink-2 marker:text-ink-3">
        {sources.map((s, i) => (
          <li key={s.url} id={`${idPrefix}-${i + 1}`} className="scroll-mt-28 break-words">
            <a href={s.url} className={LINK}>
              {s.title}
            </a>
            , checked {longDate(s.checkedOn)}
          </li>
        ))}
      </ol>
    </div>
  )
}

function Cards({ items, cols = "sm:grid-cols-2 lg:grid-cols-3" }: { items: Step[]; cols?: string }) {
  return (
    <ul className={`grid min-w-0 gap-3 ${cols}`}>
      {items.map((p) => (
        <li key={p.title} className="min-w-0 rounded-lg border border-line-soft bg-card p-5">
          <p className="text-base text-ink">{p.title}</p>
          <p className="mt-2 text-sm leading-relaxed text-pretty text-ink-2">{p.body}</p>
        </li>
      ))}
    </ul>
  )
}

function Steps({ steps }: { steps: Step[] }) {
  return (
    <ol className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {steps.map((s, i) => (
        <li key={s.title} className="min-w-0 rounded-lg border border-line-soft bg-card p-5">
          <span className="inline-flex size-8 items-center justify-center rounded-full bg-purple text-sm font-semibold text-ink">{i + 1}</span>
          <p className="mt-4 text-base text-ink">{s.title}</p>
          <p className="mt-2 text-sm leading-relaxed text-pretty text-ink-2">{s.body}</p>
        </li>
      ))}
    </ol>
  )
}

function Faq({ faq }: { faq: SellFaq[] }) {
  return (
    <ul className="grid min-w-0 gap-3 md:grid-cols-2">
      {faq.map((f) => (
        <li key={f.question} className="min-w-0 rounded-lg border border-line-soft bg-card p-5">
          <h3 className="text-base text-ink">{f.question}</h3>
          <p className="mt-2 text-sm leading-relaxed text-pretty text-ink-2">{f.answer}</p>
        </li>
      ))}
    </ul>
  )
}

/** Cards linking to comparison pages, each with its one-line summary. */
function ComparisonLinks({ items }: { items: { path: string; title: string; body: string }[] }) {
  return (
    <ul className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((c) => (
        <li key={c.path} className="flex min-w-0">
          <Link href={c.path} className={`${LINK_CARD} w-full`}>
            <p className="text-base text-ink">{c.title}</p>
            <p className="mt-2 text-sm leading-relaxed text-pretty text-ink-2">{c.body}</p>
          </Link>
        </li>
      ))}
    </ul>
  )
}

function ClosingCard() {
  return (
    <section className="mt-20 flex min-w-0 flex-col items-start gap-5 rounded-lg border border-line-soft bg-card p-6 md:flex-row md:items-center md:justify-between md:p-8">
      <div className="min-w-0">
        <p className="text-lg text-ink">Ready to open your storefront?</p>
        <p className="mt-1 text-sm text-ink-2">
          Questions first? See{" "}
          <Link href="/sell" className={LINK}>
            Sell on {site.name}
          </Link>{" "}
          or{" "}
          <Link href="/support" className={LINK}>
            Support
          </Link>
          .
        </p>
      </div>
      <Button asChild variant="primary" size="lg" className="w-full md:w-auto">
        <Link href="/studio/onboarding">Apply to sell</Link>
      </Button>
    </section>
  )
}

function TrademarkNote({ names }: { names: string[] }) {
  return <p className="mt-10 max-w-3xl text-xs leading-relaxed text-pretty text-ink-3">{trademarkNote(names)}</p>
}

/** /alternatives/<slug>: Yard compared with one platform. */
export function CompetitorPage({ competitor: c }: { competitor: Competitor }) {
  const base = publicOrigin()
  const crumbs: Crumb[] = [sellCrumb, hubCrumb, { name: c.crumb, path: c.path }]
  const others = competitors.filter((o) => o.slug !== c.slug)
  const checked = monthYear(lastChecked(c.rows.map((r) => r.them)))
  return (
    <div className="mx-auto max-w-page px-4 pt-28 pb-16 md:px-8 md:pt-32">
      <Hero
        crumbs={crumbs}
        h1={c.h1}
        answer={c.answer}
        note={
          <>
            {c.name} facts checked {checked}. {site.name} isn&apos;t affiliated with {c.name}.
          </>
        }
      />

      <Section
        id={`compare-${c.slug}`}
        title={`${site.name} and ${c.name} compared`}
        intro={
          <>
            Checked {checked} from the public pages listed under the table. Prices and features change, so check{" "}
            <a href={c.pricingUrl} className={LINK}>
              {c.name}&apos;s pricing page
            </a>{" "}
            before you decide.
          </>
        }
      >
        <ComparisonTable caption={`${site.name} and ${c.name} compared, a row per topic`} names={[c.name]} rows={c.rows.map((r) => ({ key: r.key, topic: r.topic, yard: r.yard, them: [r.them] }))} idPrefix={`source-${c.slug}`} />
      </Section>

      <Section id={`who-${c.slug}`} title="Who should switch, and who shouldn't">
        <ul className="grid min-w-0 gap-3 md:grid-cols-2">
          <li className="min-w-0 rounded-lg border border-line-soft bg-card p-5">
            <p className="text-base text-ink">{site.name} suits you if</p>
            <div className="mt-3 text-sm leading-relaxed text-pretty text-ink-2">
              <LegalList>
                {c.switchIf.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </LegalList>
            </div>
          </li>
          <li className="min-w-0 rounded-lg border border-line-soft bg-card p-5">
            <p className="text-base text-ink">Stay on {c.name} if</p>
            <div className="mt-3 text-sm leading-relaxed text-pretty text-ink-2">
              <LegalList>
                {c.stayIf.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </LegalList>
            </div>
          </li>
        </ul>
      </Section>

      <Section id={`solves-${c.slug}`} title={`What changes when you sell on ${site.name}`}>
        <Cards items={yardSolves} />
      </Section>

      <Section id={`move-${c.slug}`} title={`Moving from ${c.name} to ${site.name}`}>
        <Steps steps={c.moveSteps} />
      </Section>

      <Section id={`faq-${c.slug}`} title="Questions brands ask">
        <Faq faq={c.faq} />
      </Section>

      <Section id={`more-${c.slug}`} title="More comparisons">
        <ComparisonLinks
          items={[
            ...others.map((o) => ({ path: o.path, title: o.crumb, body: o.summary })),
            { path: hub.path, title: "Selar, Bumpa and Labeld side by side", body: `All three next to ${site.name}, with what each one is best at.` },
          ]}
        />
      </Section>

      <ClosingCard />
      <TrademarkNote names={[c.name]} />
      <JsonLd
        nodes={[
          webPageJsonLd(base, { path: c.path, name: c.h1, description: c.answer, dateModified: lastChecked(c.rows.map((r) => r.them)), mentions: [{ name: c.name, url: c.homeUrl }] }),
          breadcrumbJsonLd(base, crumbs),
          faqPageJsonLd(base, c.path, faqMarkup(c)),
        ]}
      />
    </div>
  )
}

/** /alternatives: Yard next to Selar, Bumpa and Labeld, with a link to each comparison. */
export function AlternativesHub() {
  const base = publicOrigin()
  const crumbs: Crumb[] = [sellCrumb, hubCrumb]
  const claims = hubTable.flatMap((r) => r.them.map((t) => t.claim))
  const checked = monthYear(lastChecked(claims))
  return (
    <div className="mx-auto max-w-page px-4 pt-28 pb-16 md:px-8 md:pt-32">
      <Hero
        crumbs={crumbs}
        h1={hub.h1}
        answer={hub.answer}
        note={
          <>
            Facts checked {checked}. {site.name} isn&apos;t affiliated with Selar, Bumpa or Labeld.
          </>
        }
      />

      <Section id="compare-each" title={`Compare ${site.name} with each one`}>
        <ComparisonLinks items={competitors.map((c) => ({ path: c.path, title: c.crumb, body: c.summary }))} />
      </Section>

      <Section
        id="compare-all"
        title="At a glance"
        intro={
          <>
            Checked {checked} from the public pages listed under the table. Prices and features change, so check their pricing pages before you decide:{" "}
            {competitors.map((c, i) => (
              <span key={c.slug}>
                {i > 0 ? (i === competitors.length - 1 ? " and " : ", ") : null}
                <a href={c.pricingUrl} className={LINK}>
                  {c.name}
                </a>
              </span>
            ))}
            .
          </>
        }
      >
        <ComparisonTable
          caption={`${site.name}, ${competitors.map((c) => c.name).join(", ")} compared, a row per topic`}
          names={competitors.map((c) => c.name)}
          rows={hubTable.map((r) => ({ key: r.key, topic: r.topic, yard: r.yard, them: r.them.map((t) => t.claim) }))}
          idPrefix="source"
        />
      </Section>

      <Section id="solves" title={`What changes when you sell on ${site.name}`}>
        <Cards items={yardSolves} />
      </Section>

      <Section id="faq" title="Questions brands ask">
        <Faq faq={hub.faq} />
      </Section>

      <ClosingCard />
      <TrademarkNote names={competitors.map((c) => c.name)} />
      <JsonLd
        nodes={[
          webPageJsonLd(base, { path: hub.path, name: hub.h1, description: hub.answer, dateModified: lastChecked(claims), mentions: competitors.map((c) => ({ name: c.name, url: c.homeUrl })) }),
          breadcrumbJsonLd(base, crumbs),
          faqPageJsonLd(base, hub.path, faqMarkup(hub)),
        ]}
      />
    </div>
  )
}

/** /sell's pointer to the comparisons, for brands arriving from another platform. */
export function SwitchingFromSection() {
  return (
    <section className="mt-20" aria-labelledby="sell-switching">
      <h2 id="sell-switching" className="font-display text-display-sm text-ink">
        Switching from {competitors.map((c) => c.name).join(", ").replace(/, ([^,]*)$/, " or $1")}?
      </h2>
      <p className="mt-3 max-w-3xl text-sm leading-relaxed text-pretty text-ink-2">
        See how {site.name} compares, including where each of them is the better fit, or read{" "}
        <Link href={hub.path} className={LINK}>
          all three side by side
        </Link>
        .
      </p>
      <div className="mt-8">
        <ComparisonLinks items={competitors.map((c) => ({ path: c.path, title: c.crumb, body: c.summary }))} />
      </div>
    </section>
  )
}
