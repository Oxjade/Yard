import type { Metadata } from "next"
import { LikesView } from "@/components/admin/trust/likes-view"

export const metadata: Metadata = { title: "What shoppers like" }

export default function AdminLikesPage() {
  return <LikesView />
}
