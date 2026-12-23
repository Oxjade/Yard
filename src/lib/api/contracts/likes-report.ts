import { z } from "zod"

/** GET /api/admin/likes?days=7|30|90&from=all|web|apps (Control Center › What shoppers like; &format=csv downloads the same lists, longer). */
export const LIKES_FROM = ["all", "web", "apps"] as const
export type LikesFrom = (typeof LIKES_FROM)[number]
export const likesReportQuery = z.object({
  days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).default(30),
  from: z.enum(LIKES_FROM).default("all"),
  format: z.enum(["json", "csv"]).optional(),
})

/** How many different people did each thing in the period. */
const likedRow = z.object({
  id: z.string(),
  name: z.string(),
  /** Pieces: the brand's name. */
  brand: z.string().nullable(),
  /** The piece's, brand's or category's page. */
  href: z.string().nullable(),
  image: z.string().nullable(),
  looked: z.number(),
  saved: z.number(),
  bag: z.number(),
  bought: z.number(),
  notForMe: z.number(),
})
export type LikedRow = z.infer<typeof likedRow>
/** Search words are listed only when this many different people used the same ones; the rest are counted together. */
export const SEARCH_MIN_PEOPLE = 3
const searchRow = z.object({
  query: z.string(),
  people: z.number(),
  /** Pieces the newest search for these words found; null when it wasn't reported. */
  results: z.number().nullable(),
})
export type SearchRow = z.infer<typeof searchRow>

export const likesReportResult = z.object({
  days: z.number(),
  from: z.enum(LIKES_FROM),
  since: z.string(),
  until: z.string(),
  /** Everyone who looked at, saved, bagged, bought or searched for something. */
  people: z.number(),
  /** The most looked at, saved, bagged and bought together: enough rows to sort by any of the four. */
  pieces: z.array(likedRow),
  brands: z.array(likedRow),
  categories: z.array(likedRow),
  rarelyBought: z.array(likedRow),
  notForMe: z.array(likedRow),
  searches: z.array(searchRow),
  searchesEmpty: z.array(searchRow),
  /** How many other searches there were, each made by fewer than SEARCH_MIN_PEOPLE people: never what they said. */
  fewSearches: z.number(),
  fewSearchesEmpty: z.number(),
})
export type LikesReport = z.infer<typeof likesReportResult>
