import { api } from "./client"
import type { AdminAnnouncementResponse, AnnouncementSaveBody, AnnouncementSaveResult } from "./contracts/announcement"

/** Typed wrappers over /api/admin/announcement (comms.newsletter): the offer strip's editor. */

const BASE = "/api/admin/announcement"

export const announcementKeys = { admin: "admin.announcement" }

export const getAdminAnnouncement = () => api<AdminAnnouncementResponse>(BASE)
export const saveAdminAnnouncement = (body: AnnouncementSaveBody) => api<AnnouncementSaveResult>(BASE, { method: "PUT", body })
