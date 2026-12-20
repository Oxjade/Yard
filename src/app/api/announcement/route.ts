import { publicAnnouncement } from "@/server/announcement"
import { route } from "@/server/http/route"

/**
 * GET /api/announcement (public) → { announcement: { id, message, linkLabel, linkPath, audience, endsAt } | null }:
 * the offer strip the marketplace and the apps show at the top (contracts/announcement.ts). Never an
 * ended or switched-off one. Cached 60 s (stale for 5 min while it refreshes): a save reaches
 * everyone within about a minute.
 */
export const GET = route({ auth: "public", rate: { key: "announcement.read", limit: 120, windowSec: 60, anonGlobal: 6000 }, cache: { public: 60, swr: 300 } }, async () => publicAnnouncement())
