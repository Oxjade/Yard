"use client"

import { Fragment } from "react"
import { ShopProductCard } from "@/components/market/editorial/use-drop-add-block"
import { cn } from "@/lib/utils"
import type { Brand, Collection, Drop, Product, Story, StorefrontConfig, StorefrontSection } from "@/lib/data/types"
import { AnnouncementBar, CollectionIndex, Container, PreviewPlaceholder, StorefrontFooter, headerClearance, type StorefrontContext } from "./parts"
import { AllProductsSection, type ProductPaging } from "./sections/all-products"
import { CollectionsSection, collectionHref } from "./sections/collections"
import { DropsSection, groupDrops } from "./sections/drops"
import { FeaturedProductsSection } from "./sections/featured-products"
import { HeroSection } from "./sections/hero"
import { LookbookSection } from "./sections/lookbook"
import { LiveSocialFeed, SocialFeedSection, SocialPreviewNote, type SocialPreviewState } from "./sections/social-feed"
import { StorySection } from "./sections/story"
import { accentStyle, collectionIndexId, collectionsAnchorId, lookbookFrames, resolveCollections, resolveFeatured, resolveSocialPosts, saleProducts, storefrontType } from "./theme"
import type { SocialPostDto } from "@/lib/api/contracts/social"

export type StorefrontRendererProps = {
  brand: Brand
  config: StorefrontConfig
  /** The brand's published products, in the brand's own order. */
  products: Product[]
  /**
   * Live server storefronts: `products` starts with the newest `listed` products (one API page),
   * followed by older ones a section names. All products pages through the rest with Load more,
   * and the hero counts `total`.
   */
  productPaging?: ProductPaging
  collections: Collection[]
  drops: Drop[]
  stories: Story[]
  /**
   * Draft preview inside Brand Studio: no header clearance, no navigation away, Follow is
   * inert, and empty sections show a placeholder instead of disappearing.
   */
  preview?: boolean
  /**
   * The brand's published social posts, when the caller already has them (the Studio editor's
   * preview). Absent on the live storefront: the Social feed section fetches its own.
   */
  socialPosts?: SocialPostDto[]
  /**
   * Preview only: the brand's posts aren't available yet (loading, no brand session, another
   * brand's session, or an error). The section then says why, without claiming it's hidden live.
   */
  socialPreviewState?: SocialPreviewState
  className?: string
}

const SOCIAL_EMPTY = "Connect Instagram or TikTok, or upload posts in Content Studio."

/**
 * Renders a brand storefront from its config. Pure: everything comes from props, so the
 * live page and the Studio editor render exactly the same thing. Layouts use container
 * queries, so a draft renders correctly in an editor pane of any width.
 */
