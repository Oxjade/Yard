"use client"

import { useState } from "react"
import { useHydrated } from "@/hooks/use-hydrated"

type Mark = "data-shop-shown" | "data-shop-cover"

/** React runs the clean-up when Next hides the route this is on, and the callback again when it comes back. */
const markWhileShown = (mark: Mark) => (el: HTMLElement | null) => {
  if (!el) return
  el.setAttribute(mark, "")
  return () => el.removeAttribute(mark)
}

const refs: Record<Mark, ReturnType<typeof markWhileShown>> = {
  "data-shop-shown": markWhileShown("data-shop-shown"),
  "data-shop-cover": markWhileShown("data-shop-cover"),
}

/**
 * An empty element that carries `mark` only while the page it is on is on screen. For rules outside
 * that page (Yard's header, footer and menus: globals.css, "Shop colours"): Next keeps the last few
 * routes in the document, hidden, where a plain attribute would still match `:has()` and leave
 * the next page dressed for a shop the visitor has left
 * (node_modules/next/dist/docs/01-app/02-guides/preserving-ui-state.md › Global styles).
 *
 * The server's HTML has the mark, so the first paint is right without JavaScript. An element made
 * in the browser never has it from React, because it may be made while its route is already hidden.
 */
export function WhileShown({ mark }: { mark: Mark }) {
  const hydrated = useHydrated()
  const [inHtml] = useState(!hydrated)
  return <span hidden ref={refs[mark]} {...(inHtml ? { [mark]: "" } : {})} />
}
