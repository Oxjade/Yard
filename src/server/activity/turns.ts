import "server-only"
import { yard } from "../state"

/**
 * Work done a few at a time, so what people did never queues up in front of the pages, bags and
 * checkouts that share Yard's few database connections. `run` starts at once while fewer than
 * `atOnce` are running, and waits its turn while fewer than `waiting` do (at most `each` of them for
 * one `who`). Past that it is turned away before it starts: the answer is false.
 */
type State = { running: number; waiting: { who: string | null; go: () => void }[] }

export function turns(name: string, o: { atOnce: number; waiting: number; each?: number }) {
  const state = () => ((yard.slots ??= {})[`turns:${name}`] ??= { running: 0, waiting: [] }) as State
  return async function inTurn(run: () => Promise<unknown>, who: string | null = null): Promise<boolean> {
    const s = state()
    if (s.running < o.atOnce) s.running++
    else {
      if (s.waiting.length >= o.waiting || (who !== null && o.each !== undefined && s.waiting.filter((w) => w.who === who).length >= o.each)) return false
      // The one that finishes hands its place over, so `running` doesn't change.
      await new Promise<void>((go) => s.waiting.push({ who, go }))
    }
    try {
      await run()
    } finally {
      const next = s.waiting.shift()
      if (next) next.go()
      else s.running--
    }
    return true
  }
}
