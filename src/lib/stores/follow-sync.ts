/**
 * Saves Follow taps to the account, and keeps them when the account's list is read at the same time.
 *  - One request at a time per brand, so quick taps reach the server in order and the last one wins.
 *  - A list read from the server while a tap was being saved may not have it yet: `merge` keeps the
 *    shopper's own tap for those brands and takes the server's answer for the rest.
 */
export function createFollowSync(save: (brandId: string, on: boolean) => Promise<unknown>) {
  /** What the shopper last asked for, by brand, until it is saved. */
  let wanted = new Map<string, boolean>()
  /** When each brand's last change finished, on this tab's own clock. */
  let finished = new Map<string, number>()
  let clock = 0

  return {
    /** Saves a tap. `onFail` gets what the account still has, unless the list was cleared meanwhile. */
    async change(brandId: string, on: boolean, onFail: (saved: boolean) => void) {
      // This account's maps: clear() swaps them, so a save still running never touches the next account's.
      const [mine, done] = [wanted, finished]
      const busy = mine.has(brandId)
      mine.set(brandId, on)
      if (busy) return
      let saved = !on
      try {
        for (let next = mine.get(brandId)!; next !== saved && mine === wanted; next = mine.get(brandId)!) {
          await save(brandId, next)
          saved = next
        }
      } catch {
        if (mine === wanted) onFail(saved)
      }
      mine.delete(brandId)
      done.set(brandId, ++clock)
    },
    /** Call just before reading the account's list, and pass the answer to `merge`. */
    now: () => clock,
    merge(server: string[], local: string[], since: number) {
      const changed = (id: string) => wanted.has(id) || (finished.get(id) ?? 0) > since
      return [...local.filter(changed), ...server.filter((id) => !changed(id))]
    },
    /** Signed out: nothing more is sent for the account that left. */
    clear() {
      wanted = new Map()
      finished = new Map()
    },
  }
}
