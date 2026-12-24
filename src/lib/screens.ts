/**
 * What each page of Yard is called, for the Control Center's Experience page: a web address becomes
 * a key that never changes and plain words that never say which piece, shop or order it was. Plain
 * module (no server-only): the website, the server and the tests read it. The apps write their
 * screens as these addresses. screens.test.ts checks that every page of the site is here.
 */
export type Screen = { key: string; name: string }

/** Where an address nobody named goes. */
export const OTHER_SCREEN: Screen = { key: "other", name: "Another page" }

/** [address, key, name]. `*` is one part that changes, `**` is anything below. The first that fits wins; keys are stored, so never rename one. */
const SCREENS: readonly (readonly [address: string, key: string, name: string])[] = [
  ["/", "home", "Home"],
  ["/shop", "shop", "Browse and search page"],
  ["/products/*", "product", "Product page"],
  ["/brands", "brands", "Brands page"],
  ["/brands/*", "brand", "Shop page"],
  ["/brands/*/collections/*", "brand_collection", "Shop collection page"],
  ["/categories", "categories", "Categories page"],
  ["/categories/*", "category", "Category page"],
  ["/collections/*", "collection", "Collection page"],
  ["/drops", "drops", "Drops page"],
  ["/drops/*", "drop", "Drop page"],
  ["/stories", "stories", "Stories page"],
  ["/stories/*", "story", "Story page"],
  ["/charts", "charts", "Charts page"],
  ["/around", "around", "Around page"],
  ["/following", "following", "Following page"],
  ["/wishlist", "wishlist", "Wishlist page"],
  ["/bag", "bag", "Bag page"],
  ["/checkout", "checkout", "Checkout page"],
  ["/checkout/confirm", "payment_check", "Payment check page"],
  ["/checkout/confirmation", "order_confirmation", "Order confirmation page"],
  ["/you", "you", "Your World page"],
  ["/you/orders", "orders", "Orders page"],
  ["/you/orders/*", "order", "Order page"],
  ["/orders", "orders", "Orders page"],
  ["/orders/*", "order", "Order page"],
  ["/you/drops", "your_drops", "Your drops page"],
  ["/you/settings", "settings", "Settings page"],
  ["/inbox", "inbox", "Inbox page"],
  ["/notifications", "notifications", "Notifications page"],
  ["/sign-in", "sign_in", "Sign-in page"],
  ["/welcome", "welcome", "Welcome page"],
  ["/auth/invite", "brand_invite", "Brand invitation page"],
  ["/auth/claim", "claim_shop", "Claim your store page"],
  ["/auth/**", "account_link", "Email link page"],
  ["/unsubscribe", "email_preferences", "Email preferences page"],
  ["/sell", "sell", "Sell on Yard page"],
  ["/pickup/*", "pickup_spot", "Pickup spot page"],
  ["/support", "support", "Support page"],
  ["/app-view/support", "support", "Support page"],
  ["/legal/**", "legal", "Legal page"],
  ["/app-view/legal/**", "legal", "Legal page"],
  ["/coming-soon/*", "coming_soon", "Coming soon page"],

  ["/studio", "studio", "Studio overview page"],
  ["/studio/sign-in", "studio_sign_in", "Studio sign-in page"],
  ["/studio/onboarding", "studio_onboarding", "Studio setup page"],
  ["/studio/orders", "studio_orders", "Studio orders page"],
  ["/studio/orders/*", "studio_order", "Studio order page"],
  ["/studio/products", "studio_products", "Studio products page"],
  ["/studio/products/new", "studio_product_new", "Studio new product page"],
  ["/studio/products/quick", "studio_product_quick", "Studio quick add page"],
  ["/studio/products/suggestions/**", "studio_suggestions", "Studio suggestions page"],
  ["/studio/products/*", "studio_product", "Studio product page"],
  ["/studio/inventory", "studio_inventory", "Studio inventory page"],
  ["/studio/collections", "studio_collections", "Studio collections page"],
  ["/studio/storefront", "studio_storefront", "Studio storefront page"],
  ["/studio/storefront/quick", "studio_storefront_quick", "Studio shop setup page"],
  ["/studio/drops", "studio_drops", "Studio drops page"],
  ["/studio/drops/*", "studio_drop", "Studio drop page"],
  ["/studio/inbox", "studio_inbox", "Studio inbox page"],
  ["/studio/customers", "studio_customers", "Studio customers page"],
  ["/studio/analytics", "studio_analytics", "Studio analytics page"],
  ["/studio/payouts", "studio_payouts", "Studio payouts page"],
  ["/studio/shipping", "studio_shipping", "Studio shipping page"],
  ["/studio/locations/**", "studio_locations", "Studio locations page"],
  ["/studio/social/**", "studio_social", "Studio social page"],
  ["/studio/campaigns", "studio_promotions", "Studio promotions page"],
  ["/studio/advertising/**", "studio_advertising", "Studio advertising page"],
  ["/studio/notifications", "studio_notifications", "Studio notifications page"],
  ["/studio/settings", "studio_settings", "Studio settings page"],
  ["/studio/support", "studio_support", "Studio support page"],
  ["/studio/coming-soon/*", "studio_coming_soon", "Studio coming soon page"],
  ["/studio/**", "studio_other", "Another Studio page"],

  ["/admin", "admin", "Control Center overview page"],
  ["/admin/sign-in", "admin_sign_in", "Control Center sign-in page"],
  ["/admin/no-access", "admin_no_access", "Control Center no access page"],
  ["/admin/brands/**", "admin_brands", "Control Center brands page"],
  ["/admin/users", "admin_users", "Control Center users page"],
  ["/admin/orders", "admin_orders", "Control Center orders page"],
  ["/admin/delivery", "admin_delivery", "Control Center delivery page"],
  ["/admin/support", "admin_support", "Control Center support page"],
  ["/admin/feedback", "admin_feedback", "Control Center feedback page"],
  ["/admin/newsletter/**", "admin_newsletter", "Control Center newsletter page"],
  ["/admin/campaigns/**", "admin_campaigns", "Control Center push campaigns page"],
  ["/admin/products/suggestions/**", "admin_suggestions", "Control Center suggestions page"],
  ["/admin/products", "admin_listings", "Control Center listings page"],
  ["/admin/messages", "admin_messages", "Control Center messages page"],
  ["/admin/content", "admin_content", "Control Center content page"],
  ["/admin/charts", "admin_charts", "Control Center charts page"],
  ["/admin/likes", "admin_likes", "Control Center likes page"],
  ["/admin/experience", "admin_experience", "Control Center experience page"],
  ["/admin/finance", "admin_finance", "Control Center finance page"],
  ["/admin/advertising", "admin_advertising", "Control Center advertising page"],
  ["/admin/health", "admin_health", "Control Center health page"],
  ["/admin/security", "admin_security", "Control Center security page"],
  ["/admin/connect", "admin_connect", "Control Center AI connections page"],
  ["/admin/notifications", "admin_notifications", "Control Center notifications page"],
  ["/admin/coming-soon/*", "admin_coming_soon", "Control Center coming soon page"],
  ["/admin/**", "admin_other", "Another Control Center page"],
]

