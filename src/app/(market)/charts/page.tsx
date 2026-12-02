import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"
import { ChartsApp } from "@/components/charts/charts-app"
import { ControlsSkeleton, LeaderboardSkeleton } from "@/components/charts/skeleton"
import { parseBoardState } from "@/components/charts/state"
import { SampleChip } from "@/components/ui/sample-chip"
import { getBoard, getScopes } from "@/server/charts"
import { pageReadAllowed } from "@/server/charts/limit"
import { getEnv } from "@/server/env"
import { log } from "@/server/log"
import { JsonLd } from "@/components/seo/json-ld"
import { breadcrumbJsonLd, collectionPageJsonLd } from "@/lib/seo/json-ld"
import { publicOrigin } from "@/lib/seo/url"
import type { ChartBoardDto } from "@/lib/api/contracts/charts"

export const metadata: Metadata = {
  title: "Charts",
  description: "What's moving on Yard, Nigeria's marketplace: top brands, trending, emerging, most followed and wishlisted, top drops and city charts, daily to monthly.",
  alternates: { canonical: "/charts" },
}

/** The board on screen as a ranked ItemList (brands link to their storefront, drops to their page). Sponsored slots are left out. */
function ChartsJsonLd({ board }: { board: ChartBoardDto }) {
  if (board.state !== "ok" || !board.entries.length) return null
  const base = publicOrigin()
  const entries = board.entries.slice(0, 50).map((e) =>
    e.subject.type === "drop" && e.drop
      ? { name: `${e.drop.name} (${e.brand.name})`, path: `/drops/${encodeURIComponent(e.drop.slug)}` }
      : { name: e.brand.name, path: `/brands/${encodeURIComponent(e.brand.handle)}` },
  )
  return (
    <JsonLd
      nodes={[
        collectionPageJsonLd(base, { name: "Charts", description: "What's moving on Yard right now: brands and drops ranked by activity.", path: "/charts", entries, order: "ascending" }),
        breadcrumbJsonLd(base, [
          { name: "Home", path: "/" },
          { name: "Charts", path: "/charts" },
        ]),
      ]}
    />
  )
}

/**
 * /charts (§6.3). The static shell holds the heading and skeletons; the first board is rendered on
 * the server inside Suspense (after connection(), so nothing reads the database at build time),
 * then the client keeps it live over /api/charts.
 */
type SearchParams = Promise<Record<string, string | string[] | undefined>>

export default function ChartsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="mx-auto max-w-page px-4 pt-28 pb-24 md:px-8 md:pt-32">
      <header className="grid gap-4 lg:grid-cols-[1fr_minmax(0,26rem)] lg:items-end lg:gap-12">
        <h1 className="font-display text-display-lg text-ink">Charts</h1>
        <div className="grid gap-3 lg:justify-items-start lg:pb-1">
          <p className="max-w-xl text-pretty text-[0.9375rem] leading-relaxed text-ink-2">What&apos;s moving on Yard right now.</p>
          {/* Read at request time (the header is the prerendered shell): demo only, never baked in at build. */}
          <Suspense fallback={null}>
            <SampleActivityChip />
          </Suspense>
        </div>
      </header>

      <Suspense
        fallback={
          <div className="mt-6 grid gap-6 md:mt-8">
            <div className="h-7" />
            <ControlsSkeleton />
            <LeaderboardSkeleton />
          </div>
        }
      >
        <BoardLoader searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

/** "Includes sample activity" with sample data on (demo); production has no sample activity. */
async function SampleActivityChip() {
  await connection()
  if (!getEnv().seedDemo) return null
  return <SampleChip label="Includes sample activity" title="Rankings include sample activity in this build." className="justify-self-start" />
}

async function BoardLoader({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams
  await connection()
  const state = parseBoardState({ get: (k) => (typeof sp[k] === "string" ? (sp[k] as string) : null) })
  let initial, scopes
  try {
    // Same per-caller budget as GET /api/charts; over it, the client loads (and is limited) itself.
    if (await pageReadAllowed()) {
      scopes = await getScopes()
      initial = await getBoard(state)
    }
  } catch (e) {
    // The client shows the loading state and its own error state with Retry.
    log.error("[yard] /charts first render failed", e)
  }
  return (
    <>
      {initial ? <ChartsJsonLd board={initial} /> : null}
      <ChartsApp initial={initial} initialScopes={scopes} />
    </>
  )
}
