/**
 * "Alternative to Selar, Bumpa, Labeld" pages (/alternatives and /alternatives/<slug>): every fact
 * about another platform and every line of these pages' copy, in one place so it is easy to
 * re-check and update. The pages, their FAQPage JSON-LD, the sitemap and llms.txt all read it.
 *
 * Rules (docs/SEO-AI.md › Comparison pages):
 * - Every sentence about another platform is a SourcedClaim: the URL it comes from, what that page
 *   says, and the day it was checked. Nothing unsourced, nothing disparaging, no implied link
 *   between Yard and the platform. A low-confidence fact stays out.
 * - `readVia: "search-excerpt"` marks a fact read only through a search engine's extract of that
 *   page (the page itself could not be opened from where it was checked). Re-check those in a
 *   browser before relying on them, and whenever `checkedOn` gets old.
 * - Yard's own terms come from the site config and the commission helpers (commissionTerms,
 *   formatRate, launchOfferEnds), never typed out, so the pages stay true if the offer changes.
 *   Never "free forever": opening a store is free, and the commission applies to completed sales.
 *
 * Pure (relative imports only), so `tsx --test` checks it.
 */
import { site } from "../../config/site"
import { commissionTerms, formatRate, launchOfferEnds } from "../commission"
import type { SellFaq } from "./sell-faq"

export type Source = {
  /** A short name for the source, shown in the page's source list. */
  title: string
  /** The page the fact comes from: the platform's own page wherever one says it. */
  url: string
  /** What that page says, quoted or closely paraphrased, for whoever re-checks it. */
  evidence: string
  /** The day it was checked, YYYY-MM-DD. */
  checkedOn: string
  /** "page": opened and read directly. "search-excerpt": read only through a search engine's extract of it. */
  readVia: "page" | "search-excerpt"
}

/** A sentence about another platform and where it comes from. */
export type SourcedClaim = { text: string; sources: Source[] }

/** What a comparison row is about. Rows shared by every platform also make the hub's table. */
export type RowKey = "cost" | "fee" | "for" | "shoppers" | "delivery" | "address" | "markets" | "payments" | "start" | "extras"

export type ComparisonRow = { key: RowKey; topic: string; yard: string; them: SourcedClaim }

export type Step = { title: string; body: string }

export type CompetitorSlug = "selar" | "bumpa" | "labeld"

export type Competitor = {
  slug: CompetitorSlug
  name: string
  /** The platform's own home page. */
  homeUrl: string
  /** Where readers should check current prices before deciding. */
  pricingUrl: string
  path: `/alternatives/${CompetitorSlug}`
  /** The trail's last step and the hub card's title. */
  crumb: string
  /** <title> before the site template adds " — Yard" (the whole title at most 60 characters). */
  title: string
  /** Meta description, at most 155 characters, "free" only where it is true. */
  description: string
  h1: string
  /** The direct answer under the H1, 2–3 sentences: what search snippets and AI answers quote. */
  answer: string
  /** One line for the hub's card. */
  summary: string
  rows: ComparisonRow[]
  /** Who is better off on Yard, and who is better off staying. Both are on the page. */
  switchIf: string[]
  stayIf: string[]
  moveSteps: Step[]
  faq: SellFaq[]
}

/** When these pages' facts were last checked. A page's lastModified is its newest source's checkedOn. */
export const CHECKED_ON = "2026-12-20"

const yard = site.name
const rate = formatRate(site.commissionRate)

/** "₦15,000": whole naira, grouped. */
export const naira = (amount: number) => `₦${Math.round(amount).toLocaleString("en-US")}`

/** "20 December 2026" / "December 2026" (UTC, so server and browser agree). */
export const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
export const monthYear = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })

/**
 * The sales at which Yard's commission (after the launch offer) equals a flat fee: above it the
 * flat fee costs less. Rounded to the nearest thousand naira.
 */
export const breakEvenSales = (flatFee: number, commissionRate: number = site.commissionRate) => Math.round(flatFee / commissionRate / 1000) * 1000

/** Yard's fee on one sale, after the launch offer. */
const yardFeeAfterOffer = (price: number) => Math.round(price * site.commissionRate)

/* ---------- Yard's own facts (from the site config, the commission helpers and the live product) ---------- */

const yardCells = {
  cost: `Free, with no monthly fee and no listing fee.`,
  fee: `Commission of ${commissionTerms} on completed sales, nothing before a sale. Shoppers pay a service fee at checkout.`,
  for: `Physical products from brands and stores: fashion and streetwear, accessories, beauty, art, home goods, tech and more.`,
  shoppers: `A marketplace: shoppers browse brands, categories, Charts, Drops and Around, and follow the brands they like.`,
  delivery: `In Nigeria, checkout can offer courier delivery, priced at checkout and paid by the shopper. You book the pickup in Brand Studio, which prints the label and sends tracking. No courier account of your own needed.`,
  address: `A storefront page on ${yard}. No custom domains.`,
}

