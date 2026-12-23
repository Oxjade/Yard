"use client"

import { useState } from "react"
import { cn } from "@/lib/utils"

/** The one size scale for brand logos: the tile, its corner and the initials' type. */
const sizes = {
  xs: "size-6 text-[9px] rounded-[4px]",
  sm: "size-8 text-[11px] rounded-[5px]",
  row: "size-10 text-sm rounded-md",
  md: "size-11 text-sm rounded-md",
  tile: "size-12 text-base rounded-lg",
  lg: "size-16 text-xl rounded-lg",
  xl: "size-24 text-3xl rounded-xl",
}
export type BrandLogoSize = keyof typeof sizes

/** "Lagos Threads" → "LT"; "Ọjà" → "ỌJ". */
export function brandInitials(name: string) {
  const words = name.trim().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const text = words.length > 1 ? `${words[0][0]}${words[1][0]}` : (words[0] ?? "").slice(0, 2)
  return text.toUpperCase() || "Y"
}

const markFont = (style?: string) => (style === "expanded" ? "font-wide" : style === "grotesk" ? "font-sans font-bold tracking-tight" : "font-display")

/**
 * A brand's logo, the same shape everywhere: a rounded square with a 1px hairline, the uploaded
 * logo filling it (object-cover). Without a logo, or once it fails to load, the brand's mark (or
 * its initials) in Yard acid on black, in the mark's typeface (Archivo by default).
 * Hidden from screen readers by default, since the brand's name is written beside it (the image
 * still carries "<name> logo" as its alt); pass `alt` where the name isn't written.
 */
export function BrandLogo({ name, src, mark, markStyle, size = "md", alt, className }: { name: string; src?: string | null; mark?: string | null; markStyle?: string; size?: BrandLogoSize; alt?: string; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  const label = alt?.trim() || undefined
  const frame = cn("inline-flex shrink-0 overflow-hidden border border-white/12 bg-obsidian", sizes[size], className)
  if (src && failed !== src)
    return (
      <span className={frame} aria-hidden={label ? undefined : true}>
        {/* eslint-disable-next-line @next/next/no-img-element -- /api/media serves the brand's own upload */}
        <img src={src} alt={label ?? `${name} logo`} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(src)} className="logo-image size-full object-cover" />
      </span>
    )
  return (
    <span className={cn(frame, "items-center justify-center leading-none text-acid select-none", markFont(markStyle))} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {mark?.trim() || brandInitials(name)}
    </span>
  )
}
