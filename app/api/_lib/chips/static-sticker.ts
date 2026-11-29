import { staticSecret } from '../config.js'
import { ApiError, b64url, hexToBytes, hmac256, safeEqual, staticChipHashOf } from '../util.js'
import type { ChipScheme } from './scheme.js'

/** The server's signature in a sticker URL: HMAC(HALISI_STATIC_HMAC_SECRET, "HALISI-STATIC" || UID), 16 bytes. */
export const staticSig = (uid: Uint8Array): string =>
  b64url(hmac256(staticSecret(), Buffer.from('HALISI-STATIC'), uid).subarray(0, 16))

/**
 * A plain NTAG213/215 sticker with a static URL signed by the server (`uid`, `sig`). Clonable: the signature only proves
 * the server issued the URL for that UID. No hardware counter. Part of the simulator. Its own chip_hash namespace
 * (staticChipHashOf), so a sticker URL made from a secure chip's UID can never stand in for that chip.
 */
export const staticSticker: ChipScheme = {
  id: 'static-sticker',
  params: ['uid', 'sig'],
  verify(p) {
    const u = hexToBytes(p.uid!)
    if (u.length < 4 || u.length > 10) throw new ApiError(400, 'BAD_UID', 'Unexpected UID length')
    let given: Buffer
    try {
      given = Buffer.from(p.sig!, 'base64url')
    } catch {
      given = Buffer.alloc(0)
    }
    if (!safeEqual(given, Buffer.from(staticSig(u), 'base64url'))) throw new ApiError(401, 'BAD_SIG', 'Sticker signature did not verify')
    return { uid: u, counter: null }
  },
  chipHash: staticChipHashOf,
  security: 'clonable',
  simulatorOnly: { disabledMessage: 'Plain (clonable) sticker URLs are a demo feature and are disabled on this server' },
}
