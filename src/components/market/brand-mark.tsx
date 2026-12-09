import type { Brand } from "@/lib/data/types"
import { BrandLogo, type BrandLogoSize } from "./brand-logo"

/**
 * A brand's logo from its record: the uploaded logo (logoSrc) when it has one, else its
 * typographic mark. Drawn by the shared BrandLogo, so every brand reads as the same shape.
 */
export function BrandMark({ brand, size = "md", className }: { brand: Pick<Brand, "name"> & { mark: { text: string; style: Brand["mark"]["style"] | (string & {}) }; logoSrc?: string | null }; size?: BrandLogoSize; className?: string }) {
  return <BrandLogo name={brand.name} src={brand.logoSrc} mark={brand.mark.text} markStyle={brand.mark.style} size={size} className={className} />
}
