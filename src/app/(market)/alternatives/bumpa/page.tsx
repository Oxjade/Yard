import { CompetitorPage, alternativesMetadata } from "@/components/market/alternatives/alternatives"
import { bumpa } from "@/lib/seo/alternatives"

export const metadata = alternativesMetadata(bumpa)

/** /alternatives/bumpa: Yard compared with Bumpa, facts and sources in src/lib/seo/alternatives.ts. */
export default function BumpaAlternativePage() {
  return <CompetitorPage competitor={bumpa} />
}
