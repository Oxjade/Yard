"use client"

import { reportFunnelError } from "@/components/funnel/report-funnel"
import { useEffect, useMemo, useState } from "react"
import Image from "next/image"
import { CircleNotchIcon as Loader2, UploadSimpleIcon as Upload } from "@phosphor-icons/react"
import { ChoiceCard, ChoiceGroup, FieldMessage, Panel } from "@/components/studio/growth/form"
import { errorMessage } from "@/lib/api/errors"
import { ColourPicker, colourPickerNote } from "@/components/studio/storefront-editor/colour-picker"
import { TemplateThumb } from "@/components/studio/storefront-editor/template-thumb"
import { storefrontTemplates, storefrontType } from "@/components/storefront/theme"
import { categoryBySlug } from "@/lib/data/catalog"
import type { ImageAsset, StorefrontTemplate, StorefrontTypePreset } from "@/lib/data/types"
import { resolveShopPalette } from "@/lib/storefront/colours"
import { cn } from "@/lib/utils"
import { ImagePicker } from "../image-picker"
import { uploadOnboardingImage } from "../remote"
import { coverOptions, suggestedTemplate, suggestedType } from "../options"
import { StepForm, useStepForm, type StepProps } from "../step-form"
import { useOnboarding, type ImageRef } from "../store"
import { validateStorefront } from "../validation"

const typeKeys = Object.keys(storefrontType) as StorefrontTypePreset[]
const templateKeys = Object.keys(storefrontTemplates) as StorefrontTemplate[]

/** TemplateThumb draws with an image asset; only its src is used. */
const asAsset = (ref: ImageRef): ImageAsset => ({ src: ref.src, alt: ref.alt, width: 1600, height: 1200 })

