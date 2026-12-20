/**
 * Yard's fixed public pages, the ones no database row stands behind: the first entries of the
 * sitemap (src/server/seo/catalog.ts sitemapEntries) in this order. A page listed here with a
 * lastModified is also announced to IndexNow once per change (staticPagesDue in ./indexnow), so
 * give a page one only when its content has a real date to carry. Nothing discovers routes on its
 * own: a new public page reaches the sitemap only once it is added here. Pure.
 */
import { alternativesPages } from "./alternatives"
import type { SitemapEntry } from "./sitemap"
import { absoluteUrl } from "./url"

export type StaticPage = { path: string; priority: number; changeFrequency: SitemapEntry["changeFrequency"]; lastModified?: string }

export const STATIC_PAGES: readonly StaticPage[] = [
  { path: "/", priority: 1, changeFrequency: "daily" },
  { path: "/shop", priority: 0.9, changeFrequency: "daily" },
  { path: "/brands", priority: 0.9, changeFrequency: "daily" },
  { path: "/drops", priority: 0.8, changeFrequency: "daily" },
  { path: "/categories", priority: 0.7, changeFrequency: "weekly" },
  { path: "/charts", priority: 0.6, changeFrequency: "weekly" },
  { path: "/around", priority: 0.6, changeFrequency: "weekly" },
  { path: "/sell", priority: 0.8, changeFrequency: "monthly" },
  // How Yard compares with other places brands sell (src/lib/seo/alternatives.ts): dated by the
  // day their facts were last checked.
  ...alternativesPages.map((p): StaticPage => ({ path: p.path, priority: 0.7, changeFrequency: "monthly", lastModified: p.lastModified })),
  { path: "/support", priority: 0.4, changeFrequency: "monthly" },
  { path: "/legal/terms", priority: 0.2, changeFrequency: "yearly" },
  { path: "/legal/privacy", priority: 0.2, changeFrequency: "yearly" },
  { path: "/legal/refunds", priority: 0.2, changeFrequency: "yearly" },
  { path: "/legal/seller-agreement", priority: 0.2, changeFrequency: "yearly" },
]

/** The fixed pages as sitemap entries for this origin. */
export function staticSitemapEntries(base: string): SitemapEntry[] {
  return STATIC_PAGES.map((p) => ({ url: absoluteUrl(base, p.path), changeFrequency: p.changeFrequency, priority: p.priority, ...(p.lastModified ? { lastModified: p.lastModified } : {}) }))
}
