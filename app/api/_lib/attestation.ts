import type { Attestation, TapAction } from '../../shared/api-contract.js'
import { b64, base58Decode, base58Encode, u32le, u64le, ApiError } from './util.js'
import { pubkeyBase58, signWith, type Role } from './keys.js'

export const TAP_PREFIX = 'HLS1TAP'
export const PAY_PREFIX = 'HLS1PAY'
export const TAP_LEN = 116
export const PAY_LEN = 119

/** The tap message's action byte. The program accepts Register, Transfer, Buy and Sell (ACTION_* in lib.rs); Check is read-only. */
export const ACTIONS = { Register: 0, Transfer: 1, Buy: 2, Check: 3, Sell: 4 } as const satisfies Record<TapAction, number>
export type ActionName = keyof typeof ACTIONS

/** Byte offsets of the tap message fields (DESIGN.md §4; the program parses the same bytes). */
export const TAP_FIELDS = { action: 7, item: 8, chipHash: 40, counter: 72, actor: 76, slot: 108 } as const
/** Byte offsets of the payment message fields. app/src/lib/attest.ts reads receipt_hash at the same offset. */
export const PAY_FIELDS = { sale: 7, amountKes: 39, receiptHash: 47, buyer: 79, slot: 111 } as const

/** A 32-byte key is 32..44 base58 characters (32 only for leading zero bytes, e.g. the all-zero key). */
const PUBKEY_MIN_CHARS = 32
const PUBKEY_MAX_CHARS = 44

export function pubkeyBytes(s: string, what = 'public key'): Buffer {
  // Length first: base58 decoding costs grow with the square of the input length.
  if (typeof s !== 'string' || s.length < PUBKEY_MIN_CHARS || s.length > PUBKEY_MAX_CHARS)
    throw new ApiError(400, 'BAD_PUBKEY', `Invalid ${what}`)
  let b: Buffer
  try {
    b = base58Decode(s)
  } catch {
    throw new ApiError(400, 'BAD_PUBKEY', `Invalid ${what}`)
  }
  if (b.length !== 32) throw new ApiError(400, 'BAD_PUBKEY', `Invalid ${what}`)
  return b
}
export const ZERO_PUBKEY = base58Encode(Buffer.alloc(32))

/** "HLS1TAP"(7) | action u8 | item(32) | chip_hash(32) | counter u32 LE | actor(32) | slot u64 LE = 116 bytes */
export function buildTapMessage(f: {
  action: ActionName
  item: Uint8Array
  chipHash: Uint8Array
  counter: number
  actor: Uint8Array
  slot: bigint | number
}): Buffer {
  if (f.item.length !== 32 || f.chipHash.length !== 32 || f.actor.length !== 32) throw new Error('32-byte fields required')
  const m = Buffer.concat([
    Buffer.from(TAP_PREFIX, 'ascii'),
    Buffer.from([ACTIONS[f.action]]),
    f.item,
    f.chipHash,
    u32le(f.counter),
    f.actor,
    u64le(f.slot),
  ])
  if (m.length !== TAP_LEN) throw new Error('tap layout bug')
  return m
}

/** "HLS1PAY"(7) | sale(32) | amount_kes u64 LE | receipt_hash(32) | buyer(32) | slot u64 LE = 119 bytes */
export function buildPayMessage(f: {
  sale: Uint8Array
  amountKes: bigint | number
  receiptHash: Uint8Array
  buyer: Uint8Array
  slot: bigint | number
}): Buffer {
  if (f.sale.length !== 32 || f.receiptHash.length !== 32 || f.buyer.length !== 32) throw new Error('32-byte fields required')
  const m = Buffer.concat([Buffer.from(PAY_PREFIX, 'ascii'), f.sale, u64le(f.amountKes), f.receiptHash, f.buyer, u64le(f.slot)])
  if (m.length !== PAY_LEN) throw new Error('pay layout bug')
  return m
}

export interface TapFields {
  action: number
  item: Buffer
  chipHash: Buffer
  counter: number
  actor: Buffer
  slot: bigint
}

/** The fields of a 116-byte tap message, or null when it is not one (wrong length or prefix). */
export function parseTapMessage(m: Buffer): TapFields | null {
  if (m.length !== TAP_LEN || m.subarray(0, TAP_FIELDS.action).toString('ascii') !== TAP_PREFIX) return null
  const f = TAP_FIELDS
  return {
    action: m[f.action],
    item: m.subarray(f.item, f.item + 32),
    chipHash: m.subarray(f.chipHash, f.chipHash + 32),
    counter: m.readUInt32LE(f.counter),
    actor: m.subarray(f.actor, f.actor + 32),
    slot: m.readBigUInt64LE(f.slot),
  }
}

export interface PayFields {
  sale: Buffer
  amountKes: bigint
  receiptHash: Buffer
  buyer: Buffer
  slot: bigint
}

/** The fields of a 119-byte payment message, or null when it is not one (wrong length or prefix). */
export function parsePayMessage(m: Buffer): PayFields | null {
  if (m.length !== PAY_LEN || m.subarray(0, PAY_FIELDS.sale).toString('ascii') !== PAY_PREFIX) return null
  const f = PAY_FIELDS
  return {
    sale: m.subarray(f.sale, f.sale + 32),
    amountKes: m.readBigUInt64LE(f.amountKes),
    receiptHash: m.subarray(f.receiptHash, f.receiptHash + 32),
    buyer: m.subarray(f.buyer, f.buyer + 32),
    slot: m.readBigUInt64LE(f.slot),
  }
}

/** base64 message, base64 64-byte signature, base58 signer (the contract's Attestation). */
export type SignedAttestation = Attestation

export function sign(role: Role, message: Uint8Array): SignedAttestation {
  return { message: b64(message), signature: b64(signWith(role, message)), pubkey: pubkeyBase58(role) }
}
