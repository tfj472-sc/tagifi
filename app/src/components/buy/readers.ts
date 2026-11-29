/**
 * Small async helpers of the wallet funds reader (useUsdcBalance.ts). Pure (no React, no Solana), so they are
 * unit-tested.
 */

/**
 * `load(key)` once per key, kept in `cache` only when it found something: a null answer (no account yet) or a
 * failure is asked again next time, so one miss never sticks for the life of the page.
 */
export function cachedFound<V>(cache: Map<string, Promise<V | null>>, key: string, load: () => Promise<V | null>): Promise<V | null> {
  let p = cache.get(key)
  if (!p) {
    p = load()
    const mine = p
    const forget = () => {
      if (cache.get(key) === mine) cache.delete(key)
    }
    p.then((v) => (v === null || v === undefined ? forget() : undefined), forget)
    cache.set(key, p)
  }
  return p
}

/**
 * `fn` one call at a time: a call while one runs is not dropped but queued, and the queued calls run once more after
 * it (a refresh pressed during a read reads again, with what is true by then).
 */
export function serialRunner(fn: () => Promise<void>): () => void {
  let running = false
  let again = false
  const run = (): void => {
    if (running) {
      again = true
      return
    }
    running = true
    again = false
    void fn()
      .catch(() => undefined)
      .finally(() => {
        running = false
        if (again) run()
      })
  }
  return run
}
