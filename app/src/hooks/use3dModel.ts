import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import { find3dModel, type Scan3dView } from '../lib/api'
import { scan3dErrorText } from '../lib/scan3d'
import { lsGet, lsSet } from '../lib/store'

/**
 * Per-browser 3D model state shared by every view of an item (the item page, the "3D" badge on cards):
 * - the item's last 3D status (GET /api/photo?op=3d-status&item=), kept for a minute so a grid of cards and the item
 *   page ask once;
 * - version: the id of the last scan started or finished in this browser, sent as the cache buster, so the scanner
 *   sees the new model at once (finished answers are cached for 30 s). Kept in localStorage across reloads.
 */
type Entry = { view: Scan3dView | null; at: number }
const TTL_MS = 60_000
const VERSION_KEY = 'tagifi:scan3d-versions'
const MAX_VERSIONS = 100
/** At most this many status requests at once (a marketplace grid shows many cards). */
const MAX_PARALLEL = 4

const cache = new Map<string, Entry>()
const inflight = new Map<string, Promise<Scan3dView | null>>()
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => {
    subs.delete(cb)
  }
}

const loadVersions = (): Map<string, string> => {
  try {
    const v = JSON.parse(lsGet(VERSION_KEY) ?? '[]') as unknown
    if (!Array.isArray(v)) return new Map()
    return new Map(v.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string'))
  } catch {
    return new Map()
  }
}
const versions = loadVersions()

/** Remember the newest scan of `item` made in this browser (it busts the status cache from now on). */
export function setScan3dVersion(item: string, scanId: string): void {
  versions.delete(item)
  versions.set(item, scanId)
  while (versions.size > MAX_VERSIONS) versions.delete(versions.keys().next().value as string)
  lsSet(VERSION_KEY, JSON.stringify([...versions]))
}

let running = 0
const waiting: Array<() => void> = []
function limited<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      running++
      fn()
        .then(resolve, reject)
        .finally(() => {
          running--
          waiting.shift()?.()
        })
    }
    if (running < MAX_PARALLEL) run()
    else waiting.push(run)
  })
}

/**
 * The item's 3D status (null: no scan), from the cache when fresh. `force` asks the API again; `bust` also skips the
 * HTTP caches (defaults to the version this browser remembers for the item).
 */
export function load3d(item: string, opts: { force?: boolean; bust?: string } = {}): Promise<Scan3dView | null> {
  const e = cache.get(item)
  if (!opts.force && !opts.bust && e && Date.now() - e.at < TTL_MS) return Promise.resolve(e.view)
  const bust = opts.bust ?? versions.get(item)
  const key = `${item}|${bust ?? ''}`
  const known = inflight.get(key)
  if (known) return known
  const p = limited(() => find3dModel(item, bust))
    .then((view) => {
      cache.set(item, { view, at: Date.now() })
      emit()
      return view
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

const entryOf = (item: string) => cache.get(item)
const useEntry = (item: string): Entry | undefined => useSyncExternalStore(subscribe, () => entryOf(item))

/** An item's model is shown when its status (its newest finished scan, else its newest scan) is done. */
export const hasModel = (v: Scan3dView | null | undefined): v is Scan3dView & { modelPath: string } => v?.status === 'done' && !!v.modelPath

/**
 * The item page's view of the item's 3D model: `view` is undefined while loading, null when the item has no scan.
 * reload(bust) after a scan finished in this browser. `fresh` (the owner or issuer): skip the HTTP caches, so a scan
 * started on another device in the last 30 s shows at once.
 */
export function useItem3d(item: string | null, fresh = false) {
  const entry = useEntry(item ?? '')
  const [error, setError] = useState<string | null>(null)
  const reload = useCallback(
    async (bust?: string) => {
      if (!item) return
      try {
        await load3d(item, { force: true, bust })
        setError(null)
      } catch (e) {
        setError(scan3dErrorText(e))
      }
    },
    [item],
  )
  useEffect(() => {
    if (!item) return
    let alive = true
    load3d(item, { force: true, bust: fresh ? `f${Date.now()}` : undefined }).then(
      () => alive && setError(null),
      (e: unknown) => alive && setError(scan3dErrorText(e)),
    )
    return () => {
      alive = false
    }
  }, [item, fresh])
  return { view: item ? entry?.view : null, loaded: !item || entry !== undefined, error, reload }
}

/**
 * Whether the item has a 3D model, for a small badge on a card: asked once the card is near the screen (`ref` is an
 * element of the card), then shared by every card and page of the item for a minute. False until known.
 */
export function useHas3d(item: string, ref: RefObject<Element | null>): boolean {
  const entry = useEntry(item)
  useEffect(() => {
    const el = ref.current
    const fresh = entryOf(item)
    if (!el || (fresh && Date.now() - fresh.at < TTL_MS)) return
    const ask = () => void load3d(item).catch(() => {})
    if (typeof IntersectionObserver === 'undefined') {
      ask()
      return
    }
    const io = new IntersectionObserver(
      (es) => {
        if (!es.some((x) => x.isIntersecting)) return
        io.disconnect()
        ask()
      },
      { rootMargin: '200px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [item, ref])
  return hasModel(entry?.view)
}
