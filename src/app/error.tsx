"use client"

import Link from "next/link"
import { SomethingBroke } from "@/components/feedback/something-broke"

/** Route-level error boundary. A broken root layout goes to global-error.tsx. */
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <SomethingBroke error={error} onRetry={reset} home={<Link href="/">Back to Discover</Link>} />
}
