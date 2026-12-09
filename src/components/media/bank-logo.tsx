"use client"

import { useState } from "react"
import { BankIcon } from "@phosphor-icons/react"
import { bankLogoFor } from "@/lib/bank-logos"
import { cn } from "@/lib/utils"

const sizes = {
  xs: { tile: "size-5 rounded-[4px]", icon: "size-3", px: 20 },
  sm: { tile: "size-7 rounded-[5px]", icon: "size-3.5", px: 28 },
  md: { tile: "size-9 rounded-md", icon: "size-4", px: 36 },
  lg: { tile: "size-11 rounded-lg", icon: "size-5", px: 44 },
}

/**
 * A bank's logo on a rounded-square tile, looked up by its bank code first, then by its name
 * (src/lib/bank-logos.ts). Unknown banks, and a logo that fails to load, show the generic bank
 * icon on a neutral tile. Self-hosted from public/banks. `alt` is the bank's name; pass
 * `decorative` where the name is already written beside the logo.
 */
export function BankLogo({ code, name, size = "md", decorative = false, className }: { code?: string | null; name?: string | null; size?: keyof typeof sizes; decorative?: boolean; className?: string }) {
  const logo = bankLogoFor({ code, name })
  const [failed, setFailed] = useState<string | null>(null)
  const s = sizes[size]
  const label = name?.trim() || logo?.name || "Bank"
  if (logo && failed !== logo.src)
    return (
      <span className={cn("inline-flex shrink-0 overflow-hidden border border-white/12 bg-white", s.tile, className)} aria-hidden={decorative || undefined}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a 128px static PNG from public/banks */}
        <img src={logo.src} alt={decorative ? "" : label} width={s.px} height={s.px} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(logo.src)} className="size-full object-cover" />
      </span>
    )
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      className={cn("inline-flex shrink-0 items-center justify-center border border-line bg-white/[0.04]", s.tile, className)}
    >
      <BankIcon className={cn(s.icon, "text-ink-2")} aria-hidden />
    </span>
  )
}