/** The three problems brands bring from selling in DMs, and what Yard does about each. Facts only (sell-faq.ts says the same). */
export const yardSolves: Step[] = [
  {
    title: "Orders out of the DMs",
    body: `Instead of confirming transfers in WhatsApp or Instagram DMs, shoppers pay at ${yard}'s checkout by card or bank transfer. ${yard} collects the payment and pays your share to your bank account, and each order, its tracking and returns are in Brand Studio.`,
  },
  {
    title: "Shoppers who are already browsing",
    body: `Shoppers browse ${yard} by brand, category and city, follow the brands they like and get notified of their drops and new products. Brands also appear on Charts and on Around, a map of brands and stores in each city.`,
  },
  {
    title: "Delivery booked from Studio",
    body: `In Nigeria, checkout can offer courier delivery: the shopper pays the delivery price shown at checkout, and you book the pickup from Brand Studio, which prints the shipping label and sends the tracking to the shopper. You don't need a courier account of your own.`,
  },
]

const isYardFree: SellFaq = {
  question: `Is ${yard} free?`,
  answer: `Opening a storefront and listing products on ${yard} is free, and there is no monthly fee. ${yard}'s commission is ${commissionTerms} on completed sales, and nothing before a sale. Shoppers pay a service fee at checkout, shown before they pay.`,
}

const yardDelivery: SellFaq = {
  question: `Does ${yard} handle delivery?`,
  answer: `In Nigeria, checkout can offer courier delivery: the shopper pays the delivery price shown at checkout, and you book the pickup from Brand Studio, which prints the shipping label and sends the tracking to the shopper. You don't need a courier account of your own. You can also offer pickup from your store.`,
}

const applyStep: Step = { title: "Apply", body: `Apply on the Sell on ${yard} page; it takes a few minutes. ${yard}'s team reviews each new brand before it appears.` }
const storefrontStep: Step = { title: "Set up your storefront", body: `Add your logo, banner and story, pick a template, and add the bank account for your payouts in Brand Studio.` }
const shareStep: Step = { title: "Tell your customers", body: `Share your ${yard} storefront link with your followers. Shoppers on ${yard} can follow you and get notified of your drops and new products.` }
const importStep = (from: string): Step => ({
  title: "Bring your products",
  body: `Ask Support to import your products from your ${from} store. With your permission, ${yard} brings over photos, names, prices, sizes and stock and sends them to you to review in Brand Studio before anything goes live.`,
})

const notAffiliated = (name: string): SellFaq => ({
  question: `Is ${yard} part of ${name}?`,
  answer: `No. ${yard} is an independent marketplace and isn't affiliated with, endorsed by or connected to ${name}. ${name} is a trademark of its owner.`,
})

/* ---------- Selar ---------- */

const src = (s: Omit<Source, "checkedOn"> & { checkedOn?: string }): Source => ({ checkedOn: CHECKED_ON, ...s })

const selarSrc = {
  home: src({ title: "Selar home page", url: "https://selar.com/", evidence: `Page title: "The best way to sell digital products online - Selar".`, readVia: "search-excerpt" }),
  pricing: src({
    title: "Selar pricing",
    url: "https://selar.com/pricing",
    evidence: `"With the Starter plan, you can get started selling any kind of product on Selar for Free"; "We only charge a small transaction fee for every sale you make on any of our plans"; "Regardless of your plan, you'll be charged a small transaction fee when you make a successful sale, and this fee varies by the currency of your sale." Pro is listed at ₦12,000 and Turbo at ₦22,500 every month.`,
    readVia: "search-excerpt",
  }),
  fee: src({
    title: "Selar help: passing transaction fees to customers",
    url: "https://help.selar.com/portal/en/kb/articles/how-to-pass-transaction-fees-to-your-customers-from-your-selar-dashboard",
    evidence: `"For NGN transactions, Selar charges a 4% + ₦50 fee for each sale." Sellers can set "Choose who pays for the Selar transaction charge" to Customer, and the fee is added at checkout.`,
    readVia: "search-excerpt",
  }),
  delivery: src({
    title: "Selar help: how to set delivery prices for physical products",
    url: "https://help.selar.com/portal/en/kb/articles/how-to-set-delivery-prices-for-physical-products-17-6-2024",
    evidence: `"Selar does not carry out delivery activities for merchants, but it can help merchants charge customers for delivery to the locations they set." Selar's "How to Purchase on Selar" article adds that merchants are responsible for delivering the products they sell.`,
    readVia: "search-excerpt",
  }),
  update2026: src({
    title: "Selar blog: new features",
    url: "https://selar.com/blog/selar-new-features-2026/",
    evidence: `"You can now add a tracking link to any physical order and update its status to In Transit or Delivered." The update also covers Bookings, Tickets by Selar and content protection.`,
    readVia: "search-excerpt",
  }),
  affiliates: src({
    title: "Selar help: the affiliate network",
    url: "https://help.selar.com/portal/en/kb/articles/how-can-i-pick-products-on-selar-s-affiliate-network",
    evidence: `Affiliates pick products from the "Selar Explore" catalogue and promote them with their own affiliate links; the seller sets the commission.`,
    readVia: "search-excerpt",
  }),
  currencies: src({
    title: "Selar help: how payouts work",
    url: "https://help.selar.com/portal/en/kb/articles/how-does-payouts-work-17-6-2024",
    evidence: `Funds from naira (NGN) sales are available 24 hours after the sale; Ghana Cedi (GHS), Kenyan Shilling (KES) and Tanzanian Shilling sales 4 days after.`,
    readVia: "search-excerpt",
  }),
  conversion: src({
    title: "Selar help: payout and conversion structure",
    url: "https://help.selar.com/portal/en/kb/articles/payout-conversion-structure",
    evidence: `"For NGN it's 4% + NGN50, for GBP and USD payments, our charge is 10% + 50 pence." Sales in other currencies are converted to the merchant's default payout currency.`,
    readVia: "search-excerpt",
  }),
  payments: src({
    title: "Selar help: how to purchase on Selar",
    url: "https://help.selar.com/portal/en/kb/articles/how-to-buy-17-6-2024",
    evidence: `Selar "currently supports" card, bank transfer, mobile money, M-Pesa, PayPal and Stripe.`,
    readVia: "search-excerpt",
  }),
  signup: src({
    title: "Selar help: how to sign up on Selar",
    url: "https://help.selar.com/portal/en/kb/articles/how-to-sign-up-on-selar-17-6-2024",
    evidence: `Click "Start Selling", enter a username, email and password, choose a default country (the payout currency), then create your first product. Selar's blog (selar.com/blog/how-to-create-an-online-store/): sign up, enter your bank information, upload products and share your store link with your customers.`,
    readVia: "search-excerpt",
  }),
}

