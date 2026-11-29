import type { PublicKey } from '@solana/web3.js'
import type { PhotoUploadRequest, PhotoUploadResponse } from '../../shared/api-contract'
import { ApiError } from './errors'
import { toHex } from './format'
import { sha256 as sha256Js } from './sha256'

/** Same limits as the API (app/api/_lib/photo.ts). */
export const PHOTO_MAX_BYTES = 150 * 1024
export const PHOTO_MAX_SIDE = 800

export interface PreparedPhoto {
  dataUrl: string
  bytes: number
  sha256Hex: string
  mime: 'image/jpeg' | 'image/webp'
}

/**
 * Whether the item's issuer may still set its photo (same rule as photoRole in app/api/_lib/photo.ts): only while the
 * admin still approves the issuer, and only until the item first changes hands (transfer_count is 1 after
 * register_item and grows with every transfer or sale). The owner may always set it.
 */
export const issuerMaySetPhoto = (item: { transferCount: number }, issuer: { approved: boolean } | null | undefined): boolean =>
  issuer?.approved === true && item.transferCount <= 1

/** URL of an item's photo. Pass a version (e.g. the sha256 an upload returned) to bypass the 60 s cache. */
export function photoUrl(item: string, version?: string): string {
  const base = `/api/photo?item=${encodeURIComponent(item)}`
  return version ? `${base}&v=${encodeURIComponent(version)}` : base
}

/** The exact UTF-8 message the wallet signs for an upload (checked by POST /api/photo). */
export const photoMessage = (item: string, sha256Hex: string, ts: number): string =>
  `Halisi photo v1\nitem:${item}\nsha256:${sha256Hex}\nts:${ts}`

function toBase64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}

/** SHA-256 with WebCrypto where it exists (secure origins), else the pure-JS fallback (phones over plain http). */
async function sha256Hex(b: Uint8Array<ArrayBuffer>): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    try {
      return toHex(new Uint8Array(await subtle.digest('SHA-256', b)))
    } catch {
      // fall through
    }
  }
  return toHex(sha256Js(b))
}

type Source = { draw: CanvasImageSource; width: number; height: number; close: () => void }

/** Decode the file, honouring EXIF orientation (createImageBitmap, else an <img> element). */
async function decode(file: File): Promise<Source> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return { draw: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() }
    } catch {
      // e.g. a format only the <img> decoder knows (HEIC on Safari)
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    return { draw: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) }
  } catch {
    URL.revokeObjectURL(url)
    throw new Error('This image could not be read. Choose a JPEG, PNG or WebP photo.')
  }
}

const toBlob = (c: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => c.toBlob(resolve, type, quality))

/**
 * Resize to at most 800 px on the long side and re-encode (which also drops EXIF data such as GPS location):
 * JPEG with the quality stepping down until it fits in 150 KB, WebP only if JPEG cannot fit, and a smaller size
 * as a last resort. `opts` changes the two limits (3D scan photos: lib/scan3d.ts prepareScanImage).
 */
export async function preparePhoto(file: File, opts: { maxBytes?: number; maxSide?: number } = {}): Promise<PreparedPhoto> {
  const maxBytes = opts.maxBytes ?? PHOTO_MAX_BYTES
  const maxSide = opts.maxSide ?? PHOTO_MAX_SIDE
  if (file.type && !file.type.startsWith('image/')) throw new Error('Choose an image file.')
  const src = await decode(file)
  try {
    if (!src.width || !src.height) throw new Error('This image is empty.')
    let scale = Math.min(1, maxSide / Math.max(src.width, src.height))
    for (let attempt = 0; attempt < 4; attempt++, scale *= 0.75) {
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(src.width * scale))
      canvas.height = Math.max(1, Math.round(src.height * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('This browser cannot resize images.')
      ctx.fillStyle = '#fff' // transparent PNGs would turn black in JPEG
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(src.draw, 0, 0, canvas.width, canvas.height)
      const tries: Array<[PreparedPhoto['mime'], number[]]> = [
        ['image/jpeg', [0.85, 0.75, 0.65, 0.55, 0.45, 0.35]],
        ['image/webp', [0.8, 0.6, 0.4]],
      ]
      for (const [mime, qualities] of tries) {
        for (const q of qualities) {
          const blob = await toBlob(canvas, mime, q)
          if (!blob || blob.type !== mime) break // this browser cannot encode the format (Safari has no WebP encoder)
          if (blob.size > maxBytes) continue
          const bytes = new Uint8Array(await blob.arrayBuffer())
          return { dataUrl: `data:${mime};base64,${toBase64(bytes)}`, bytes: bytes.length, sha256Hex: await sha256Hex(bytes), mime }
        }
      }
    }
    throw new Error('This photo could not be made small enough. Try another photo.')
  } finally {
    src.close()
  }
}

/** Sign the photo with the owner's (or issuer's) wallet and store it. Throws with the server's message on failure. */
export async function uploadPhoto(
  item: string,
  p: PreparedPhoto,
  signer: { publicKey: PublicKey; signMessage: (m: Uint8Array) => Promise<Uint8Array> },
): Promise<PhotoUploadResponse> {
  const ts = Date.now()
  const signature = await signer.signMessage(new TextEncoder().encode(photoMessage(item, p.sha256Hex, ts)))
  let res: Response
  try {
    res = await fetch('/api/photo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item, image: p.dataUrl, ts, signer: signer.publicKey.toBase58(), signature: toBase64(signature) } satisfies PhotoUploadRequest),
    })
  } catch {
    throw new ApiError('NETWORK', 'Could not reach the TagiFi API. Is the server running?')
  }
  let body: { ok?: boolean; code?: string; error?: string } & Partial<PhotoUploadResponse>
  try {
    body = (await res.json()) as typeof body
  } catch {
    throw new ApiError('BAD_RESPONSE', `Unexpected API response (${res.status})`)
  }
  if (!res.ok || body.ok === false || !body.sha256) throw new ApiError(body.code ?? 'ERROR', body.error ?? `Photo upload failed (${res.status})`)
  return { sha256: body.sha256 }
}
