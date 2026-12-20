import { CompetitorPage, alternativesMetadata } from "@/components/market/alternatives/alternatives"
import { labeld } from "@/lib/seo/alternatives"

export const metadata = alternativesMetadata(labeld)

/** /alternatives/labeld: Yard compared with Labeld, facts and sources in src/lib/seo/alternatives.ts. */
export default function LabeldAlternativePage() {
  return <CompetitorPage competitor={labeld} />
}