export function StorefrontRenderer({ brand, config, products, productPaging, collections, drops, stories, preview = false, socialPosts, socialPreviewState, className }: StorefrontRendererProps) {
  const ctx: StorefrontContext = {
    brand,
    template: config.template,
    accent: config.accent,
    coloured: !!config.colours,
    type: storefrontType[config.typePreset] ?? storefrontType.condensed,
    preview,
  }
  const sections = config.sections.filter((s) => s.enabled)
  const announcement = config.announcement?.text?.trim() ? config.announcement : null
  const sale = saleProducts(products)
  const hasHero = sections.some((s) => s.type === "hero")
  const allProducts = sections.find((s) => s.type === "all-products")
  const featuredSection = sections.find((s) => s.type === "featured-products")
  const shopTarget = products.length ? (allProducts ?? featuredSection) : undefined
  const shopHref = shopTarget ? `#sf-${shopTarget.id}` : undefined

  const featuredCount = config.template === "editorial" ? 5 : config.template === "studio" ? 3 : 4
  // Drop and collection photographs: a lookbook frame showing one links to that release.
  const releases = [
    ...drops.map((d) => ({ image: d.image, href: `/drops/${d.slug}`, label: d.name })),
    ...collections.map((c) => ({ image: c.image, href: collectionHref(brand.handle, c), label: c.name })),
  ]

  // Sections other than the hero are numbered in the order they appear.
  let counter = 0
  let rendered = 0

  function renderSection(section: StorefrontSection, first: boolean, opening: boolean) {
    const index = section.type === "hero" ? 0 : ++counter
    const common = { ctx, section, first, index }
    switch (section.type) {
      case "hero":
        return <HeroSection ctx={ctx} section={section} first={first} opening={opening} intro={config.intro || brand.description} products={products} pieces={productPaging?.total} shopHref={shopHref} />
      case "featured-products": {
        const featured = resolveFeatured(section, products, featuredCount)
        if (!featured.length) return placeholder(section, first, index, "Add products in Brand Studio, or pick some for this section.")
        return <FeaturedProductsSection {...common} products={featured} allHref={allProducts && products.length > featured.length ? `#sf-${allProducts.id}` : undefined} />
      }
      case "collections": {
        const list = resolveCollections(section, collections)
        if (!list.length) return placeholder(section, first, index, "Create a collection to show it here.")
        return <CollectionsSection {...common} collections={list} />
      }
      case "drops":
        if (!groupDrops(drops).length) return placeholder(section, first, index, "Schedule a drop to show it here.")
        return <DropsSection {...common} drops={drops} products={products} />
      case "story":
        if (!brand.story.length) return placeholder(section, first, index, "Write your story in Brand Studio settings.")
        return <StorySection {...common} stories={stories} />
      case "lookbook": {
        // Pieces already on the page above the lookbook: the sale strip under the hero, and the
        // featured edit when it comes first. The lookbook fills with other pieces before those.
        const featuredAbove = featuredSection && sections.indexOf(featuredSection) < sections.indexOf(section) ? resolveFeatured(featuredSection, products, featuredCount) : []
        const frames = lookbookFrames(brand, products, config.template === "street" || config.template === "editorial" ? 5 : 4, {
          coverInHero: hasHero,
          releases,
          shownAbove: [featuredAbove.map((p) => p.id), sale.map((p) => p.id)],
        })
        if (frames.length < 3) return placeholder(section, first, index, "A lookbook needs at least three photographs.")
        return <LookbookSection {...common} frames={frames} />
      }
      case "all-products":
        if (!products.length) return placeholder(section, first, index, "Publish a product to show it here.")
        return <AllProductsSection {...common} products={products} paging={productPaging} />
      case "social-feed": {
        // Preview: the editor passes the brand's published posts. Live: the section fetches its own,
        // so the storefront page stays prerendered with no server data dependency.
        if (preview && socialPreviewState) return <SocialPreviewNote {...common} state={socialPreviewState} />
        if (socialPosts) {
          const posts = resolveSocialPosts(section, socialPosts)
          // Truly empty: with no published posts the section is hidden on the live storefront too.
          if (!posts.length) return placeholder(section, first, index, SOCIAL_EMPTY)
          return <SocialFeedSection {...common} posts={posts} />
        }
        if (preview) return placeholder(section, first, index, SOCIAL_EMPTY)
        return <LiveSocialFeed {...common} />
      }
      default:
        return null
    }
  }

  function placeholder(section: StorefrontSection, first: boolean, index: number, reason: string) {
    if (!preview) {
      counter--
      return null
    }
    return <PreviewPlaceholder ctx={ctx} section={section} first={first} index={index} reason={reason} />
  }

  // Under the hero: the collections index (when the collections section is off) and the
  // Sale strip. With no hero they open the page instead.
  const indexCollections = collectionsAnchorId(config, collections) === collectionIndexId ? collections : []
  const leadIns = (atTop: boolean) => {
    const items: React.ReactNode[] = []
    if (indexCollections.length) items.push(<CollectionIndex key="index" ctx={ctx} collections={indexCollections} first={atTop && items.length === 0} />)
    if (sale.length) items.push(<SaleStrip key="sale" ctx={ctx} products={sale} first={atTop && items.length === 0} />)
    return items
  }
  const topLeadIns = hasHero ? [] : leadIns(!announcement)

  return (
    <div
      data-storefront={config.template}
      style={accentStyle(config)}
      className={cn("@container relative w-full", preview && "pb-12", className)}
      onClickCapture={
        preview
          ? (e) => {
              // A preview never navigates away from the editor.
              if ((e.target as HTMLElement).closest("a")) e.preventDefault()
            }
          : undefined
      }
    >
      {/* The hero carries the brand's name as the page's h1; a storefront with its hero turned off still has one. */}
      {!hasHero && !preview ? <h1 className="sr-only">{brand.name}</h1> : null}
      {announcement ? <AnnouncementBar ctx={ctx} text={announcement.text} href={announcement.href} /> : null}

      {topLeadIns}

      {sections.map((section) => {
        const opening = rendered === 0 && topLeadIns.length === 0
        const first = opening && !announcement
        const node = renderSection(section, first, opening)
        if (node) rendered++
        return (
          <Fragment key={section.id}>
            {node}
            {section.type === "hero" ? leadIns(false) : null}
          </Fragment>
        )
      })}

      {sections.length === 0 && preview ? (
        <Container className="pt-8">
          <div className="rounded-lg border border-dashed border-line px-5 py-16 text-center">
            <p className="text-sm text-ink">Every section is hidden</p>
            <p className="mt-1 text-sm text-ink-2">Turn a section on to see your storefront here.</p>
          </div>
        </Container>
      ) : null}

      <StorefrontFooter ctx={ctx} />
    </div>
  )
}

