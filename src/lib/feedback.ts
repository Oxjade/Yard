/**
 * What people tell Yard: how a delivered piece is ("How is it?" on the order page) and the ideas,
 * problems and praise they send. Plain module (no server-only): the website, the contracts, the
 * schema's checks and the tests read these names.
 */
export const FEEDBACK_KINDS = ["idea", "problem", "praise"] as const
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]
export const feedbackKindLabels: Record<FeedbackKind, string> = { idea: "Idea", problem: "Problem", praise: "Praise" }
export const FEEDBACK_MAX = 1000

export const ORDER_ANSWERS = ["love", "okay", "not_for_me"] as const
export type OrderAnswer = (typeof ORDER_ANSWERS)[number]
export const orderAnswerLabels: Record<OrderAnswer, string> = { love: "Love it", okay: "It's okay", not_for_me: "Not for me" }

export const ANSWER_ABOUT = ["quality", "fit", "photos", "delivery", "packaging"] as const
export type AnswerAbout = (typeof ANSWER_ABOUT)[number]
export const answerAboutLabels: Record<AnswerAbout, string> = { quality: "Quality", fit: "Fit", photos: "Looks like the photos", delivery: "Delivery", packaging: "Packaging" }
export const ANSWER_NOTE_MAX = 300

/** The question stays open this long after delivery, and an answer can be changed this long after it was first given. */
export const ANSWER_DAYS = 90
export const CHANGE_DAYS = 30

/** Who sent it. */
export const FEEDBACK_FROM = ["shopper", "brand", "anon"] as const
export type FeedbackFrom = (typeof FEEDBACK_FROM)[number]
/** Every kind of row in the Control Center's list: an order answer, or one of the three kinds sent. */
export const FEEDBACK_ROW_KINDS = ["order", ...FEEDBACK_KINDS] as const
export type FeedbackRowKind = (typeof FEEDBACK_ROW_KINDS)[number]
