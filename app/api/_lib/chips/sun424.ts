import { sunKeys } from '../config.js'
import { verifyChipTap } from '../sun.js'
import { chipHashOf } from '../util.js'
import type { ChipScheme } from './scheme.js'

/**
 * NXP NTAG 424 DNA with SUN messaging (real chips and the simulator's virtual chips): `picc` is the encrypted UID and
 * read counter, `cmac` the per-tap MAC under the chip's own diversified file key (sun.ts chipKeys, AN10922).
 */
export const sun424: ChipScheme = {
  id: 'sun424',
  params: ['picc', 'cmac'],
  verify(p) {
    const r = verifyChipTap(sunKeys(), p.picc!, p.cmac!)
    return { uid: r.uid, counter: r.counter }
  },
  chipHash: chipHashOf,
  security: 'secure',
  simulatorOnly: false,
}
