import "server-only"
import type { AdminProfile, BrandProfile, SessionDto, ShopperProfile } from "@/lib/api/contracts/session"
import { getEnv } from "../env"
import { photoSrc } from "../media/dto"
import { db } from "../db"
import { membershipsOf } from "../studio-app/core"
import { getAdmin, getBrandActor, getShopper, type AdminActor, type BrandActor, type ShopperActor } from "./dal"

/** Narrow profiles for GET /api/session and the demo sign-in response (§2.1). Never tokens. */
export const shopperProfileOf = (a: ShopperActor): ShopperProfile => ({ id: a.userId, name: a.name, email: a.email, status: a.status, demo: a.demo, photoSrc: photoSrc(a.photoMediaId, "shopper") })

export const brandProfileOf = (a: BrandActor): BrandProfile => ({
  userId: a.userId,
  name: a.name,
  brand: { id: a.brand.id, handle: a.brand.handle, name: a.brand.name, reviewStatus: a.brand.reviewStatus as BrandProfile["brand"]["reviewStatus"], logoSrc: a.brand.logoMediaId ? `/api/media/${encodeURIComponent(a.brand.logoMediaId)}?as=brand` : null, city: a.brand.city, country: a.brand.country, currency: a.brand.currency },
  role: a.role,
  permissions: a.permissions,
  // Yard setup works on a real founding brand: Studio reads its live data, even for a demo admin.
  demo: a.role === "yard_setup" ? false : a.demo,
  photoSrc: photoSrc(a.photoMediaId, "brand"),
})

export const adminProfileOf = (a: AdminActor): AdminProfile => ({ id: a.userId, name: a.name, role: a.role, permissions: a.permissions, demo: a.demo, photoSrc: photoSrc(a.photoMediaId, "admin") })

/** The account's Yard admin role (admin_members), or null. */
async function adminRoleOf(userId: string) {
  const d = await db()
  const m = await d.query.adminMembers.findFirst({ where: (am, { eq }) => eq(am.userId, userId), columns: { role: true } })
  return m?.role ?? null
}

export async function sessionSnapshot(): Promise<SessionDto> {
  const [shopper, brand, admin] = await Promise.all([getShopper(), getBrandActor(), getAdmin()])
  const env = getEnv()
  return {
    shopper: shopper ? { ...shopperProfileOf(shopper), brands: await membershipsOf(await db(), shopper.userId), adminRole: await adminRoleOf(shopper.userId) } : null,
    brand: brand ? brandProfileOf(brand) : null,
    admin: admin ? adminProfileOf(admin) : null,
    demoAuth: { ...env.demoAuth },
    sampleData: env.seedDemo,
    socials: env.socials,
  }
}
