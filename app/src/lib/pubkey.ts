import { PublicKey } from '@solana/web3.js'

/** The public key spelled by `s` (base58, exactly as given), or null when it is not one. */
export function parseKey(s: string): PublicKey | null {
  try {
    return new PublicKey(s)
  } catch {
    return null
  }
}

/** Whether `s` is a base58 public key. */
export const isPubkey = (s: string): boolean => parseKey(s) !== null
