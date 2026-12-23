import { z } from "zod"
import { FUNNEL_DETAIL, FUNNEL_DEVICES, FUNNEL_FLOW_IDS, isFunnelName, type FunnelFlow } from "@/lib/funnel"

/**
 * POST /api/funnel: one checkout or seller-setup step reached, or one error there. Sent with
 * navigator.sendBeacon (text/plain JSON) like /api/signals; the apps send the same body as
 * application/json. The name must belong to the flow and kind (src/lib/funnel.ts); `detail` is a
 * short code, never free text; `path` is the page's path, or an app screen written like one.
 * Answers 204 whether it was stored or not (over a rate limit, nothing is stored).
 */
export const funnelBody = z
  .object({
    flow: z.enum(FUNNEL_FLOW_IDS as [FunnelFlow, ...FunnelFlow[]]),
    kind: z.enum(["step", "error"]),
    name: z.string().max(40),
    detail: z.string().regex(FUNNEL_DETAIL).optional(),
    path: z.string().max(300).optional(),
  })
  .strict()
  .refine((b) => isFunnelName(b.flow, b.kind, b.name), { message: "This step isn't counted.", path: ["name"] })
export type FunnelBody = z.infer<typeof funnelBody>

const funnelRow = z.object({
  section: z.enum(["steps", "errors", "payments"]),
  flow: z.string(),
  name: z.string(),
  detail: z.string(),
  device: z.enum(["all", ...FUNNEL_DEVICES]),
  visitors: z.number(),
  events: z.number(),
  ofStart: z.number().nullable(),
  stoppedHere: z.number().nullable(),
})

/** GET /api/admin/funnel?month=YYYY-MM (JSON; &format=csv downloads the same rows as a CSV). */
export const funnelQuery = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-11.").optional(),
  format: z.enum(["json", "csv"]).optional(),
})
export const funnelReportResult = z.object({ month: z.string(), from: z.string(), to: z.string(), rows: z.array(funnelRow) })
export type FunnelReportResult = z.infer<typeof funnelReportResult>
