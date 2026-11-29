import { createContext, useContext, useEffect, useId } from 'react'
import { photoUrl } from '../../lib/photo'
import { usePhotoKnown, usePhotoVersion } from '../../lib/photoState'

/** A palette colour of the theme, or any CSS colour ('#e0464c', 'rgb(...)', 'teal'). */
export type BackdropTone = 'primary' | 'secondary' | 'success' | 'error' | 'warning' | 'info' | (string & {})

export interface BackdropRequest {
  /** Image to blur behind the page (an item photo URL). null / '' shows the brand field. */
  src: string | null
  /** Accent colour: tints the field when there is no image, and adds a faint glow over the image. */
  tone: BackdropTone | null
}

export interface BackdropApi {
  /** Set (or update) the backdrop that `owner` asks for. The most recent owner still mounted wins. */
  set: (owner: string, request: BackdropRequest) => void
  /** Drop `owner`'s request; the backdrop goes back to the previous owner's, or to the brand field. */
  clear: (owner: string) => void
}

export const BackdropContext = createContext<BackdropApi | null>(null)

/**
 * Show `src` (blurred, tinted) behind the whole app while the calling component is mounted; it resets on unmount.
 *   useBackdrop(photoUrl(item.address), verdict.stolen ? 'error' : undefined)
 * Without a <BackdropProvider> (ThemeModeProvider mounts one) it does nothing. An image that fails to load
 * (an item without a photo answers 404) keeps the brand field.
 */
export function useBackdrop(src?: string | null, tone?: BackdropTone | null): void {
  const api = useContext(BackdropContext)
  const owner = useId()
  const s = src || null
  const c = tone || null
  useEffect(() => {
    if (!api) return
    api.set(owner, { src: s, tone: c })
    return () => api.clear(owner)
  }, [api, owner, s, c])
}

/**
 * useBackdrop for an item: its photo (the version this browser just uploaded, if any), or the brand field when the
 * item has no photo. Pass undefined while the item is not known yet.
 */
export function useItemBackdrop(item?: string | null, tone?: BackdropTone | null): void {
  const key = item ?? ''
  const version = usePhotoVersion(key)
  // false once an <ItemPhoto> of this item got a 404: skip the request
  const known = usePhotoKnown(key)
  useBackdrop(key && known !== false ? photoUrl(key, version) : null, tone)
}
