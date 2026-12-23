import Image from "next/image"
import { shopColoursProps } from "@/components/storefront/shop-colours"
import { shopCoverMelt, storefrontAccents } from "@/components/storefront/theme"
import type { ImageAsset, StorefrontAccent, StorefrontTemplate } from "@/lib/data/types"
import type { ShopPalette } from "@/lib/storefront/colours"
import { cn } from "@/lib/utils"

/** A line of "text" in a thumbnail. */
function Bar({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <span aria-hidden className={cn("absolute block rounded-[1px] bg-ink/80", className)} style={style} />
}

function Photo({ image, sizes, className }: { image: ImageAsset; sizes: string; className?: string }) {
  return (
    <span className={cn("absolute block overflow-hidden", className)}>
      <Image src={image.src} alt="" fill sizes={sizes} unoptimized={image.src.startsWith("/api/")} className="object-cover" />
    </span>
  )
}

/** In a shop's own colours the photograph melts into the page over `className`, and all below is page (as on the shop). */
function Melt({ className, below }: { className: string; below: string }) {
  return (
    <>
      <span className={cn("absolute inset-x-0", className)} style={{ backgroundImage: shopCoverMelt }} />
      <span className={cn("absolute inset-x-0 bottom-0 bg-obsidian", below)} />
    </>
  )
}

/**
 * A miniature of each template's opening screen, drawn with the brand's own cover and
 * colours, so the choice reads as a layout rather than a name. `sizes` is the thumbnail's own
 * width: the default fits a two-column grid in the editor's side panel (full width below lg).
 */
export function TemplateThumb({
  template,
  cover,
  accent: accentKey,
  palette,
  sizes = "(min-width: 1024px) 160px, 50vw",
}: {
  template: StorefrontTemplate
  cover: ImageAsset
  accent: StorefrontAccent
  /** The shop's own colours, when it has them. */
  palette?: ShopPalette | null
  sizes?: string
}) {
  const accent = palette ? palette.mainEdge ?? palette.main : (storefrontAccents[accentKey] ?? storefrontAccents.violet).rule
  const acc = { backgroundColor: accent }
  return (
    <span aria-hidden {...shopColoursProps(palette)} className="relative block aspect-[4/3] w-full overflow-hidden rounded-[5px] bg-obsidian">
      {template === "editorial" ? (
        <>
          <Photo image={cover} sizes={sizes} className="inset-0" />
          {palette ? (
            <>
              <span className="on-photo absolute inset-x-0 top-0 h-[55%] bg-gradient-to-b from-obsidian/85 via-obsidian/60 via-60% to-transparent" />
              <Melt className="top-[35%] h-[35%]" below="top-[70%]" />
            </>
          ) : (
            <span className="absolute inset-0 bg-gradient-to-b from-obsidian/80 via-obsidian/10 to-obsidian" />
          )}
          <Bar className="on-photo top-[9%] right-[8%] left-[8%] h-px bg-ink/40" />
          <Bar className="on-photo top-[16%] left-[8%] h-[16%] w-[70%] bg-ink" />
          <Bar className="bottom-[22%] left-[8%] h-[5%] w-[38%]" />
          <Bar className="bottom-[14%] left-[8%] h-[5%] w-[28%]" />
          <Bar className="right-[8%] bottom-[12%] h-[9%] w-[22%] rounded-[2px]" style={acc} />
        </>
      ) : null}

      {template === "minimal" ? (
        <>
          <span className="absolute top-[12%] right-[7%] bottom-[12%] w-[44%] overflow-hidden rounded-[3px]">
            <Image src={cover.src} alt="" fill sizes={sizes} loading="eager" unoptimized={cover.src.startsWith("/api/")} className="object-cover" />
          </span>
          <Bar className="top-[18%] left-[8%] size-[9%] rounded-[2px] border border-ink/30 bg-transparent" />
          <Bar className="top-[40%] left-[8%] h-[9%] w-[34%] bg-ink" />
          <Bar className="top-[55%] left-[8%] h-[3.5%] w-[30%] bg-ink/45" />
          <Bar className="top-[61%] left-[8%] h-[3.5%] w-[24%] bg-ink/45" />
          <Bar className="bottom-[14%] left-[8%] h-[8%] w-[16%] rounded-[2px]" style={acc} />
        </>
      ) : null}

      {template === "street" ? (
        <>
          <Photo image={cover} sizes={sizes} className="inset-x-0 top-0 h-[64%] grayscale-[0.35]" />
          {palette ? (
            <>
              <span className="on-photo absolute inset-x-0 top-0 h-[64%] bg-obsidian/25" />
              <Melt className="top-[14%] h-[22%]" below="top-[36%]" />
            </>
          ) : (
            <span className="absolute inset-x-0 top-0 h-[64%] bg-gradient-to-t from-obsidian via-obsidian/40 to-obsidian/30" />
          )}
          <Bar className={cn("left-[6%] h-[4%] w-[30%]", palette ? "top-[37%]" : "top-[26%]")} style={acc} />
          <Bar className={cn("left-[6%] w-[86%] bg-ink", palette ? "top-[44%] h-[16%]" : "top-[36%] h-[22%]")} />
          <span className="absolute inset-x-0 top-[64%] h-[16%] border-y-2 bg-obsidian" style={{ borderColor: accent }} />
          <Bar className="top-[69%] left-[6%] h-[6%] w-[6%] rounded-[1px] bg-ink/70" />
          <Bar className="top-[70%] left-[16%] h-[4%] w-[30%] bg-ink/45" />
          <Bar className="top-[69%] right-[6%] h-[6%] w-[18%] rounded-[1px]" style={acc} />
          <Bar className="bottom-[8%] left-[6%] h-[4%] w-[60%] bg-ink/45" />
        </>
      ) : null}

      {template === "studio" ? (
        <>
          <Bar className="top-[11%] left-[7%] size-[8%] rounded-[2px] border border-ink/30 bg-transparent" />
          <Bar className="top-[24%] left-[7%] h-[11%] w-[44%] bg-ink" />
          <Bar className="top-[24%] right-[7%] h-[3.5%] w-[32%] bg-ink/45" />
          <Bar className="top-[30%] right-[7%] h-[3.5%] w-[26%] bg-ink/45" />
          <span className="absolute top-[46%] bottom-[9%] left-[7%] w-[44%] rounded-[2px] border border-ink/15 bg-card p-[3%]">
            <span className="relative block h-full w-full overflow-hidden rounded-[1px]">
              <Image src={cover.src} alt="" fill sizes={sizes} loading="eager" unoptimized={cover.src.startsWith("/api/")} className="object-cover" />
            </span>
          </span>
          <span className="absolute top-[46%] bottom-[9%] left-[54%] w-[18%] rounded-[2px] border border-ink/15 bg-card" />
          <span className="absolute top-[46%] right-[7%] bottom-[9%] w-[18%] rounded-[2px] border border-ink/15 bg-card" />
          <Bar className="top-[41%] left-[7%] h-px w-[86%] bg-ink/20" />
          <Bar className="right-[7%] bottom-[4%] h-[2.5%] w-[8%]" style={acc} />
        </>
      ) : null}
    </span>
  )
}
