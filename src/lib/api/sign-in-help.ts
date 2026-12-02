import { api } from "./client"
import type { AdminResetResult, SignInHelpDto } from "../sign-in-help"

/** Typed wrappers over Admin › Users › Sign-in (support.manage): /api/admin/users/{id}/sign-in and …/password-reset. */

const base = (userId: string) => `/api/admin/users/${encodeURIComponent(userId)}`

export const signInHelpKey = (userId: string) => `admin:users:sign-in:${userId}`

export const getSignInHelp = (userId: string) => api<SignInHelpDto>(`${base(userId)}/sign-in`)
export const sendAdminPasswordReset = (userId: string, idempotencyKey: string) => api<AdminResetResult>(`${base(userId)}/password-reset`, { body: { idempotencyKey } })
