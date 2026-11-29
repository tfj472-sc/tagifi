// Generates the secret env values for a Halisi deployment into a dotenv file (mode 600, gitignored dir)
// and prints only the PUBLIC keys that init_config needs. Refuses to overwrite an existing file.
// Usage (from app/): pnpm exec tsx ../scripts/gen-deploy-secrets.ts <out-file>
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import nacl from 'tweetnacl'
import { base58Encode } from '../app/api/_lib/util.js'

const out = process.argv[2]
if (!out) throw new Error('usage: gen-deploy-secrets.ts <out-file>')
if (fs.existsSync(out)) throw new Error(`${out} already exists; refusing to overwrite deployed secrets`)

const tap = nacl.sign.keyPair()
const oracle = nacl.sign.keyPair()
const lines = [
  `HALISI_TAP_VERIFIER_SECRET=${base58Encode(tap.secretKey)}`,
  `HALISI_PAYMENT_ORACLE_SECRET=${base58Encode(oracle.secretKey)}`,
  `HALISI_K_META_HEX=${randomBytes(16).toString('hex')}`,
  `HALISI_K_FILE_HEX=${randomBytes(16).toString('hex')}`,
  `HALISI_STATIC_HMAC_SECRET=${randomBytes(32).toString('hex')}`,
]
fs.writeFileSync(out, lines.join('\n') + '\n', { mode: 0o600 })
console.log(JSON.stringify({ tapVerifier: base58Encode(tap.publicKey), paymentOracle: base58Encode(oracle.publicKey) }))
