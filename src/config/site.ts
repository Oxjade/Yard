/**
 * The platform's name and global copy. The product is called Yard: copy reads `site.name`
 * ("Sign in to Yard") rather than spelling it, and wordmarks set it in capitals with CSS
 * (`uppercase`), so the name lives here alone. Storage keys, event names and ids still carry
 * the old working name ("nocturne-…") on purpose: renaming them would drop what browsers have
 * already saved.
 */
export const site = {
  name: "Yard",
  shortName: "Yard",
  /**
   * Other names people search Yard by: the domain and its handle (yardstore.space, @yardstore).
   * Yard's Organization and WebSite JSON-LD carry them as alternateName, and the home title names
   * the first one, so a search for "yardstore" lands on Yard itself.
   */
  alternateNames: ["Yardstore", "Yard Store", "yardstore.space"],
  tagline: "Buy anything. Sell anything.",
  description: "A marketplace of brands and trusted stores, Nigeria first. Buy anything, sell anything: fashion, beauty, home, art and more.",
  /**
   * The default page title and the home page's (at most 60 characters): Yard, the name people
   * search it by (Yardstore), the brand line and where it sells. Every kind of brand, and trusted
   * stores, sell on Yard: fashion is featured, never the whole story.
   */
  seoTitle: "Yard (Yardstore) — Buy anything. Sell anything. | Nigeria",
  /** The default search snippet, the home page's and Yard's JSON-LD description (at most 155 characters). */
  seoDescription:
    "Yard (Yardstore) is Nigeria's marketplace for brands and trusted stores. Shop fashion, beauty, home, art and more, or open a store and sell. One checkout.",
  /** Commission on each completed sale (3.5%). */
  commissionRate: 0.035,
  /** Launch offer: no commission on sales placed before this moment (UTC), for every brand. */
  launchFreeUntil: "2027-02-12T00:00:00Z",
} as const

export type NavItem = { href: string; label: string }

/**
 * The desktop header's links (§7.1). Shop and Categories stay in the header, as the owner asked;
 * they are also first in the search overlay's Browse row and in the footer.
 */
export const marketNav: NavItem[] = [
  { href: "/", label: "Discover" },
  { href: "/brands", label: "Brands" },
  { href: "/shop", label: "Shop" },
  { href: "/categories", label: "Categories" },
  { href: "/charts", label: "Charts" },
  { href: "/around", label: "Around" },
  { href: "/drops", label: "Drops" },
  { href: "/following", label: "Following" },
]

/**
 * The search overlay's Browse row (§7.3), in this order: what the phone home bar's Explore tab
 * opens on, so Charts and Drops are two taps from anywhere.
 */
export const browseLinks: NavItem[] = [
  { href: "/shop", label: "Shop" },
  { href: "/charts", label: "Charts" },
  { href: "/around", label: "Around" },
  { href: "/drops", label: "Drops" },
  { href: "/brands", label: "Brands" },
  { href: "/categories", label: "Categories" },
  { href: "/sell", label: "Sell on Yard" },
]
