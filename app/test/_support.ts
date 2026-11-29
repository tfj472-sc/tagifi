// Shared helpers of the integration, order and account tests (not a test file itself: the runner takes *.test.ts).
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto'
import { Readable } from 'node:stream'
import nacl from 'tweetnacl'

export interface Called {
  status: number
  json: { ok?: boolean; code?: string; error?: string } & Record<string, unknown>
  text: string
  headers: Record<string, string>
}

/** Call a real handler with a fake Node request (the local dev server's stream path, unless `parsed` is given). */
export async function callHandler(
  handler: (req: never, res: never) => unknown,
  o: { method?: string; url: string; headers?: Record<string, string>; body?: unknown; raw?: Buffer | string; ip?: string },
): Promise<Called> {
  const raw = o.raw !== undefined ? Buffer.from(o.raw) : o.body !== undefined ? Buffer.from(JSON.stringify(o.body)) : undefined
  const req = Object.assign(Readable.from(raw ? [raw] : []), {
    method: o.method ?? (raw ? 'POST' : 'GET'),
    url: o.url,
    headers: { host: 'tagifi.example', ...(raw && !o.raw ? { 'content-type': 'application/json' } : {}), ...(o.headers ?? {}) },
    socket: { remoteAddress: o.ip ?? `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
  })
  const headers: Record<string, string> = {}
  const res = {
    statusCode: 0,
    writableEnded: false,
    body: '',
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v)
    },
    end(b?: string | Buffer) {
      this.body = b === undefined ? '' : String(b)
      this.writableEnded = true
    },
  }
  await handler(req as never, res as never)
  let json: Called['json'] = {}
  try {
    json = JSON.parse(res.body) as Called['json']
  } catch {
    /* not JSON */
  }
  return { status: res.statusCode, json, text: res.body, headers }
}

const b64url = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')

/** A Privy-like ES256 issuer for tests: its JWKS and signed tokens. */
export function testPrivy(appId: string, kid = 'test-kid') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid, alg: 'ES256', use: 'sig' }
  const sign = (claims: Record<string, unknown>, o: { key?: KeyObject; header?: Record<string, unknown> } = {}) => {
    const h = b64url({ alg: 'ES256', typ: 'JWT', kid, ...(o.header ?? {}) })
    const p = b64url(claims)
    const s = cryptoSign('sha256', Buffer.from(`${h}.${p}`), { key: o.key ?? privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    return `${h}.${p}.${s}`
  }
  const now = () => Math.floor(Date.now() / 1000)
  /** A valid access token for `sub`. */
  const token = (sub: string, extra: Record<string, unknown> = {}) => sign({ iss: 'privy.io', aud: appId, sub, sid: 'sess', iat: now(), exp: now() + 3600, ...extra })
  return { jwk, publicKey, privateKey, sign, token, jwks: async () => ({ keys: [jwk] }) }
}

/** A wallet for tests: base58 address and signMessage. */
export function testWallet(base58Encode: (b: Uint8Array) => string) {
  const kp = nacl.sign.keyPair()
  return {
    kp,
    address: base58Encode(kp.publicKey),
    signText: (text: string) => Buffer.from(nacl.sign.detached(Buffer.from(text, 'utf8'), kp.secretKey)).toString('base64'),
  }
}

/** Retry `fn` until it stops throwing an assertion or the time is up (for lazily driven timelines). */
export async function eventually<T>(fn: () => Promise<T>, ms = 5000, every = 100): Promise<T> {
  const t0 = Date.now()
  for (;;) {
    try {
      return await fn()
    } catch (err) {
      if (Date.now() - t0 > ms) throw err
      await new Promise((r) => setTimeout(r, every))
    }
  }
}

/**
 * An in-memory Postgres (pg-mem) pool for the db-*.test.ts suites, shaped like node-postgres's Pool. pg-mem's AST
 * coverage check is off: it rejects `create table if not exists` on an existing table, which real Postgres accepts.
 */
export async function pgMemPool(): Promise<import('../api/_lib/db/pool.js').DbPool> {
  const { newDb } = await import('pg-mem')
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as import('../api/_lib/db/pool.js').DbPool
}
