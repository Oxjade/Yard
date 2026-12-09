/*
 * The home grid's rotation: every visit shows a different mix from the newest public pieces.
 * The pool is one memoised catalogue read (listPublicProducts, 30 s), so rotating costs no extra
 * database work: it is an in-process shuffle per request. Pieces in stock always come before
 * sold-out ones, and no brand takes more than `perBrand` of the slots while others are waiting.
 */
export function rotatePicks<T extends { brandId: string }>(pool: readonly T[], count: number, inStock: (p: T) => boolean, rand: () => number = Math.random, perBrand = 3): T[] {
  const shuffle = (xs: T[]) => {
    for (let i = xs.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      ;[xs[i], xs[j]] = [xs[j], xs[i]]
    }
    return xs
  }
  const ordered = [...shuffle(pool.filter(inStock)), ...shuffle(pool.filter((p) => !inStock(p)))]
  const out: T[] = []
  const used = new Map<string, number>()
  const spill: T[] = []
  for (const p of ordered) {
    if (out.length >= count) break
    const n = used.get(p.brandId) ?? 0
    if (n >= perBrand) spill.push(p)
    else {
      out.push(p)
      used.set(p.brandId, n + 1)
    }
  }
  // Too few brands to fill the grid under the cap: the rest fill it, in the same order.
  for (const p of spill) if (out.length < count) out.push(p)
  return out
}