const selarFee = { percent: 4, fixed: 50 }
const examplePrice = 20_000
const selarExampleFee = Math.round((examplePrice * selarFee.percent) / 100) + selarFee.fixed

export const selar: Competitor = {
  slug: "selar",
  name: "Selar",
  homeUrl: "https://selar.com/",
  pricingUrl: "https://selar.com/pricing",
  path: "/alternatives/selar",
  crumb: "Selar alternative",
  title: "Free Selar alternative for Nigerian brands",
  description: `Open a ${yard} store free, with no monthly fee: commission ${commissionTerms}. How ${yard} compares with Selar for physical products.`,
  h1: "A free Selar alternative for Nigerian brands selling physical products",
  answer: `${yard} is a free-to-open Selar alternative for Nigerian brands that sell physical products: no monthly fee, no listing fee, and a commission of ${commissionTerms} on completed sales. Shoppers can find you on ${yard}'s marketplace alongside other brands, and in Nigeria checkout can offer courier delivery. Selar is still the better fit for digital products like courses, ebooks and memberships, and for selling in many currencies.`,
  summary: "For brands selling physical products who want a marketplace and courier delivery at checkout.",
  rows: [
    { key: "cost", topic: "Cost to open a store", yard: yardCells.cost, them: { text: "The Starter plan is free. Paid plans, such as Pro and Turbo, add features for a monthly fee.", sources: [selarSrc.pricing] } },
    {
      key: "fee",
      topic: "Fee on each sale",
      yard: yardCells.fee,
      them: { text: `A fee on every sale, on every plan: ${selarFee.percent}% + ${naira(selarFee.fixed)} on naira sales, per Selar's help centre. You can choose to pass it to the buyer. Fees on other currencies vary.`, sources: [selarSrc.fee, selarSrc.pricing] },
    },
    { key: "for", topic: "Built for", yard: yardCells.for, them: { text: "Mainly digital products: courses, ebooks, memberships, bookings and tickets. Physical products are supported too.", sources: [selarSrc.home, selarSrc.update2026] } },
    { key: "shoppers", topic: "How shoppers find you", yard: yardCells.shoppers, them: { text: "Selar's guides centre on sharing your store and product links with your audience. Its affiliate network lets affiliates promote your products for a commission you set.", sources: [selarSrc.signup, selarSrc.affiliates] } },
    {
      key: "delivery",
      topic: "Delivery",
      yard: yardCells.delivery,
      them: { text: "Selar's help centre says it does not carry out deliveries. You set delivery prices per location, and can add a tracking link to an order.", sources: [selarSrc.delivery, selarSrc.update2026] },
    },
    { key: "markets", topic: "Where you sell", yard: "Nigeria first: checkout in naira, delivery within Nigeria.", them: { text: "Many currencies, including NGN, GHS, KES, USD and GBP. Fees and payout times vary by currency.", sources: [selarSrc.currencies, selarSrc.conversion] } },
    { key: "payments", topic: "How buyers pay", yard: "Card or bank transfer.", them: { text: "Card, bank transfer, mobile money (including M-Pesa), PayPal and Stripe.", sources: [selarSrc.payments] } },
    { key: "start", topic: "Getting started", yard: `Apply in a few minutes; ${yard} reviews each new brand before it appears.`, them: { text: "Self-serve: sign up, add your bank details and products, and share your link.", sources: [selarSrc.signup] } },
  ],
  switchIf: [
    "You sell physical products: clothes, accessories, beauty, art or home goods.",
    `You want a marketplace where shoppers browse many brands and can find yours, as well as the customers you bring with your own link.`,
    "You want courier prices at checkout and pickups booked from Brand Studio, instead of setting delivery prices per location yourself.",
    `You want no fee on your sales while the launch offer runs: on a ${naira(examplePrice)} sale, Selar's naira fee is ${naira(selarExampleFee)} (paid by you, or by the buyer if you pass it on); ${yard}'s commission is ${naira(0)} on sales before ${launchOfferEnds} and ${naira(yardFeeAfterOffer(examplePrice))} after. On ${yard} the shopper also pays a service fee at checkout.`,
  ],
  stayIf: [
    `You sell courses, ebooks, memberships, coaching, bookings or event tickets: Selar is built for digital products, and ${yard} isn't.`,
    "You sell to buyers in many countries and currencies, or need mobile money, PayPal or Stripe.",
    "You rely on Selar's affiliate network to promote your products.",
    `You want to start selling straight away: Selar's sign-up is self-serve, while ${yard} reviews each new brand before it appears.`,
  ],
  moveSteps: [
    applyStep,
    { title: "Add your products", body: `Add your physical products in Brand Studio with photos, sizes and stock, or plan your first drop. One product is enough to open. ${yard} has no dedicated Selar import.` },
    storefrontStep,
    shareStep,
  ],
  faq: [
    {
      question: "Is there a free alternative to Selar?",
      answer: `Yes. Opening a store on ${yard} is free, with no monthly fee and no listing fee, and ${yard}'s commission is ${commissionTerms} on completed sales. Selar's Starter plan is free to start too, with a fee on every sale. ${yard} suits brands selling physical products who want shoppers to find them on a marketplace.`,
    },
    isYardFree,
    {
      question: `Can I sell ebooks, courses or other digital products on ${yard}?`,
      answer: `Not today. ${yard} is built for physical products that are delivered or picked up: fashion, streetwear, accessories, jewelry, beauty, art, home goods, tech and more. If you sell digital products, Selar is built for them; you can keep selling them there and list your physical products on ${yard}.`,
    },
    {
      question: `Can I move my products from Selar to ${yard}?`,
      answer: `${yard} has no dedicated Selar import. Add your products in Brand Studio with photos, sizes and stock; one product is enough to open. With your permission, ${yard} can import products from Shopify, WooCommerce, Bumpa or Labeld stores.`,
    },
    yardDelivery,
    notAffiliated("Selar"),
  ],
}

