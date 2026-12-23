import type { Metadata } from "next"
import { metaDescription } from "@/lib/seo/meta"
import { notFound } from "next/navigation"
import { CollectionView } from "@/components/storefront/collection-view"
import { ShopScope } from "@/components/storefront/shop-scope"
import { toCatalogProduct, type PublicCatalogProduct } from "@/lib/api/catalog-products"
import { storefrontBrandFromApi, storefrontConfigFromDto, type StorefrontConfigDto } from "@/lib/api/storefront"
import type { Brand, Collection, Product, StorefrontConfig } from "@/lib/data/types"
import { listPublicProducts, publicCollection, publicStorefront } from "@/server/catalog/public"
import { HttpError } from "@/server/http/errors"
import { JsonLd } from "@/components/seo/json-ld"
import { breadcrumbJsonLd, collectionPageJsonLd } from "@/lib/seo/json-ld"
import { publicOrigin } from "@/lib/seo/url"

/** Collection visibility and existence are resolved from live catalogue data before the page renders. */
export const instant = false
const fallbackConfig: StorefrontConfig = { template: "editorial", accent: "ink", typePreset: "grotesk", intro: "", sections: [] }

async function loadCollectionPage(handle: string, collectionHandle: string) {
  const [{ collection: row }, storefront] = await Promise.all([publicCollection(handle, collectionHandle), publicStorefront(handle)])
  const ids = row.productIds
  const chunks: string[][] = []
  for (let index = 0; index < ids.length; index += 60) chunks.push(ids.slice(index, index + 60))
  const pages = await Promise.all(chunks.map((chunk) => listPublicProducts({ ids: chunk, limit: 60, offset: 0, sort: "new" })))
  const byId = new Map<string, Product>()
  for (const product of pages.flatMap((page) => page.products)) byId.set(product.id, toCatalogProduct(product as PublicCatalogProduct))
  const products = ids.flatMap((id) => {
    const product = byId.get(id)
    return product ? [product] : []
  })

  const configDto = (storefront.storefront?.config as StorefrontConfigDto | undefined) ?? null
  const config = configDto ? storefrontConfigFromDto(configDto) : fallbackConfig
  // The same brand the storefront shows (its published mark, social links), under this collection's cover.
  const storefrontBrand = storefrontBrandFromApi(storefront.brand as Parameters<typeof storefrontBrandFromApi>[0], configDto, products)
  const brand: Brand = {
    ...storefrontBrand,
    cover: { src: row.imageSrc ?? products[0]?.images[0]?.src ?? storefrontBrand.cover.src, alt: storefrontBrand.name, width: 1200, height: 1500 },
    storefront: config,
  }
  const collection: Collection = {
    id: row.id,
    brandId: brand.id,
    handle: row.handle,
    name: row.name,
    description: row.description,
    image: { src: row.imageSrc ?? products[0]?.images[0]?.src ?? "/media/missing.svg", alt: row.name, width: 1200, height: 1500 },
    productIds: ids,
    status: "published",
  }
  const others: Collection[] = storefront.collections.filter((item) => item.id !== row.id).map((item) => ({
    id: item.id,
    brandId: brand.id,
    handle: item.handle,
    name: item.name,
    description: item.description,
    image: { src: item.imageSrc ?? "/media/missing.svg", alt: item.name, width: 1200, height: 1500 },
    productIds: item.productIds,
    status: "published",
  }))
  return { brand, collection, products, others, config, palette: configDto?.palette }
}

export async function generateMetadata({ params }: PageProps<"/brands/[handle]/collections/[collection]">): Promise<Metadata> {
  const { handle, collection } = await params
  try {
    const found = await loadCollectionPage(handle, collection)
    const path = `/brands/${encodeURIComponent(found.brand.handle)}/collections/${encodeURIComponent(found.collection.handle)}`
    return { title: `${found.collection.name}, ${found.brand.name}`, description: metaDescription(found.collection.description, `${found.collection.name}, a collection by ${found.brand.name} on Yard.`), alternates: { canonical: path } }
  } catch {
    return { title: "Collection not found" }
  }
}

export default async function BrandCollectionPage({ params }: PageProps<"/brands/[handle]/collections/[collection]">) {
  const { handle, collection: collectionHandle } = await params
  let found: Awaited<ReturnType<typeof loadCollectionPage>>
  try {
    found = await loadCollectionPage(handle, collectionHandle)
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) notFound()
    throw error
  }
  const base = publicOrigin()
  const brandPath = `/brands/${encodeURIComponent(found.brand.handle)}`
  const path = `${brandPath}/collections/${encodeURIComponent(found.collection.handle)}`
  const structured = [
    collectionPageJsonLd(base, {
      name: `${found.collection.name}, ${found.brand.name}`,
      description: found.collection.description,
      path,
      entries: found.products.map((p) => ({ name: p.name, path: `/products/${encodeURIComponent(p.slug)}`, image: p.images[0]?.src })),
    }),
    breadcrumbJsonLd(base, [
      { name: "Brands", path: "/brands" },
      { name: found.brand.name, path: brandPath },
      { name: found.collection.name, path },
    ]),
  ]
  return (
    <ShopScope brandId={found.brand.id} palette={found.palette}>
      <JsonLd nodes={structured} />
      <CollectionView brand={found.brand} collection={found.collection} products={found.products} others={found.others} storefrontConfig={found.config} />
    </ShopScope>
  )
}
