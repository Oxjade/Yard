/** Crawlers, link previews, monitors and scripts that name themselves: never counted as a visit or as something a person did. */
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|monitor|curl|wget|python|go-http|java\//i

/** A user agent that is missing or names a bot. */
export const isBot = (userAgent: string | null) => !userAgent || BOT.test(userAgent)
