import { CompetitorPage, alternativesMetadata } from "@/components/market/alternatives/alternatives"
import { selar } from "@/lib/seo/alternatives"

export const metadata = alternativesMetadata(selar)

/** /alternatives/selar: Yard compared with Selar, facts and sources in src/lib/seo/alternatives.ts. */
export default function SelarAlternativePage() {
  return <CompetitorPage competitor={selar} />
}
