import { AlternativesHub, alternativesMetadata } from "@/components/market/alternatives/alternatives"
import { hub } from "@/lib/seo/alternatives"

export const metadata = alternativesMetadata(hub)

/** /alternatives: Yard next to Selar, Bumpa and Labeld for Nigerian brands (src/lib/seo/alternatives.ts). */
export default function AlternativesPage() {
  return <AlternativesHub />
}
