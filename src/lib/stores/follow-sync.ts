/**
 * Saves Follow taps to the account, and keeps them when the account's list is read at the same time.
 *  - One request at a time per brand, so quick taps reach the server in order and the last one wins.
 *  - A list read from the server while a tap was being saved may not have it yet: `merge` keeps the
 *    shopper's own tap for those brands and takes the server's answer for the rest.
 */
export function createFollowSync(save: (brandId: string, on: boolean) => Promise<unknown>) {
  /** What the shopper last asked for, by brand, until it is saved. */
  const wanted = new Map<string, boolean>()
  /** When each brand's last change finished, on this tab's own clock. */
  const finished = new Map<string, number>()
  let clock = 0

  return {
    /** Saves a tap. `onFail` gets what the account still has, unless the list was cleared meanwhile. */
    async change(brandId: string, on: boolean, onFail: (saved: boolean) => void) {
      const busy = wanted.has(brandId)
      wanted.set(brandId, on)
      if (busy) return
      let saved = !on
      try {
        for (let next = wanted.get(brandId); next !== undefined && next !== saved; next = wanted.get(brandId)) {
          await save(brandId, next)
          saved = next
        }
      } catch {
        if (wanted.has(brandId)) onFail(saved)
      }
      if (wanted.delete(brandId)) finished.set(brandId, ++clock)
    },
    /** Call just before reading the account's list, and pass the answer to `merge`. */
    now: () => clock,
    merge(server: string[], local: string[], since: number) {
      const changed = (id: string) => wanted.has(id) || (finished.get(id) ?? 0) > since
      return [...local.filter(changed), ...server.filter((id) => !changed(id))]
    },
    /** Signed out: nothing more is sent for the account that left. */
    clear() {
      wanted.clear()
      finished.clear()
    },
  }
}
