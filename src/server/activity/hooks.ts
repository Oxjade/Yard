import "server-only"
import { headers } from "next/headers"
import type { OrderAnswer } from "@/lib/feedback"
import type { FunnelDevice } from "@/lib/funnel"
import { afterCommit } from "../db"
import { deviceFrom } from "../funnel/core"
import { log } from "../log"
import { currentAnon } from "../signals/anon"

/**
 * What Yard's own server records as it happens: saves, follows, bag adds, checkouts, purchases and
 * answers on delivered orders (src/server/activity). One hook where each thing is done, so nobody
 * can fake them and every client counts, old app versions included. Each runs after the caller's
 * transaction commits and is detached from it: saving a piece or paying never waits on, or fails
 * because of, a hook. Loaded lazily so the callers don't pull the activity module in.
 */
const pending = new Set<Promise<unknown>>()

function detached(what: string, run: () => Promise<unknown>) {
  afterCommit(() => {
    const p = run()
      .catch((e: unknown) => log.error(`[yard] activity: ${what} failed`, e))
      .finally(() => pending.delete(p))
    pending.add(p)
  })
}

/** What this request came from, or null outside a request (read before the hook is detached). */
const requestDevice = async (): Promise<FunnelDevice | null> => {
  try {
    return deviceFrom(await headers())
  } catch {
    return null
  }
}
const requestAnon = async () => {
  try {
    return (await currentAnon())?.actorId ?? null
  } catch {
    return null
  }
}

/** A shopper saved a piece, or took it off their saved list. Call it only when the list changed. */
export function noteSaved(userId: string, productId: string, on: boolean) {
  const device = requestDevice()
  detached("save", async () => (await import("./index")).recordOwn(userId, on ? "save" : "unsave", { productIds: [productId] }, await device))
}

/** A shopper followed or unfollowed a brand. Call it only when the list changed. */
export function noteFollowed(userId: string, brandId: string, on: boolean) {
  const device = requestDevice()
  detached("follow", async () => (await import("./index")).recordOwn(userId, on ? "follow" : "unfollow", { brandId }, await device))
}

/** A new line in a bag: the shopper's (`userId`), or this browser's when signed out. */
export function noteBagAdd(userId: string | null, variantId: string) {
  const device = requestDevice()
  const anon = userId ? Promise.resolve(null) : requestAnon()
  detached("bag add", async () => {
    const who = userId ?? (await anon)
    if (who) await (await import("./index")).recordOwn(who, "bag_add", { variantIds: [variantId] }, await device)
  })
}

/** A checkout started with these variants. */
export function noteCheckout(userId: string, variantIds: string[]) {
  const device = requestDevice()
  detached("checkout", async () => (await import("./index")).recordOwn(userId, "checkout", { variantIds }, await device))
}

/** A payment went through for these variants (often the payment provider's own request, so the device is the checkout's). */
export function notePurchase(userId: string, variantIds: string[]) {
  detached("purchase", async () => (await import("./index")).recordOwn(userId, "purchase", { variantIds }, "checkout"))
}

/** A shopper answered "How is it?" about a delivered piece, or changed the answer. */
export function noteAnswer(userId: string, productId: string, answer: OrderAnswer) {
  const device = requestDevice()
  detached("order answer", async () => (await import("./index")).recordAnswer(userId, productId, answer === "love" ? "loved" : answer === "not_for_me" ? "disliked" : null, await device))
}

/** Someone signed in: what this browser did signed out joins the account. */
export function noteSignedIn(userId: string) {
  const anon = requestAnon()
  detached("sign-in", async () => {
    const id = await anon
    if (id) await (await import("./index")).joinActivity(id, userId)
  })
}

/** Resolves when every hook started so far has finished (tests). */
export async function activityHooksIdle() {
  // Outside a transaction a hook starts a moment after it is asked for.
  await new Promise((r) => setImmediate(r))
  while (pending.size) await Promise.allSettled([...pending])
}