const partsOf = (address: string) => address.split("/").filter(Boolean)
const PATTERNS = SCREENS.map(([address, key, name]) => ({ parts: partsOf(address), key, name }))
const NAMES = new Map(SCREENS.map(([, key, name]) => [key, name]))

/** `**` also stands for nothing: "/studio/locations/**" is the list too. */
function fits(pattern: readonly string[], parts: readonly string[]) {
  const open = pattern.at(-1) === "**"
  const fixed = open ? pattern.slice(0, -1) : pattern
  return (open ? parts.length >= fixed.length : parts.length === fixed.length) && fixed.every((p, i) => p === "*" || p === parts[i])
}

/** The screen a page's address is. Its query, its fragment and a slash at the end change nothing. */
export function screenOf(path: string): Screen {
  const parts = partsOf(path.split(/[?#]/)[0])
  const found = PATTERNS.find((p) => fits(p.parts, parts))
  return found ? { key: found.key, name: found.name } : OTHER_SCREEN
}

/** A stored key with its words, as they are now. */
export function screenNamed(key: string): Screen {
  const name = NAMES.get(key)
  return name ? { key, name } : OTHER_SCREEN
}

/** False for the screens where addresses nobody named go: which page it was, or whether there is one, isn't known. */
export const isNamed = (s: Screen) => !/^Another /.test(s.name)

/** Control Center pages: what goes wrong there is kept, but nobody's visits to them are counted. */
export const isControlCenter = (path: string) => partsOf(path.split(/[?#]/)[0])[0] === "admin"
