/**
 * The questions a brand or store asks before selling on Yard, with Yard's answers. One source for
 * three readers: the /sell page (visible), its FAQPage JSON-LD, and the "Selling on Yard" section
 * of /llms.txt, so AI assistants and search engines quote what the page says. Plain text only
 * (no markup), and only facts the product does today: no payout timings, no approval times, no
 * fees beyond the commission (docs/SEO-AI.md › Selling on Yard).
 */
import { commissionTerms } from "../commission"

export type SellFaq = { question: string; answer: string }

export function sellFaq(name: string): SellFaq[] {
  return [
    {
      question: `Why sell on ${name} instead of only on WhatsApp, Instagram or a paid store builder?`,
      answer: `${name} is free to open, with no monthly fee and no listing fee: commission is ${commissionTerms} on completed sales, and nothing before a sale. You get a storefront, card and bank-transfer checkout, and payouts to your bank, so you stop chasing payments in DMs. Shoppers already browsing ${name} can find you through brands, categories, Charts, Drops and the Around map, instead of only people who already follow you. In Nigeria, checkout can offer courier delivery, and you book the pickup, print the label and send tracking from Brand Studio, with no courier account of your own.`,
    },
    {
      question: `How much does it cost to sell on ${name}?`,
      answer: `Opening a storefront and listing products on ${name} is free. ${name}'s commission is ${commissionTerms} on completed sales, and nothing before a sale.`,
    },
    {
      question: `What can I sell on ${name}?`,
      answer: `Anything genuine: fashion, streetwear, accessories, jewelry, beauty, art, home goods, tech and more. Independent brands sell their own products, and stores, including retailers and resellers, can sell genuine products from other brands. Each seller is responsible for selling only genuine products.`,
    },
    {
      question: `How do I start selling on ${name}?`,
      answer: `Apply on the Sell on ${name} page; it takes a few minutes. Then set up your storefront in Brand Studio with your logo, banner, story, shipping and the bank account for your payouts, and add products with photos, sizes and stock, or plan your first drop.`,
    },
    {
      question: `How do I get paid?`,
      answer: `Shoppers pay by card or bank transfer at checkout. ${name} collects the payment on your behalf and pays your share of each sale to your bank account. When you add your account, your bank confirms the account name, so payouts go to the right place.`,
    },
    {
      question: `How does delivery work?`,
      answer: `You ship your own orders. In Nigeria, checkout can offer courier delivery, priced at checkout and paid by the shopper, and you book the pickup from Brand Studio, which prints the shipping label and sends the tracking to the shopper. You can also offer pickup from your store.`,
    },
    {
      question: `I already sell on my own website. Can I bring my products?`,
      answer: `Yes. With your permission, ${name} can import your products (photos, names, prices, sizes and stock) from your Shopify, WooCommerce, Bumpa or Labeld store or another shop website, and send them to you to review in Brand Studio before anything goes live. Ask through Support.`,
    },
    {
      question: `How will shoppers find my brand?`,
      answer: `Shoppers browse ${name} by brand, category and city, follow the brands they like and get notified of their drops and new products. Brands also appear on Charts (top, trending and emerging brands) and on Around, a map of brands and stores in each city.`,
    },
  ]
}