/* ---------- Bumpa ---------- */

const bumpaSrc = {
  freeEnded: src({
    title: "Bumpa help: Free plan phase-out",
    url: "https://support.getbumpa.com/support/solutions/articles/150000216385-bumpa-free-plan-phase-out-effective-19th-november-2025-",
    evidence: `"Bumpa Free Plan Phase-Out (Effective 19th November 2025)": Bumpa "officially discontinued the Free Plan effective 19 November 2025".`,
    readVia: "search-excerpt",
  }),
  trial: src({
    title: "Bumpa blog: is the Bumpa app free?",
    url: "https://www.getbumpa.com/blog/is-bumpa-app-free",
    evidence: `New users get a 2-week free trial; "When your 2-week trial ends, your store will simply be deactivated until you choose a subscription."`,
    readVia: "search-excerpt",
  }),
  pricing: src({
    title: "Bumpa pricing",
    url: "https://www.getbumpa.com/pricing",
    evidence: `"Bumpa Starter ... N15,000 Billed quarterly"; Pro ₦30,000 billed quarterly; no monthly billing. Bumpa's subscription-plans help article lists Starter at ₦15,000 a quarter, ₦28,000 for six months and ₦55,000 a year (a third-party page gives different yearly prices). Starter buys a custom domain separately; Pro includes a free .com.ng domain (on the yearly plan, per one summary).`,
    readVia: "search-excerpt",
  }),
  vat: src({
    title: "Bumpa help: VAT on Bumpa services",
    url: "https://support.getbumpa.com/support/solutions/articles/150000221608-vat-7-5-on-bumpa-services-nigerian-merchants",
    evidence: `"Bumpa will apply a 7.5% Value-Added Tax (VAT) to applicable services used by Nigerian merchants starting 1st March 2026".`,
    readVia: "search-excerpt",
  }),
  charges: src({
    title: "Bumpa help: transaction charges",
    url: "https://support.getbumpa.com/support/solutions/articles/150000195939-setting-transaction-charge-options",
    evidence: `"The transaction charge is capped at ₦3,000 across all payment providers"; charges can be placed on customers at checkout or deducted before remittance. Bumpa's FAQ: "Bumpa charges the merchant 1.5% of the online transactions". Bumpa's VAT article: "transaction charges are capped at ₦3,000".`,
    readVia: "search-excerpt",
  }),
  faq: src({
    title: "Bumpa sales page: FAQ",
    url: "https://getbumpa.com/sales",
    evidence: `"Will Bumpa bring me customers? Bumpa is not a marketplace, however, using Bumpa features will guarantee increased sales efficiency & order management."`,
    readVia: "search-excerpt",
  }),
  shipping: src({
    title: "Bumpa help: automated shipping",
    url: "https://support.getbumpa.com/support/solutions/articles/150000210684-setting-automated-shipping",
    evidence: `"How to Set Up Automated Shipping on Bumpa (Pro & Growth Plans)": turn on Shipbubble to link your existing Shipbubble account; once payment is confirmed, shipping fees go to Shipbubble.`,
    readVia: "search-excerpt",
  }),
  storefront: src({
    title: "A Bumpa storefront",
    url: "https://themangabookshop981.bumpa.shop/",
    evidence: `A live Bumpa store served at <shop>.bumpa.shop, with its own canonical address and a "Powered by Bumpa" badge.`,
    readVia: "page",
  }),
  suite: src({
    title: "Bumpa blog: Bumpa POS",
    url: "https://www.getbumpa.com/blog/bumpa-pos-for-businesses-in-nigeria",
    evidence: `"Bumpa lets you record every sale you make through each channel, and the software automatically deducts from your inventory"; the POS "works on both your phone and your laptop, online or offline". The pricing table lists staff accounts on Pro and above.`,
    readVia: "search-excerpt",
  }),
}

