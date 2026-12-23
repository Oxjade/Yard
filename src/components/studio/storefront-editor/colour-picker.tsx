"use client"

import { useState } from "react"
import { CheckIcon as Check } from "@phosphor-icons/react"
import { Input } from "@/components/ui/input"
import { ChoiceCard, ChoiceGroup, Field, inputClass } from "@/components/studio/growth/form"
import type { ShopColourPair, StorefrontAccent } from "@/lib/data/types"
import { contrastRatio, currentLook, ownShopColours, resolveShopPalette, shopLooks, shopPaletteOf, typedShopColour, type ShopLook, type ShopPalette } from "@/lib/storefront/colours"
import { cn } from "@/lib/utils"

/** What the picker reads and writes: the two colour fields of a storefront's config. */
export type ShopColourChoice = { accent: StorefrontAccent; colours: ShopColourPair | null }

/** Said beside the picker's title, in the editor and in onboarding. */
export const colourPickerNote = "Pick a look and your whole shop changes: the page, the buttons and every product page."

/** A look as it is in the seller film: a ring in the button colour around the page colour. */
function LookDot({ look, on }: { look: ShopLook; on: boolean }) {
  const { page, main, ink } = shopPaletteOf(look)
  return (
    // The thin rim keeps a black ring visible on Studio's black.
    <span className="inline-flex size-9 items-center justify-center rounded-full border border-white/20" style={{ backgroundColor: main }}>
      <span className="inline-flex size-[18px] items-center justify-center rounded-full" style={{ backgroundColor: page, color: ink }}>
        {on ? <Check weight="bold" className="size-3" aria-hidden /> : null}
      </span>
    </span>
  )
}

/** One of the brand's own two colours: the browser's colour picker, and a box to type or paste a code into. */
function OwnColour({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (hex: string) => void }) {
  // Only while the code is being typed; otherwise the box says what the shop has.
  const [typed, setTyped] = useState<string | null>(null)
  return (
    <Field id={id} label={label}>
      <div className="flex gap-2">
        <label className="relative inline-flex size-11 shrink-0 cursor-pointer rounded-md border border-line p-1 transition-colors hover:border-ink-2/40 has-focus-visible:border-violet has-focus-visible:ring-2 has-focus-visible:ring-violet md:size-9">
          <span className="size-full rounded-[4px] border border-white/20" style={{ backgroundColor: value }} aria-hidden />
          <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0" aria-label={`Pick the ${label.toLowerCase()} colour`} />
        </label>
        <Input
          id={id}
          value={typed ?? value.toUpperCase()}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const { text, colour } = typedShopColour(e.target.value)
            setTyped(text)
            if (colour) onChange(colour)
          }}
          // A code left half typed goes back to the colour the shop has; "#FFF" is a whole one.
          onBlur={() => {
            const short = typed === null ? null : typedShopColour(typed, true).colour
            if (short) onChange(short)
            setTyped(null)
          }}
          spellCheck={false}
          autoCapitalize="characters"
          autoCorrect="off"
          autoComplete="off"
          className={cn(inputClass, "tabular")}
        />
      </div>
    </Field>
  )
}

/** The one thing worth saying about a pair: what we do so shoppers can still use the shop. Never an error. */
function help({ main, page, mainEdge, tone }: ShopPalette) {
  if (mainEdge) return "Your buttons get an outline so shoppers can see them."
  if (contrastRatio(main, page) < 3) return `Words in your button colour are a little ${tone === "light" ? "darker" : "lighter"} so shoppers can read them.`
  return null
}

/**
 * A shop's colours: the ready looks, then two pickers for the brand's own. The same control in the
 * storefront editor and in onboarding's storefront step. Every pair works (lib/storefront/colours
 * sees to readable text and visible buttons), so there is nothing here to get wrong.
 */
export function ColourPicker({ id, value, onChange }: { id: string; value: ShopColourChoice; onChange: (next: ShopColourChoice) => void }) {
  const look = currentLook(value)
  const palette = shopPaletteOf(value)
  const own = (patch: Partial<ShopColourPair>) => onChange(ownShopColours(value.accent, { page: palette.page, main: palette.main, ...patch }))
  const note = value.colours ? help(resolveShopPalette(value.colours)) : null

  return (
    <div className="grid gap-5">
      <ChoiceGroup
        id={id}
        label="Looks"
        value={look?.id ?? null}
        onValueChange={(v) => {
          const next = shopLooks.find((l) => l.id === v)
          if (next) onChange({ accent: next.accent, colours: next.colours })
        }}
        className="grid-cols-6 gap-1"
      >
        {shopLooks.map((l) => (
          <ChoiceCard key={l.id} value={l.id} aria-label={l.name} className="flex flex-col items-center gap-1.5 border-transparent bg-transparent px-0 py-2 hover:bg-white/[0.03]">
            <LookDot look={l} on={l.id === look?.id} />
            <span className={cn("text-[11px]", l.id === look?.id ? "text-ink" : "text-ink-2")}>{l.name}</span>
          </ChoiceCard>
        ))}
      </ChoiceGroup>

      <div role="group" aria-labelledby={`${id}-own`} className="grid gap-3">
        <h3 id={`${id}-own`} className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
          Your own colours
          {look ? null : (
            <>
              <Check className="size-3.5 text-violet" aria-hidden />
              <span className="sr-only">, selected</span>
            </>
          )}
        </h3>
        <div className="grid grid-cols-2 gap-3">
          <OwnColour id={`${id}-page`} label="Page" value={palette.page} onChange={(page) => own({ page })} />
          <OwnColour id={`${id}-buttons`} label="Buttons" value={palette.main} onChange={(main) => own({ main })} />
        </div>
        <p role="status" className="text-xs text-ink-3 empty:hidden">{note}</p>
      </div>
    </div>
  )
}
