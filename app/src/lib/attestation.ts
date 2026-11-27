// Mirrors verifier/src/attestation.ts byte-for-byte (browser-safe, no node:crypto).
export const MESSAGE_LEN = 150
export const PREFIX = 'CPACT1'
export const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

export interface AttestationFields {
  campaign: Uint8Array // 32
  claim: Uint8Array // 32
  photoHash: Uint8Array // 32
  code: string // 5 chars
  captureSlot: bigint | number
  rivalShareBps: number // u16
  pass: boolean
  specHash: Uint8Array // 32
}

function must32(name: string, b: Uint8Array) {
  if (b.length !== 32) throw new Error(`${name} must be 32 bytes, got ${b.length}`)
}

/** Layout: "CPACT1"(6) | campaign(32) | claim(32) | photo_hash(32) | code(5) | capture_slot u64 LE(8) | rival_share_bps u16 LE(2) | pass u8(1) | spec_hash(32) */
export function buildAttestationMessage(f: AttestationFields): Uint8Array {
  must32('campaign', f.campaign)
  must32('claim', f.claim)
  must32('photoHash', f.photoHash)
  must32('specHash', f.specHash)
  if (!/^[2-9A-HJ-NP-Z]{5}$/.test(f.code)) throw new Error(`invalid code: ${f.code}`)
  if (!Number.isInteger(f.rivalShareBps) || f.rivalShareBps < 0 || f.rivalShareBps > 0xffff)
    throw new Error('rivalShareBps out of u16 range')
  const out = new Uint8Array(MESSAGE_LEN)
  const dv = new DataView(out.buffer)
  const enc = new TextEncoder()
  let o = 0
  out.set(enc.encode(PREFIX), o); o += 6
  out.set(f.campaign, o); o += 32
  out.set(f.claim, o); o += 32
  out.set(f.photoHash, o); o += 32
  out.set(enc.encode(f.code), o); o += 5
  dv.setBigUint64(o, BigInt(f.captureSlot), true); o += 8
  dv.setUint16(o, f.rivalShareBps, true); o += 2
  out[o] = f.pass ? 1 : 0; o += 1
  out.set(f.specHash, o); o += 32
  if (o !== MESSAGE_LEN) throw new Error('layout bug')
  return out
}

/** code[i] = alphabet[(v >> (27 - 5i)) & 31], v = u32 BE of hash[0..4]. */
export function codeFromSlotHash(hash: Uint8Array): string {
  if (hash.length < 4) throw new Error('hash too short')
  const v = ((hash[0] << 24) | (hash[1] << 16) | (hash[2] << 8) | hash[3]) >>> 0
  let s = ''
  for (let i = 0; i < 5; i++) s += ALPHABET[(v >>> (27 - 5 * i)) & 31]
  return s
}

export function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex
  if (!/^[0-9a-fA-F]*$/.test(h) || h.length % 2) throw new Error('bad hex')
  const out = new Uint8Array(h.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16)
  return out
}

export const bytesToHex = (b: Uint8Array | number[]) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function bytesToB64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