/**
 * Promotions: reduced pieces, shown whenever the brand has any. On phones it reads as a
 * section with the standard two-up grid; from tablet up it is a card with the note beside
 * the pieces. One or two pieces keep a fixed card width so names and both prices fit, and the
 * card hugs them: the pieces sit right after the note instead of across an empty band.
 */
function SaleStrip({ ctx, products, first }: { ctx: StorefrontContext; products: Product[]; first: boolean }) {
  const n = products.length
  const few = n <= 2
  return (
    <section aria-labelledby="sf-sale-title" className={cn(first ? (ctx.preview ? "pt-8" : headerClearance) : "mt-10 @3xl:mt-14")}>
      <Container>
        <div
          className={cn(
            "grid gap-6 border-t border-line-soft pt-6 @3xl:items-center @3xl:gap-10 @3xl:rounded-lg @3xl:border @3xl:bg-card @3xl:p-6",
            few ? "@3xl:w-fit @3xl:grid-cols-[minmax(0,20rem)_auto]" : "@3xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]",
          )}
        >
          <div className="max-w-md">
            <h2 id="sf-sale-title" className={cn(ctx.type.family, ctx.type.title, "text-ink")}>Sale</h2>
            <p className="mt-2 text-sm leading-relaxed text-ink-2">
              {n === 1 ? "One piece is" : `${n} pieces are`} reduced at {ctx.brand.name} while stock lasts. Prices show in your currency.
            </p>
          </div>
          <div
            className={cn(
              "grid gap-x-3 gap-y-8 @2xl:gap-x-4",
              n === 1 ? "max-w-72 grid-cols-1 @3xl:w-64" : few ? "grid-cols-2 @3xl:grid-cols-[repeat(2,16rem)]" : "grid-cols-2 @xl:grid-cols-3 @5xl:grid-cols-5",
            )}
          >
            {products.map((p) => (
              <ShopProductCard key={p.id} product={p} variant="compact" sizes={few ? "(min-width: 768px) 16rem, 45vw" : "(min-width: 1024px) 14vw, 45vw"} />
            ))}
          </div>
        </div>
      </Container>
    </section>
  )
}
