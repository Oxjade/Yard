import { z } from "zod"

/**
 * POST /api/activity: up to 50 things a person did (src/lib/activity.ts), sent with
 * navigator.sendBeacon (text/plain JSON) by the website and as application/json by the apps. Each
 * event is read on its own by the server (src/server/activity/core.ts readBatch): one it doesn't
 * know, or can't use, is skipped and the rest still count, so this never refuses a batch from an
 * older or newer app. Answers 204 whatever was kept.
 */
export const activityBody = z.object({ events: z.array(z.unknown()).catch([]) })

/** GET and PATCH /api/activity/settings: "Personal picks" in the shopper's account settings. */
export const activitySettings = z.object({ personalPicks: z.boolean() })
export const activitySettingsBody = z.object({ personalPicks: z.boolean() }).strict()
export type ActivitySettings = z.infer<typeof activitySettings>
