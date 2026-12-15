import assert from "node:assert/strict"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import { asc, eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/pglite"
import { migrate } from "drizzle-orm/pglite/migrator"
import { brands } from "../db/schema/brands"
import { catalogCategories, catalogImages, catalogOptions, catalogProducts, catalogVariants, stockMovements } from "../db/schema/catalog"
import { users } from "../db/schema/people"
import { onboardingProductOf, syncOnboardingProduct, type OnboardingProductDeps } from "./onboarding-product"

/* A rejected applicant resubmits with a changed product step (catalog/onboarding.ts submitOnboarding):
 * the draft product the first submission created takes the new name, price, photos, sizes and stock,
 * on a real (in-memory) database with every migration applied. */

let pg: PGlite
let d: ReturnType<typeof drizzle>
let n = 0
const deps: OnboardingProductDeps = {
  newId: (prefix) => `${prefix}_t${++n}`,
  moveStock: async (tx, i) => {
    const [row] = await tx.update(catalogVariants).set({ onHand: sql`${catalogVariants.onHand} + ${i.delta}` }).where(eq(catalogVariants.id, i.variantId)).returning({ onHand: catalogVariants.onHand })
    await tx.insert(stockMovements).values({ id: `sm_t${++n}`, variantId: i.variantId, brandId: i.brandId, delta: i.delta, onHandAfter: row.onHand, reason: i.reason, note: i.note ?? null, actorKind: i.actor?.kind ?? "system", actorId: i.actor?.id ?? null })
  },
  skuFor: (size) => `KOFO-TEE-${size}`.toUpperCase(),
}

before(async () => {
  pg = new PGlite()
  d = drizzle(pg)
  await migrate(d, { migrationsFolder: path.join(process.cwd(), "drizzle") })
  await d.insert(catalogCategories).values([
    { slug: "streetwear", name: "Streetwear" },
    { slug: "accessories", name: "Accessories" },
  ])
  await d.insert(users).values({ id: "u_app", kind: "shopper", name: "Applicant", email: "app@example.test", demo: false })
  await d.insert(brands).values({ id: "b_kofo", handle: "kofo", name: "Kofo", city: "Lagos", citySlug: "lagos", country: "NG", currency: "NGN", categories: ["streetwear"], followersBase: 0, timeZone: "Africa/Lagos", reviewStatus: "pending_review", verified: false, joinedAt: "2026-12-01" })
  // What the first submission created: a draft tee in S and M, one library photo.
  await d.insert(catalogProducts).values({ id: "p_first", brandId: "b_kofo", slug: "kofo-tee", title: "Tee", description: "A plain tee, first try.", categorySlug: "streetwear", priceMinor: 1_000_000, currency: "NGN", status: "draft", processingMin: 1, processingMax: 3, createdBy: "u_app", createdAt: new Date("2026-12-01T10:00:00Z") })
  await d.insert(catalogOptions).values({ id: "po_first", productId: "p_first", name: "Size", values: [{ value: "S" }, { value: "M" }], position: 0 })
  await d.insert(catalogVariants).values([
    { id: "pv_s", productId: "p_first", brandId: "b_kofo", sku: "KOFO-TEE-S", options: { Size: "S" }, position: 0, onHand: 5 },
    { id: "pv_m", productId: "p_first", brandId: "b_kofo", sku: "KOFO-TEE-M", options: { Size: "M" }, position: 1, onHand: 2 },
  ])
  await d.insert(catalogImages).values({ id: "pi_old", productId: "p_first", brandId: "b_kofo", path: "/media/objects/tees/1.jpg", alt: "Tee", position: 0 })
  // A product the brand added later in Studio: never the one the application owns.
  await d.insert(catalogProducts).values({ id: "p_later", brandId: "b_kofo", slug: "kofo-cap", title: "Cap", description: "", categorySlug: "streetwear", priceMinor: 500_000, currency: "NGN", status: "draft", createdAt: new Date("2026-12-05T10:00:00Z") })
})

after(async () => {
  await pg?.close()
})

describe("resubmitting a rejected application updates its first product", () => {
  it("finds the product the first submission created", async () => {
    const p = await onboardingProductOf(d, "b_kofo")
    assert.equal(p?.id, "p_first")
  })

  it("applies the new name, price, photos, sizes and stock", async () => {
    const done = await syncOnboardingProduct(
      d,
      {
        productId: "p_first",
        brandId: "b_kofo",
        categorySlug: "accessories",
        currency: "NGN",
        processingMin: 2,
        processingMax: 4,
        actorId: "u_app",
        now: new Date("2026-12-10T10:00:00Z"),
        product: {
          name: "Heavyweight tee ",
          description: "A heavyweight cotton tee, cut boxy.",
          priceMinor: 1_500_000,
          images: [{ path: "/media/objects/tees/2.jpg", alt: "" }, { path: "/media/objects/tees/3.jpg", alt: "Back" }],
          sizes: [
            { label: "m", stock: 8 },
            { label: "L", stock: 3 },
          ],
        },
      },
      deps,
    )
    assert.equal(done, true)

    const [p] = await d.select().from(catalogProducts).where(eq(catalogProducts.id, "p_first"))
    assert.equal(p.title, "Heavyweight tee")
    assert.equal(p.description, "A heavyweight cotton tee, cut boxy.")
    assert.equal(p.priceMinor, 1_500_000)
    assert.equal(p.categorySlug, "accessories")
    assert.deepEqual([p.processingMin, p.processingMax], [2, 4])
    assert.equal(p.version, 2)
    assert.equal(p.slug, "kofo-tee", "the slug stays")

    const [axis] = await d.select().from(catalogOptions).where(eq(catalogOptions.productId, "p_first"))
    assert.deepEqual(axis.values, [{ value: "m" }, { value: "L" }])

    const vs = await d.select().from(catalogVariants).where(eq(catalogVariants.productId, "p_first")).orderBy(asc(catalogVariants.sku))
    const by = Object.fromEntries(vs.map((v) => [v.options.Size, v]))
    assert.equal(by.m.id, "pv_m", "a kept size keeps its variant")
    assert.equal(by.m.sku, "KOFO-TEE-M")
    assert.equal(by.m.onHand, 8)
    assert.equal(by.m.status, "active")
    assert.equal(by.m.position, 0)
    assert.equal(by.L.onHand, 3)
    assert.equal(by.L.sku, "KOFO-TEE-L")
    assert.equal(by.L.position, 1)
    assert.equal(by.S.id, "pv_s")
    assert.equal(by.S.status, "archived", "a dropped size is archived, not deleted")

    const moves = await d.select().from(stockMovements).where(eq(stockMovements.brandId, "b_kofo"))
    assert.deepEqual(moves.map((m) => [m.variantId, m.delta]).sort(), [["pv_m", 6], [by.L.id, 3]].sort())

    const imgs = await d.select().from(catalogImages).where(eq(catalogImages.productId, "p_first")).orderBy(asc(catalogImages.position))
    assert.deepEqual(imgs.map((i) => [i.path, i.alt]), [["/media/objects/tees/2.jpg", "Heavyweight tee "], ["/media/objects/tees/3.jpg", "Back"]])

    const [later] = await d.select().from(catalogProducts).where(eq(catalogProducts.id, "p_later"))
    assert.equal(later.title, "Cap", "the brand's other products are left alone")
  })

  it("brings back an archived size when the applicant adds it again", async () => {
    await syncOnboardingProduct(
      d,
      { productId: "p_first", brandId: "b_kofo", categorySlug: "accessories", currency: "NGN", processingMin: 2, processingMax: 4, actorId: "u_app", now: new Date(), product: { name: "Heavyweight tee", description: "A heavyweight cotton tee, cut boxy.", priceMinor: 1_500_000, images: [{ path: "/media/objects/tees/2.jpg", alt: "" }], sizes: [{ label: "S", stock: 1 }, { label: "M", stock: 8 }, { label: "L", stock: 3 }] } },
      deps,
    )
    const [s] = await d.select().from(catalogVariants).where(eq(catalogVariants.id, "pv_s"))
    assert.equal(s.status, "active")
    assert.equal(s.onHand, 1)
    const all = await d.select().from(catalogVariants).where(eq(catalogVariants.productId, "p_first"))
    assert.equal(all.length, 3, "no duplicate variants")
  })

  it("gives a new size a SKU no other variant of the brand uses", async () => {
    // The plain SKU and the first suffixed one are both taken by the brand's cap.
    await d.insert(catalogVariants).values([
      { id: "pv_cap_xl", productId: "p_later", brandId: "b_kofo", sku: "KOFO-TEE-XL", options: { Size: "XL" }, position: 0 },
      { id: "pv_cap_xl2", productId: "p_later", brandId: "b_kofo", sku: "KOFO-TEE-XL-AAAA", options: { Size: "XL2" }, position: 1 },
    ])
    const suffixes = ["x_AAAA", "x_BBBB"]
    await syncOnboardingProduct(
      d,
      { productId: "p_first", brandId: "b_kofo", categorySlug: "accessories", currency: "NGN", processingMin: 2, processingMax: 4, actorId: "u_app", now: new Date(), product: { name: "Heavyweight tee", description: "A heavyweight cotton tee, cut boxy.", priceMinor: 1_500_000, images: [{ path: "/media/objects/tees/2.jpg", alt: "" }], sizes: [{ label: "S", stock: 1 }, { label: "M", stock: 8 }, { label: "L", stock: 3 }, { label: "XL", stock: 2 }] } },
      { ...deps, newId: (prefix) => (prefix === "x" ? suffixes.shift()! : deps.newId(prefix)) },
    )
    const [xl] = await d.select().from(catalogVariants).where(eq(catalogVariants.productId, "p_first")).then((vs) => vs.filter((v) => v.options.Size === "XL"))
    assert.equal(xl.sku, "KOFO-TEE-XL-BBBB")
    assert.equal(xl.onHand, 2)
  })

  it("leaves a product the brand has put on sale alone", async () => {
    await d.update(catalogProducts).set({ status: "published" }).where(eq(catalogProducts.id, "p_first"))
    const done = await syncOnboardingProduct(
      d,
      { productId: "p_first", brandId: "b_kofo", categorySlug: "streetwear", currency: "NGN", processingMin: 1, processingMax: 3, actorId: "u_app", now: new Date(), product: { name: "Other", description: "Something else entirely here.", priceMinor: 900_000, images: [], sizes: [{ label: "S", stock: 1 }] } },
      deps,
    )
    assert.equal(done, false)
    const [p] = await d.select().from(catalogProducts).where(eq(catalogProducts.id, "p_first"))
    assert.equal(p.title, "Heavyweight tee")
  })
})
