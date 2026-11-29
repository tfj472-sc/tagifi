import { Ed25519Program, PublicKey } from '@solana/web3.js'
import type { TransactionInstruction } from '@solana/web3.js'
import type { Attestation } from './api'

/**
 * Ed25519 precompile instruction carrying its own pubkey/signature/message (instruction index fields = u16::MAX,
 * which web3.js writes by default). The Halisi program reads it back through the Instructions sysvar.
 */
export function attestationIx(a: Attestation): TransactionInstruction {
  return Ed25519Program.createInstructionWithPublicKey({
    publicKey: new PublicKey(a.pubkey).toBytes(),
    message: Uint8Array.from(atob(a.message), (c) => c.charCodeAt(0)),
    signature: Uint8Array.from(atob(a.signature), (c) => c.charCodeAt(0)),
  })
}

/**
 * Payment attestation layout: "HLS1PAY"(7) | sale(32) | amount_kes u64 | receipt_hash(32) | buyer(32) | slot u64.
 * The API builds it (PAY_LEN / PAY_FIELDS in app/api/_lib/attestation.ts; test/crypto.test.ts checks they agree).
 */
export const PAY_LEN = 119
export const PAY_RECEIPT_HASH_OFFSET = 47

/** receipt_hash field of a 119-byte payment attestation. */
export function receiptHashOf(a: Attestation): Uint8Array {
  const m = Uint8Array.from(atob(a.message), (c) => c.charCodeAt(0))
  if (m.length !== PAY_LEN) throw new Error('Unexpected payment attestation size')
  return m.slice(PAY_RECEIPT_HASH_OFFSET, PAY_RECEIPT_HASH_OFFSET + 32)
}
