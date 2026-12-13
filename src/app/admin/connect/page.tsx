import type { Metadata } from "next"
import { ConnectView } from "@/components/admin/platform/connect/connect-view"

export const metadata: Metadata = { title: "Connect Claude" }

export default function AdminConnectPage() {
  return <ConnectView />
}
