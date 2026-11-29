import { createHmac } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import nacl from 'tweetnacl'
import { isDeployed } from './config.js'
import { ApiError, base58Decode, base58Encode } from './util.js'

export type Role = 'tapVerifier' | 'paymentOracle'
const ENV: Record<Role, string> = {
  tapVerifier: 'HALISI_TAP_VERIFIER_SECRET',
  paymentOracle: 'HALISI_PAYMENT_ORACLE_SECRET',
}
const FILE: Record<Role, string> = { tapVerifier: 'tap-verifier.json', paymentOracle: 'payment-oracle.json' }
const KEYS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.keys')

const cache = new Map<Role, nacl.SignKeyPair>()

export function loadKey(role: Role): nacl.SignKeyPair {
  const hit = cache.get(role)
  if (hit) return hit
  let kp: nacl.SignKeyPair
  const fromEnv = process.env[ENV[role]]
  if (fromEnv) {
    const sk = base58Decode(fromEnv.trim())
    if (sk.length !== 64) throw new ApiError(500, 'BAD_KEY', `${ENV[role]} must be a base58 64-byte secret key`)
    kp = nacl.sign.keyPair.fromSecretKey(sk)
  } else {
    // Local development only: a deployment must never sign with a key that is not the configured one.
    if (isDeployed()) throw new ApiError(503, 'MISCONFIGURED', `Server is not configured: ${ENV[role]} is not set`)
    const p = path.join(KEYS_DIR, FILE[role])
    try {
      if (fs.existsSync(p)) {
        kp = nacl.sign.keyPair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, 'utf8')) as number[]))
      } else {
        fs.mkdirSync(KEYS_DIR, { recursive: true })
        kp = nacl.sign.keyPair()
        fs.writeFileSync(p, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 })
      }
    } catch {
      throw new ApiError(500, 'NO_KEY', `${ENV[role]} is not set and no local key file is available`)
    }
  }
  cache.set(role, kp)
  return kp
}

export const pubkeyBase58 = (role: Role): string => base58Encode(loadKey(role).publicKey)
/** Derived secret for a purpose (e.g. mock checkout ids): never the signing key itself. */
export const derivedSecret = (role: Role, purpose: string): Buffer =>
  createHmac('sha256', Buffer.from(loadKey(role).secretKey)).update(purpose).digest()
export const signWith = (role: Role, msg: Uint8Array): Uint8Array =>
  nacl.sign.detached(msg, loadKey(role).secretKey)