const bumpaStarterQuarter = 15_000
const bumpaPaystackPercent = 1.5
const bumpaChargeCap = 3_000

export const bumpa: Competitor = {
  slug: "bumpa",
  name: "Bumpa",
  homeUrl: "https://www.getbumpa.com/",
  pricingUrl: "https://www.getbumpa.com/pricing",
  path: "/alternatives/bumpa",
  crumb: "Bumpa alternative",
  title: "Free Bumpa alternative for Nigerian brands",
  description: `Bumpa ended its free plan in November 2025. ${yard} is free to open, no monthly fee: commission ${commissionTerms}. See how they compare.`,
  h1: "A free Bumpa alternative for Nigerian brands",
  answer: `${yard} is a free-to-open Bumpa alternative for Nigerian brands: opening a store has no monthly fee, and you pay a commission only on completed sales (${commissionTerms}). Bumpa ended its free plan on 19 November 2025 and now has a 14-day trial, then plans from ${naira(bumpaStarterQuarter)} a quarter. Bumpa is still the better fit if you want a full business suite: your own website and domain, inventory across offline sales, invoices and a POS app.`,
  summary: "For brands that want to open a store free and be found on a marketplace, without a subscription.",
  rows: [
    {
      key: "cost",
      topic: "Cost to open a store",
      yard: yardCells.cost,
      them: { text: `No free plan since 19 November 2025. After a 14-day trial, plans start from ${naira(bumpaStarterQuarter)} a quarter (Starter), plus 7.5% VAT since 1 March 2026.`, sources: [bumpaSrc.freeEnded, bumpaSrc.trial, bumpaSrc.pricing, bumpaSrc.vat] },
    },
    {
      key: "fee",
      topic: "Fee on each sale",
      yard: yardCells.fee,
      them: { text: `Online payments carry a transaction charge (${bumpaPaystackPercent}% through Paystack, capped at ${naira(bumpaChargeCap)} per transaction), which you can pass to the customer.`, sources: [bumpaSrc.charges] },
    },
    {
      key: "for",
      topic: "Built for",
      yard: yardCells.for,
      them: { text: "Running your business: inventory across online and offline sales, invoices, a POS app and staff accounts, plus your own website.", sources: [bumpaSrc.suite, bumpaSrc.pricing] },
    },
    { key: "shoppers", topic: "How shoppers find you", yard: yardCells.shoppers, them: { text: "Your own website. Bumpa's FAQ says it is not a marketplace, so you bring your own shoppers.", sources: [bumpaSrc.faq] } },
    { key: "delivery", topic: "Delivery", yard: yardCells.delivery, them: { text: "Automated courier delivery through Shipbubble on the Pro and Growth plans, using your own Shipbubble account.", sources: [bumpaSrc.shipping] } },
    { key: "address", topic: "Your web address", yard: yardCells.address, them: { text: "Your own site at yourshop.bumpa.shop, or a custom domain; some paid plans include a free .com.ng domain.", sources: [bumpaSrc.storefront, bumpaSrc.pricing] } },
  ],
  switchIf: [
    "You want a free way to start selling online: Bumpa has had no free plan since 19 November 2025.",
    `Your sales are still growing: on ${yard} a month with no sales costs nothing, while a subscription costs the same either way.`,
    "You want shoppers to find you: Bumpa's FAQ says it is not a marketplace, so you bring every shopper yourself.",
    "You want courier delivery at checkout without a paid plan or a courier account of your own.",
  ],
  stayIf: [
    "You need a full business suite: inventory across offline and social sales, invoices, a POS app and staff accounts.",
    "You want your own website and domain, with no other brands around your products.",
    `You sell a lot: after ${launchOfferEnds}, ${yard}'s ${rate} commission costs more than Bumpa Starter's subscription (${naira(bumpaStarterQuarter)} a quarter, before VAT) once you sell more than about ${naira(breakEvenSales(bumpaStarterQuarter))} a quarter.`,
    `You want to start today: Bumpa's sign-up is self-serve with a 14-day trial, while ${yard} reviews each new brand first.`,
  ],
  moveSteps: [applyStep, importStep("Bumpa"), storefrontStep, shareStep],
  faq: [
    {
      question: "Is there a free alternative to Bumpa?",
      answer: `Yes. Opening a store on ${yard} is free, with no monthly fee: you pay a commission only on completed sales (${commissionTerms}). Bumpa ended its free plan on 19 November 2025 and now offers a 14-day trial before a paid plan.`,
    },
    {
      question: "Does Bumpa still have a free plan?",
      answer: `No. Bumpa's help centre says its Free plan was discontinued on 19 November 2025. New users get a 14-day free trial, then choose a paid plan; Bumpa's pricing page lists plans from ${naira(bumpaStarterQuarter)} a quarter (checked ${monthYear(CHECKED_ON)}).`,
    },
    isYardFree,
    {
      question: `Can I move my products from Bumpa to ${yard}?`,
      answer: `Yes. With your permission, ${yard} can import your products (photos, names, prices, sizes and stock) from your Bumpa store and send them to you to review in Brand Studio before anything goes live. The import reads your public Bumpa store and changes nothing there. Ask through Support.`,
    },
    yardDelivery,
    notAffiliated("Bumpa"),
  ],
}

