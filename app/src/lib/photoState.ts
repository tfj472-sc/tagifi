import { useSyncExternalStore } from 'react'
import { lsGet, lsSet } from './store'

/**
 * Per-browser photo state shared by every view of an item:
 * - version: the sha256 of the last upload from this browser, appended to the photo URL so the new image shows at
 *   once everywhere (GET /api/photo is cached for 60 s). Kept in localStorage so a reload right after an upload
 *   does not show the old cached image.
 * - known: whether the photo loaded (true) or 404'd (false), for "Add photo" vs "Change photo".
 * - busy: upload progress text, shown over the photo.
 */
const KEY = 'halisi:photo-versions'
const MAX_VERSIONS = 100

const load = (): Map<string, string> => {
  try {
    const v = JSON.parse(lsGet(KEY) ?? '[]') as unknown
    if (!Array.isArray(v)) return new Map()
    return new Map(v.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string'))
  } catch {
    return new Map()
  }
}

const versions = load()
const known = new Map<string, boolean>()
const busy = new Map<string, string>()
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => {
    subs.delete(cb)
  }
}

export function setPhotoVersion(item: string, version: string): void {
  versions.delete(item)
  versions.set(item, version)
  while (versions.size > MAX_VERSIONS) versions.delete(versions.keys().next().value as string)
  lsSet(KEY, JSON.stringify([...versions]))
  known.set(item, true)
  emit()
}

export function markPhotoKnown(item: string, exists: boolean): void {
  if (known.get(item) === exists) return
  known.set(item, exists)
  emit()
}

export function setPhotoBusy(item: string, text: string | null): void {
  if (text) busy.set(item, text)
  else busy.delete(item)
  emit()
}

export const usePhotoVersion = (item: string): string | undefined => useSyncExternalStore(subscribe, () => versions.get(item))
export const usePhotoKnown = (item: string): boolean | undefined => useSyncExternalStore(subscribe, () => known.get(item))
export const usePhotoBusy = (item: string): string | undefined => useSyncExternalStore(subscribe, () => busy.get(item))