export function StorefrontStep({ onNext }: StepProps) {
  const data = useOnboarding((s) => s.data)
  const update = useOnboarding((s) => s.update)
  const { storefront, brand } = data
  const set = (patch: Partial<typeof storefront>) => update("storefront", patch)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [reading, setReading] = useState(false)

  const form = useStepForm(() => validateStorefront(useOnboarding.getState().data.storefront), onNext)
  const e = form.errors

  const suggestion = brand.category ? suggestedTemplate[brand.category] : "editorial"
  const library = useMemo(() => coverOptions(brand.category), [brand.category])
  // Two rows of four. A cover from elsewhere (an upload) takes the first slot.
  const chosen = storefront.cover
  const covers: ImageRef[] = chosen && !library.slice(0, 8).some((c) => c.src === chosen.src) ? [chosen, ...library.filter((c) => c.src !== chosen.src).slice(0, 7)] : library.slice(0, 8)
  // Template thumbnails use the chosen cover, or the first library photo until one is chosen.
  const thumbCover = asAsset(chosen ?? library[0])
  const palette = storefront.colours ? resolveShopPalette(storefront.colours) : null
  const specimen = brand.name.trim() ? brand.name.trim().split(" ")[0] : "Aa"

  // Start from the template that suits the category, so a first storefront takes one look, not four decisions.
  useEffect(() => {
    const s = useOnboarding.getState().data.storefront
    if (!s.template && !s.templateEdited) update("storefront", { template: suggestion, typePreset: suggestedType[suggestion] })
  }, [suggestion, update])

  async function onUpload(files: File[]) {
    setUploadError(null)
    setReading(true)
    try {
      const image = await uploadOnboardingImage(files[0])
      set({ cover: { ...image, alt: `${brand.name.trim() || "Brand"} storefront cover` } })
    } catch (error) {
      setUploadError(errorMessage(error, "We couldn't upload that image. Try a JPG or PNG."))
      reportFunnelError("seller_setup", "upload_failed", "cover")
    } finally {
      setReading(false)
    }
  }

  return (
    <StepForm formRef={form.formRef} onSubmit={form.onSubmit} errors={e}>
      <Panel title="Cover photo" description="The first thing shoppers see. Wide photos work best, at least 1600 px across.">
        <div className="grid gap-2">
          <ChoiceGroup
            id="ob-cover"
            label="Cover photo"
            value={storefront.cover?.src ?? null}
            onValueChange={(src) => {
              const pick = covers.find((c) => c.src === src)
              if (pick) set({ cover: pick })
            }}
            error={e.cover}
            className="grid-cols-4"
          >
            {covers.map((c, i) => (
              <ChoiceCard key={c.src} value={c.src} aria-label={c.source === "upload" ? "Your uploaded cover" : `Library photo ${i + 1}: ${c.alt}`} className="overflow-hidden border-transparent p-0">
                <span className="relative block aspect-[4/3]">
                  <Image src={c.src} alt="" fill sizes="(min-width: 640px) 140px, 22vw" unoptimized={c.src.startsWith("/api/")} className="object-cover" />
                  {c.source === "upload" ? <span className="glass absolute bottom-1.5 left-1.5 rounded-[4px] px-1.5 py-0.5 text-[10px] text-ink">Yours</span> : null}
                </span>
              </ChoiceCard>
            ))}
          </ChoiceGroup>
          <ImagePicker
            id="ob-cover-upload"
            label="Upload your own cover photo"
            onFiles={onUpload}
            onError={setUploadError}
            invalid={!!uploadError}
            describedBy={uploadError ? "ob-cover-error" : "ob-cover-hint"}
            className="flex h-12 items-center justify-center gap-2 rounded-lg border border-dashed border-line bg-surface/40 px-3 text-[13px] text-ink-2 hover:border-violet/60 hover:text-ink"
          >
            {reading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Upload className="size-4" aria-hidden />}
            <span>{reading ? "Adding your cover" : "Upload your own"}</span>
            <span className="hidden text-xs text-ink-3 sm:inline">or drop it here</span>
          </ImagePicker>
          <FieldMessage id="ob-cover" error={uploadError ?? e.cover} hint="Sample photos are placeholders. Swap in your own any time from Storefront." />
        </div>
      </Panel>

      <Panel title="Colours" description={colourPickerNote}>
        <ColourPicker id="ob-colours" value={storefront} onChange={set} />
      </Panel>

      <Panel title="Typography" description="The headline type for your name and section titles. Body text stays the same.">
        <ChoiceGroup id="ob-type" label="Typography" value={storefront.typePreset} onValueChange={(v) => set({ typePreset: v as StorefrontTypePreset })} className="grid-cols-1 sm:grid-cols-3">
          {typeKeys.map((key) => {
            const t = storefrontType[key]
            return (
              <ChoiceCard key={key} value={key} className="flex flex-row items-center gap-3 p-3 sm:flex-col sm:items-stretch sm:gap-2">
                {/* A specimen of the storefront's own headline type, set in the brand's name. */}
                <span aria-hidden className={cn("block w-24 shrink-0 truncate text-xl leading-none text-ink sm:w-auto sm:text-2xl", t.family)}>{specimen}</span>
                <span className="min-w-0">
                  <span className="block text-[13px] text-ink">{t.label}</span>
                  <span className="block text-[11px] leading-snug text-ink-3">{t.description}</span>
                </span>
              </ChoiceCard>
            )
          })}
        </ChoiceGroup>
      </Panel>

      <Panel title="Template" description="The layout of your storefront. You can rearrange its sections later in the editor.">
        <ChoiceGroup
          id="ob-template"
          label="Template"
          value={storefront.template}
          onValueChange={(v) => set({ template: v as StorefrontTemplate, templateEdited: true })}
          error={e.template}
          className="grid-cols-2 gap-3"
        >
          {templateKeys.map((key) => {
            const t = storefrontTemplates[key]
            return (
              <ChoiceCard key={key} value={key} className="flex flex-col gap-2.5 p-2 sm:p-2.5">
                <TemplateThumb template={key} cover={thumbCover} accent={storefront.accent} palette={palette} />
                <span className="px-0.5 pb-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-[13px] font-medium text-ink">{t.label}</span>
                    {key === suggestion && brand.category ? <span className="rounded-[4px] bg-white/6 px-1.5 py-0.5 text-[10px] text-ink-2">Suits {categoryBySlug.get(brand.category)?.name.toLowerCase()}</span> : null}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-ink-3">{t.description}</span>
                </span>
              </ChoiceCard>
            )
          })}
        </ChoiceGroup>
        <div className="mt-2"><FieldMessage id="ob-template" error={e.template} /></div>
      </Panel>
    </StepForm>
  )
}