/* ---------- Labeld ---------- */

const labeldSrc = {
  shop: src({
    title: "Labeld Shop",
    url: "https://shop.labeld.app/radar",
    evidence: `Footer: "the official marketplace by Labeld for independent fashion brands, connecting culture-led creators with real fans." Navigation: Radar, Brands, Drops, Collections. Footer links: Labeld Studio, Labeld Events, "Download iOS App", "Join Android Waitlist".`,
    readVia: "page",
  }),
  pricing: src({
    title: "Labeld Studio pricing",
    url: "https://studio.labeld.app/",
    evidence: `Free: ₦0/month, storefront at yourbrand.labeld.app, up to 12 storefront products, "Standard 5% Labeld fee on storefront sales". Pro: ₦5,000/month, unlimited products, "0% Labeld fees on your personal storefront sales", connect your own domain. Labeld Shop's checkout code (read 2026-12-20) also limits a non-Pro brand's storefront to 12 products.`,
    readVia: "search-excerpt",
  }),
  studioAppNg: src({
    title: "Labeld Studio on the App Store (Nigeria)",
    url: "https://apps.apple.com/ng/app/labeld-studio/id6760316742",
    evidence: `In-app purchases: "Labeld Studio Pro - Monthly ₦ 6,900.00", quarterly ₦17,900, bi-annual ₦34,900, annual ₦64,900: the iOS price differs from the ₦5,000 a month on Labeld Studio's website.`,
    readVia: "search-excerpt",
  }),
  terms: src({
    title: "Labeld Shop terms",
    url: "https://shop.labeld.app/terms",
    evidence: `"Last updated: January 2025". Purchases & Payments: "Service fees may apply to transactions"; "Shipping costs are calculated at checkout".`,
    readVia: "page",
  }),
  studioApp: src({
    title: "Labeld Studio on the App Store",
    url: "https://apps.apple.com/us/app/labeld-studio/id6760316742",
    evidence: `Release notes: shoppers pick a courier at checkout with live rates from Terminal Africa (v1.26.0), Shipbubble added as a courier partner (v1.36.0); drops with countdowns and waitlists. Labeld Shop's checkout code (read 2026-12-20) has the matching delivery modes (terminal_live, getShipbubbleRates).`,
    readVia: "search-excerpt",
  }),
}

const labeldFreeProducts = 12
const labeldFreeFeePercent = 5
const labeldProMonthly = 5_000

