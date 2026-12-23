import type { CSSProperties, ReactNode } from "react"
import type { ShopPalette } from "@/lib/storefront/colours"
import { cn } from "@/lib/utils"
import { WhileShown } from "./while-shown"

/**
 * A shop in its own colours (docs/APP.md › Shop colours): the page colour behind everything inside
 * and every colour utility (`bg-acid`, `text-ink`, `border-line`…) re-pointed at the shop's palette,
 * by overriding the theme's variables for the subtree. The parts variables can't say (text on a
 * button, what sits on a photograph) are the "Shop colours" rules in globals.css, keyed on
 * `data-shop-colours`; those for Yard's header and footer around the shop go by `data-shop-shown`,
 * which is there only while the shop is on screen (while-shown.tsx).
 *
 * Without a palette nothing is set and nothing is wrapped: the shop is today's black one.
 *
 * Portals (drawers, dialogs, menus, toasts) render on <body>, outside this, so they stay Yard dark.
 */

/** The attributes and inline style that put an element, and everything in it, in a shop's colours. Empty without a palette. */
export function shopColoursProps(palette: ShopPalette | null | undefined): { "data-shop-colours"?: ShopPalette["tone"]; "data-shop-edge"?: ""; style?: CSSProperties } {
  if (!palette) return {}
  const p = palette
  const style = {
    colorScheme: p.tone,

    // The theme (globals.css @theme). Acid and purple are fills here; as text they are `mainText`.
    "--color-obsidian": p.page,
    "--color-surface": p.surface,
    "--color-card": p.card,
    "--color-elevated": p.elevated,
    "--color-line": p.line,
    "--color-line-soft": p.lineSoft,
    "--color-ink": p.ink,
    "--color-ink-2": p.ink2,
    "--color-ink-3": p.ink2,
    // Hairlines and hovers drawn as thin white (`border-white/10`) become a thin wash of the text colour.
    "--color-white": p.ink,
    "--color-acid": p.main,
    "--color-purple": p.main,
    "--color-violet": p.mainText,
    "--color-danger": p.danger,

    // shadcn's names for the same things (globals.css :root).
    "--background": p.page,
    "--foreground": p.ink,
    "--card-foreground": p.ink,
    "--popover": p.card,
    "--popover-foreground": p.ink,
    "--primary": p.main,
    "--primary-foreground": p.onMain,
    "--secondary": p.elevated,
    "--secondary-foreground": p.ink,
    "--muted": p.surface,
    "--muted-foreground": p.ink2,
    "--accent": p.elevated,
    "--accent-foreground": p.ink,
    "--destructive": p.danger,
    "--border": p.line,
    "--input": p.line,
    "--ring": p.mainText,

    // The storefront's own (theme.ts accentStyle, which steps aside when a shop has colours).
    "--sf-accent": p.mainText,
    "--sf-accent-soft": p.main,
    "--sf-on-accent": p.onMain,
    "--sf-rule": p.mainEdge ?? p.main,
    "--sf-detail": p.mainText,
    "--sf-selected": p.main,
    "--sf-on-selected": p.onMain,

    // Read by the rules in globals.css.
    "--shop-page": p.page,
    "--shop-on-main": p.onMain,
    "--shop-main-hover": p.mainHover,
    "--shop-main-text": p.mainText,
    "--shop-edge": p.mainEdge ?? "transparent",
  } as CSSProperties
  return { "data-shop-colours": p.tone, ...(p.mainEdge ? { "data-shop-edge": "" as const } : {}), style }
}

/** A public page in the shop's colours, on its page colour. Children untouched without a palette. */
export function ShopColours({ palette, className, children }: { palette: ShopPalette | null | undefined; className?: string; children: ReactNode }) {
  if (!palette) return <>{children}</>
  return (
    <div {...shopColoursProps(palette)} className={cn("bg-obsidian text-ink", className)}>
      <WhileShown mark="data-shop-shown" />
      {children}
    </div>
  )
}
