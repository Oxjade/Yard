"use client"

import { useMemo } from "react"
import { storefrontTemplates, storefrontType } from "@/components/storefront/theme"
import { ChoiceCard, ChoiceGroup } from "@/components/studio/growth/form"
import type { ImageAsset, StorefrontTemplate, StorefrontTypePreset } from "@/lib/data/types"
import { resolveShopPalette } from "@/lib/storefront/colours"
import { cn } from "@/lib/utils"
import { ColourPicker, colourPickerNote } from "./colour-picker"
import { ControlGroup } from "./parts"
import { TemplateThumb } from "./template-thumb"
import type { EditorConfig } from "./model"

/** Specimen sizes, on the type scale, that give each preset about the same width in the panel. */
const specimenSize: Record<StorefrontTypePreset, string> = {
  condensed: "text-3xl",
  grotesk: "text-2xl",
  expanded: "text-xl",
}

/**
 * Template, colours and typography: the same three choices as onboarding's storefront
 * step, drawn with the same Studio choice cards so a selection reads the same everywhere.
 */
export function DesignControls({
  config,
  brandName,
  cover,
  onChange,
}: {
  config: EditorConfig
  brandName: string
  cover: ImageAsset
  onChange: (patch: Partial<EditorConfig>) => void
}) {
  const palette = useMemo(() => (config.colours ? resolveShopPalette(config.colours) : null), [config.colours])

  return (
    <>
      <ControlGroup id="sf-template" title="Template" description="The layout of your storefront. Your sections, products and words carry over.">
        <ChoiceGroup id="sf-template" label="Template" value={config.template} onValueChange={(v) => onChange({ template: v as StorefrontTemplate })} className="grid-cols-2 gap-3">
          {(Object.keys(storefrontTemplates) as StorefrontTemplate[]).map((t) => (
            <ChoiceCard key={t} value={t} className="gap-2 p-1.5">
              <TemplateThumb template={t} cover={cover} accent={config.accent} palette={palette} />
              <span className="block px-1 pb-1">
                <span className="block text-[13px] text-ink">{storefrontTemplates[t].label}</span>
                <span className="sr-only">. {storefrontTemplates[t].description}</span>
              </span>
            </ChoiceCard>
          ))}
        </ChoiceGroup>
        <p className="mt-3 text-xs text-ink-2" aria-hidden>
          {storefrontTemplates[config.template].description}
        </p>
      </ControlGroup>

      <ControlGroup id="sf-colours" title="Colours" description={colourPickerNote}>
        <ColourPicker id="sf-colours" value={{ accent: config.accent, colours: config.colours ?? null }} onChange={onChange} />
      </ControlGroup>

      <ControlGroup id="sf-type" title="Typography" description="The headline type for your name and section titles. Body text stays the same.">
        <ChoiceGroup id="sf-type" label="Typography" value={config.typePreset} onValueChange={(v) => onChange({ typePreset: v as StorefrontTypePreset })}>
          {(Object.keys(storefrontType) as StorefrontTypePreset[]).map((key) => {
            const t = storefrontType[key]
            return (
              <ChoiceCard key={key} value={key} className="grid gap-2 px-3.5 pt-3.5 pb-3">
                {/* A specimen of the storefront's own headline type, set in the brand's name. */}
                <span aria-hidden className={cn("block truncate leading-none text-ink", t.family, specimenSize[key])}>{brandName}</span>
                <span className="block">
                  <span className="block text-[13px] text-ink">{t.label}</span>
                  <span className="mt-0.5 block text-xs text-ink-3">{t.description}</span>
                </span>
              </ChoiceCard>
            )
          })}
        </ChoiceGroup>
      </ControlGroup>
    </>
  )
}
