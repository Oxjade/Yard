import type { Metadata } from "next"
import { ExperienceView } from "@/components/admin/trust/experience-view"

export const metadata: Metadata = { title: "Experience" }

export default function AdminExperiencePage() {
  return <ExperienceView />
}