export const labeld: Competitor = {
  slug: "labeld",
  name: "Labeld",
  homeUrl: "https://labeld.app/",
  pricingUrl: "https://studio.labeld.app/",
  path: "/alternatives/labeld",
  crumb: "Labeld alternative",
  title: "Free Labeld alternative for Nigerian fashion brands",
  description: `Open a ${yard} store free, with no monthly fee: commission ${commissionTerms}. How ${yard} compares with Labeld for Nigerian fashion brands.`,
  h1: "A free Labeld alternative for Nigerian fashion brands",
  answer: `${yard} is a free-to-open Labeld alternative for Nigerian fashion and streetwear brands: no monthly fee, no listing fee, and a commission of ${commissionTerms} on completed sales. Labeld's free plan shows up to ${labeldFreeProducts} storefront products with a ${labeldFreeFeePercent}% Labeld fee on storefront sales; ${yard} has no paid plans. Labeld Pro (from ${naira(labeldProMonthly)} a month) is still the better fit if you want your own domain and 0% Labeld fees on high storefront sales.`,
  summary: "For fashion brands that want a free store with no paid plan to unlock, on a marketplace beyond fashion.",
  rows: [
    {
      key: "cost",
      topic: "Cost to open a store",
      yard: yardCells.cost,
      them: { text: `Free plan at ${naira(0)} a month, showing up to ${labeldFreeProducts} storefront products. Pro is ${naira(labeldProMonthly)} a month on Labeld Studio's website, for unlimited products; the iOS in-app price is higher.`, sources: [labeldSrc.pricing, labeldSrc.studioAppNg] },
    },
    {
      key: "fee",
      topic: "Fee on each sale",
      yard: yardCells.fee,
      them: { text: `${labeldFreeFeePercent}% Labeld fee on storefront sales on the Free plan; 0% on your own storefront's sales with Pro. Labeld's terms say service fees may apply to transactions.`, sources: [labeldSrc.pricing, labeldSrc.terms] },
    },
    { key: "for", topic: "Built for", yard: yardCells.for, them: { text: "Independent fashion and streetwear brands.", sources: [labeldSrc.shop] } },
    {
      key: "shoppers",
      topic: "How shoppers find you",
      yard: yardCells.shoppers,
      them: { text: "Labeld Shop, a web marketplace for independent fashion brands (Radar, Brands, Drops, Collections), and the LABELD iOS app; Android has a waitlist.", sources: [labeldSrc.shop] },
    },
    { key: "delivery", topic: "Delivery", yard: yardCells.delivery, them: { text: "Courier delivery at checkout with live rates from Terminal Africa and Shipbubble, per Labeld Studio's release notes.", sources: [labeldSrc.studioApp] } },
    { key: "address", topic: "Your web address", yard: yardCells.address, them: { text: "yourbrand.labeld.app on the Free plan; a custom domain on Pro.", sources: [labeldSrc.pricing] } },
    { key: "extras", topic: "Also offers", yard: "Drops with reminders and draws, Charts, and Around, a map of brands and stores.", them: { text: "Drops with countdowns and waitlists, and Labeld Events.", sources: [labeldSrc.studioApp, labeldSrc.shop] } },
  ],
  switchIf: [
    `You sell more than ${labeldFreeProducts} products and don't want a monthly plan: Labeld's free plan shows up to ${labeldFreeProducts} storefront products.`,
    `You want a lower fee on your sales than Labeld's free plan: ${yard}'s commission is ${commissionTerms}, against a ${labeldFreeFeePercent}% Labeld fee on storefront sales.`,
    `You sell beyond fashion too: ${yard} is open to accessories, beauty, art, home goods, tech and more.`,
    `You want to try another marketplace without rebuilding your catalogue: ${yard} can import your Labeld products.`,
  ],
  stayIf: [
    `You sell more than about ${naira(breakEvenSales(labeldProMonthly))} a month through your own storefront: after ${launchOfferEnds}, Labeld Pro (${naira(labeldProMonthly)} a month on its website, 0% Labeld fee on your own storefront's sales) costs less than ${yard}'s ${rate}.`,
    `You want your own domain: Labeld Pro offers one; ${yard} doesn't.`,
    "You want an iOS shopping app for your customers: Labeld has one.",
    "You run events: Labeld has Labeld Events.",
  ],
  moveSteps: [applyStep, importStep("Labeld"), storefrontStep, shareStep],
  faq: [
    {
      question: "Is there a free alternative to Labeld?",
      answer: `Yes. Opening a store on ${yard} is free, with no monthly fee and no listing fee, and ${yard}'s commission is ${commissionTerms} on completed sales. Labeld also has a free plan: it shows up to ${labeldFreeProducts} storefront products and takes a ${labeldFreeFeePercent}% Labeld fee on storefront sales, per its pricing as checked in ${monthYear(CHECKED_ON)}.`,
    },
    isYardFree,
    {
      question: `Can I move my products from Labeld to ${yard}?`,
      answer: `Yes. With your permission, ${yard} can import your products (photos, names, prices, sizes and stock) from your Labeld store and send them to you to review in Brand Studio before anything goes live. The import reads your public Labeld store and changes nothing there. Ask through Support.`,
    },
    yardDelivery,
    {
      question: `Is ${yard} only for fashion?`,
      answer: `No. Fashion and streetwear lead today, but brands and stores can sell anything genuine on ${yard}: accessories, jewelry, beauty, art, home goods, tech and more.`,
    },
    notAffiliated("Labeld"),
  ],
}

/* ---------- The hub ---------- */

export const competitors: readonly Competitor[] = [selar, bumpa, labeld]

export const competitorBySlug = (slug: string) => competitors.find((c) => c.slug === slug)

