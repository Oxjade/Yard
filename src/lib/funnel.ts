/**
 * The steps Yard counts in its own funnel events (POST /api/funnel, src/server/funnel): where
 * shoppers and sellers reach, stop and hit errors. Plain module (no server-only): the pages send
 * these names and the server refuses any other, so the monthly CSV only ever holds known rows.
 *
 * Steps are in order: a visitor's furthest step in a flow is where they stopped. Nothing here
 * names a person: events carry an anonymous visitor id, the page path and the device type only.
 */
export const FUNNEL_FLOWS = {
  /** Bag, then the sign-in wall for guests, then the five checkout steps (step-indicator.tsx). */
  checkout: {
    label: "Checkout",
    steps: ["bag", "sign_in", "contact", "address", "shipping", "payment", "review"],
    errors: ["place_order_failed", "shipping_quote_failed", "shipping_quote_slow"],
  },
  /** The seven onboarding steps (studio/onboarding/store.ts STEPS), then a successful Submit. */
  seller_setup: {
    label: "Seller setup",
    steps: ["account", "brand", "storefront", "business", "product", "payments", "publish", "submitted"],
    errors: ["save_failed", "submit_failed", "upload_failed"],
  },
} as const

export type FunnelFlow = keyof typeof FUNNEL_FLOWS
export type FunnelKind = "step" | "error"
export type FunnelStep<F extends FunnelFlow = FunnelFlow> = (typeof FUNNEL_FLOWS)[F]["steps"][number]
export type FunnelError<F extends FunnelFlow = FunnelFlow> = (typeof FUNNEL_FLOWS)[F]["errors"][number]

export const FUNNEL_FLOW_IDS = Object.keys(FUNNEL_FLOWS) as FunnelFlow[]
/** What an event came from: the website by the size of the device, or one of the apps. */
export const FUNNEL_DEVICES = ["phone", "tablet", "desktop", "iphone_app", "android_app"] as const
export type FunnelDevice = (typeof FUNNEL_DEVICES)[number]
export const FUNNEL_DEVICE_LABELS: Record<FunnelDevice, string> = { phone: "Phone", tablet: "Tablet", desktop: "Desktop", iphone_app: "iPhone app", android_app: "Android app" }

/** A short machine code that adds to an error (an HTTP status, which upload, how slow): never free text. */
export const FUNNEL_DETAIL = /^[a-z0-9_]{1,40}$/

/** Whether `name` is a step (or error, by kind) of `flow`. */
export function isFunnelName(flow: string, kind: string, name: string): boolean {
  const f = (FUNNEL_FLOWS as Record<string, { steps: readonly string[]; errors: readonly string[] }>)[flow]
  if (!f) return false
  return (kind === "step" ? f.steps : kind === "error" ? f.errors : []).includes(name)
}
