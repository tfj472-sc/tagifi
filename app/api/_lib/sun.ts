import { randomBytes } from 'node:crypto'
import { aesCbcZeroIv, aesCmac } from './cmac.js'
import { ApiError, bytesToHex, hexToBytes, safeEqual } from './util.js'

export interface SunKeys {
  meta: Buffer // SDMMetaReadKey (K_meta)
  file: Buffer // SDMFileReadKey (K_file)
}

export const MAX_SUN_COUNTER = 0xffffff

/** PICCData tag byte: UID mirrored (bit7), SDMReadCtr mirrored (bit6), UID length 7. */
const PICC_TAG = 0xc7

export interface PiccData {
  uid: Buffer // 7 bytes
  counter: number // 24 bit
}

const ctrBytes = (c: number): Buffer => Buffer.from([c & 0xff, (c >> 8) & 0xff, (c >> 16) & 0xff])

/** Decrypt the 16-byte encrypted PICCData (AES-128-CBC, zero IV, K_meta). */
export function decryptPicc(keys: SunKeys, piccHex: string): PiccData {
  const enc = hexToBytes(piccHex, 16)
  const p = aesCbcZeroIv('dec', keys.meta, enc)
  if (p[0] !== PICC_TAG) throw new ApiError(400, 'BAD_PICC', 'Not a valid TagiFi chip tap (PICC data)')
  return { uid: Buffer.from(p.subarray(1, 8)), counter: p[8] | (p[9] << 8) | (p[10] << 16) }
}

/** SesSDMFileReadMACKey = CMAC(K_file, SV2), SV2 = 3CC3 0001 0080 || UID || SDMReadCtr (16 bytes). */
export function sessionMacKey(keys: SunKeys, uid: Uint8Array, counter: number): Buffer {
  const sv2 = Buffer.concat([Buffer.from('3cc300010080', 'hex'), uid, ctrBytes(counter)])
  return aesCmac(keys.file, sv2)
}

/** SDMMAC = odd-indexed bytes (1,3,..,15) of CMAC(session key, input). Input is empty for Halisi URLs. */
export function sdmMac(keys: SunKeys, uid: Uint8Array, counter: number, input: Uint8Array = new Uint8Array(0)): Buffer {
  const full = aesCmac(sessionMacKey(keys, uid, counter), input)
  const out = Buffer.alloc(8)
  for (let i = 0; i < 8; i++) out[i] = full[2 * i + 1]
  return out
}

/** Verify a SUN tap: returns the UID and read counter, or throws ApiError. */
export function verifySun(keys: SunKeys, piccHex: string, cmacHex: string): PiccData {
  const { uid, counter } = decryptPicc(keys, piccHex)
  const given = hexToBytes(cmacHex, 8)
  if (!safeEqual(given, sdmMac(keys, uid, counter)))
    throw new ApiError(401, 'BAD_CMAC', 'Chip signature (CMAC) did not verify - not a genuine chip')
  return { uid, counter }
}

/**
 * NXP AN10922 AES-128 key diversification: K_div = CMAC(K_master, 0x01 || M). When 0x01 || M is 17..32 bytes,
 * standard AES-CMAC padding (80 00.. to 32 bytes with subkey K2, none at exactly 32) is exactly AN10922's, so M
 * must be 16..31 bytes. Checked against the AN10922 AES-128 example in test/crypto.test.ts.
 */
export function diversifyAes128(master: Uint8Array, m: Uint8Array): Buffer {
  if (master.length !== 16) throw new Error('AES-128 master key must be 16 bytes')
  if (m.length < 16 || m.length > 31) throw new Error('AN10922 diversification input M must be 16..31 bytes')
  return aesCmac(master, Buffer.concat([Buffer.from([0x01]), m]))
}

/** System identifier in every per-chip key: M = UID (7 bytes) || "HALISI-SDMFILE" (14 bytes) = 21 bytes. */
export const CHIP_KEY_SYSTEM_ID = Buffer.from('HALISI-SDMFILE', 'ascii')

/**
 * One chip's keys from the deployment keys. K_meta is shared by all chips: the server learns the UID only by
 * decrypting PICCData with it (a leaked K_meta reveals UIDs and counters, but cannot sign taps). K_file is a master
 * key: each chip is personalised with its own SDMFileReadKey = AN10922(K_file, UID || CHIP_KEY_SYSTEM_ID), so a key
 * read out of one chip forges taps for that chip only. The master K_file itself stays on the server.
 */
export function chipKeys(deployment: SunKeys, uid: Uint8Array): SunKeys {
  if (uid.length !== 7) throw new Error('UID must be 7 bytes')
  return { meta: deployment.meta, file: diversifyAes128(deployment.file, Buffer.concat([uid, CHIP_KEY_SYSTEM_ID])) }
}

/** Verify a tap from a chip personalised with chipKeys(): shared K_meta for PICCData, that chip's own key for the CMAC. */
export function verifyChipTap(deployment: SunKeys, piccHex: string, cmacHex: string): PiccData {
  const { uid } = decryptPicc(deployment, piccHex)
  return verifySun(chipKeys(deployment, uid), piccHex, cmacHex)
}

/** Simulator: produce the (picc, cmac) pair a real chip would mirror for this UID and counter. */
export function buildSunParams(keys: SunKeys, uid: Uint8Array, counter: number): { picc: string; cmac: string } {
  if (uid.length !== 7) throw new Error('UID must be 7 bytes')
  if (counter < 0 || counter > MAX_SUN_COUNTER) throw new Error('counter out of 24-bit range')
  const plain = Buffer.concat([Buffer.from([PICC_TAG]), uid, ctrBytes(counter), randomBytes(5)])
  const picc = aesCbcZeroIv('enc', keys.meta, plain)
  return { picc: bytesToHex(picc).toUpperCase(), cmac: bytesToHex(sdmMac(keys, uid, counter)).toUpperCase() }
}
