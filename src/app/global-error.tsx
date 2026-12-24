"use client"

import { SomethingBroke } from "@/components/feedback/something-broke"
import "./globals.css"

/**
 * When the root layout itself breaks, nothing of it is left: this page brings its own document and
 * styles, and says the same as error.tsx. Both ways out load the page again, because what is left in
 * memory may be what broke.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  return (
    <html lang="en" className="dark">
      <body>
        <title>Something broke — Yard</title>
        <SomethingBroke
          error={error}
          onRetry={() => window.location.reload()}
          // eslint-disable-next-line @next/next/no-html-link-for-pages -- a full load, not a move inside the broken page
          home={<a href="/">Back to Discover</a>}
        />
      </body>
    </html>
  )
}