/** The rows every platform has, in this order: the hub's table. */
export const HUB_ROWS: readonly RowKey[] = ["cost", "fee", "for", "shoppers", "delivery"]

export const hubTable = HUB_ROWS.map((key) => {
  const first = competitors[0].rows.find((r) => r.key === key)!
  return { key, topic: first.topic, yard: first.yard, them: competitors.map((c) => ({ name: c.name, claim: c.rows.find((r) => r.key === key)!.them })) }
})

export const hub = {
  path: "/alternatives" as const,
  crumb: "Free alternatives",
  title: "Free alternatives to Selar, Bumpa and Labeld",
  description: `Open a store on ${yard} free, with no monthly fee: commission ${commissionTerms}. How ${yard} compares with Selar, Bumpa and Labeld.`,
  h1: "A free alternative to Selar, Bumpa and Labeld for Nigerian brands",
  answer: `${yard} is a free-to-open marketplace for Nigerian brands and stores, and an alternative to Selar, Bumpa and Labeld: no monthly fee, no listing fee, and a commission of ${commissionTerms} on completed sales. Shoppers browse ${yard} across brands and check out once, and in Nigeria checkout can offer courier delivery. Each of the others is the better fit for some brands, and the comparisons below say which.`,
  faq: [
    {
      question: "Is there a free alternative to Selar, Bumpa or Labeld?",
      answer: `Yes. Opening a store on ${yard} is free, with no monthly fee and no listing fee, and ${yard}'s commission is ${commissionTerms} on completed sales. Selar and Labeld also have free plans with a fee on each sale; Bumpa has had no free plan since 19 November 2025.`,
    },
    isYardFree,
    {
      question: "Which platform is right for my brand?",
      answer: `It depends on what you sell. Selar is built for courses, ebooks and memberships. Bumpa suits brands that want a full business suite with their own website, inventory and a POS app. Labeld Pro suits fashion brands that want their own domain and 0% Labeld fees on their own storefront's sales. If you sell physical products and want shoppers to find you on a marketplace, with courier delivery at checkout in Nigeria and nothing to pay before a sale, ${yard} is built for that.`,
    },
    {
      question: `Can I move my products to ${yard}?`,
      answer: `Yes, from Bumpa or Labeld, and from Shopify, WooCommerce or another shop website: with your permission, ${yard} imports your products and sends them to you to review in Brand Studio before anything goes live. Ask through Support. From Selar, add your products in Brand Studio; one product is enough to open.`,
    },
    yardDelivery,
    {
      question: `Is ${yard} affiliated with Selar, Bumpa or Labeld?`,
      answer: `No. ${yard} is an independent marketplace and isn't affiliated with, endorsed by or connected to Selar, Bumpa or Labeld. Their names are trademarks of their owners.`,
    },
  ] satisfies SellFaq[],
}

/**
 * Questions shown on more than one comparison page, word for word. Google's FAQPage guidelines ask
 * for a question repeated across a site to be marked up once, so the hub's FAQPage carries them and
 * the other pages show them without markup (faqMarkup).
 */
export const sharedFaq: readonly SellFaq[] = [isYardFree, yardDelivery]

/** The questions a page's FAQPage JSON-LD carries: all of its visible FAQ, less the shared ones except on the hub. */
export function faqMarkup(page: { path: string; faq: readonly SellFaq[] }): SellFaq[] {
  return page.path === hub.path ? [...page.faq] : page.faq.filter((f) => !sharedFaq.includes(f))
}

/** The note under every comparison: names belong to their owners, facts are dated and linked. */
export function trademarkNote(names: readonly string[]) {
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
  const are = names.length === 1 ? "is a trademark of its owner" : "are trademarks of their owners"
  return `${list} ${are}. ${yard} isn't affiliated with, endorsed by or sponsored by ${names.length === 1 ? "it" : "any of them"}. Facts about ${names.length === 1 ? "it" : "them"} come from the public pages linked on this page, as checked on ${longDate(CHECKED_ON)}; prices and features change, so check their own pages before you decide.`
}

/** Every distinct source a set of rows cites, in the order they first appear. */
export function sourcesOf(claims: readonly SourcedClaim[]): Source[] {
  const seen = new Map<string, Source>()
  for (const c of claims) for (const s of c.sources) if (!seen.has(s.url)) seen.set(s.url, s)
  return [...seen.values()]
}

/** A page's lastModified: the newest checkedOn among its sources. */
export function lastChecked(claims: readonly SourcedClaim[]): string {
  return sourcesOf(claims).reduce((best, s) => (s.checkedOn > best ? s.checkedOn : best), "") || CHECKED_ON
}

/** The comparison pages for the sitemap and IndexNow (static-pages.ts), the hub first, each dated by its newest source. */
export const alternativesPages: readonly { path: string; lastModified: string }[] = [
  { path: hub.path, lastModified: lastChecked(hubTable.flatMap((r) => r.them.map((t) => t.claim))) },
  ...competitors.map((c) => ({ path: c.path, lastModified: lastChecked(c.rows.map((r) => r.them)) })),
]
