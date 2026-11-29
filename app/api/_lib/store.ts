import { isDeployed, upstashConfig } from './config.js'
import { ApiError, bytesToHex } from './util.js'

/** Per-chip replay keys: last counter used by an action, by a Check, and when that Check happened (ms). */
export interface TapKeys {
  act: string
  chk: string
  chkAt: string
}
export type ClaimResult = 'ok' | 'replay' | 'expired'

/** The replay keys of a chip (by chip_hash). Used by processTap and by the simulator, which continues above them. */
export const counterKeys = (chipHash: Uint8Array): TapKeys => {
  const h = bytesToHex(chipHash)
  return { act: `ctr:${h}`, chk: `chk:${h}`, chkAt: `chkat:${h}` }
}

export interface Store {
  kind: 'memory' | 'upstash'
  get<T>(key: string): Promise<T | null>
  set(key: string, value: unknown, ttlSec?: number): Promise<void>
  /** Set only if absent; true when this call wrote it. Atomic. */
  setNX(key: string, value: unknown, ttlSec: number): Promise<boolean>
  /** Increment a counter that expires ttlSec after its first increment. Atomic. */
  incr(key: string, ttlSec: number): Promise<number>
  /**
   * Atomically consume a chip counter (see claimRule). Separate read-then-write calls would let two
   * concurrent requests with the same tap URL both pass.
   */
  claimTap(k: TapKeys, counter: number, isAction: boolean, nowMs: number, handoffMs: number): Promise<ClaimResult>
  /** Delete a key (no error when it is absent). */
  del(key: string): Promise<void>
  /**
   * Compare-and-set: write `next` (with ttlSec) only if the key currently holds `expected` (null: the key is absent).
   * Compared as the stored JSON text, which is what set() wrote for that value. Atomic. true when this call wrote it.
   */
  cas(key: string, expected: unknown, next: unknown, ttlSec: number): Promise<boolean>
  /** Prepend `value` to the list at `key`, keep the newest `max` entries, and (ttlSec > 0) expire the list ttlSec after this push. Atomic. */
  lpush(key: string, value: unknown, max: number, ttlSec: number): Promise<void>
  /** The newest `count` entries of the list at `key`, newest first ([] when absent). */
  lrange<T>(key: string, count: number): Promise<T[]>
}

/**
 * The replay rule, shared by both stores. A tap URL serves one Check and after it at most one action;
 * that hand-off action must come within handoffMs of the Check. A counter never seen by a Check has no
 * time limit here (the attestation's slot age still limits it on-chain).
 */
export function claimRule(
  s: { act: number; chk: number; chkAt: number },
  c: number,
  isAction: boolean,
  now: number,
  handoffMs: number,
): { result: ClaimResult; next?: { act: number; chk: number; chkAt: number } } {
  if (!isAction) {
    if (c <= Math.max(s.act, s.chk)) return { result: 'replay' }
    return { result: 'ok', next: { act: s.act, chk: c, chkAt: now } }
  }
  if (c <= s.act || c < s.chk) return { result: 'replay' }
  if (c === s.chk && now - s.chkAt > handoffMs) return { result: 'expired' }
  return { result: 'ok', next: { act: c, chk: Math.max(s.chk, c), chkAt: s.chkAt } }
}

type Entry = { v: string; exp?: number }

class MemoryStore implements Store {
  kind = 'memory' as const
  private m: Map<string, Entry>
  constructor() {
    const g = globalThis as unknown as { __halisiMem?: Map<string, Entry> }
    this.m = g.__halisiMem ??= new Map()
  }
  private read<T>(key: string): T | null {
    const e = this.m.get(key)
    if (!e) return null
    if (e.exp && e.exp < Date.now()) {
      this.m.delete(key)
      return null
    }
    return JSON.parse(e.v) as T
  }
  private write(key: string, value: unknown, ttlSec?: number): void {
    this.m.set(key, { v: JSON.stringify(value), exp: ttlSec ? Date.now() + ttlSec * 1000 : undefined })
  }
  // The methods below never await between their read and write, so they are atomic in this process.
  async get<T>(key: string): Promise<T | null> {
    return this.read<T>(key)
  }
  async set(key: string, value: unknown, ttlSec?: number): Promise<void> {
    this.write(key, value, ttlSec)
  }
  async setNX(key: string, value: unknown, ttlSec: number): Promise<boolean> {
    if (this.read(key) !== null) return false
    this.write(key, value, ttlSec)
    return true
  }
  async incr(key: string, ttlSec: number): Promise<number> {
    const e = this.m.get(key)
    const live = e && !(e.exp && e.exp < Date.now())
    const n = (live ? (JSON.parse(e.v) as number) : 0) + 1
    this.m.set(key, { v: JSON.stringify(n), exp: live ? e.exp : Date.now() + ttlSec * 1000 })
    return n
  }
  async claimTap(k: TapKeys, counter: number, isAction: boolean, nowMs: number, handoffMs: number): Promise<ClaimResult> {
    const s = { act: this.read<number>(k.act) ?? -1, chk: this.read<number>(k.chk) ?? -1, chkAt: this.read<number>(k.chkAt) ?? 0 }
    const r = claimRule(s, counter, isAction, nowMs, handoffMs)
    if (r.next) {
      this.write(k.act, r.next.act)
      this.write(k.chk, r.next.chk)
      this.write(k.chkAt, r.next.chkAt)
    }
    return r.result
  }
  async del(key: string): Promise<void> {
    this.m.delete(key)
  }
  async cas(key: string, expected: unknown, next: unknown, ttlSec: number): Promise<boolean> {
    const cur = this.read<unknown>(key)
    const same = expected === null ? cur === null : cur !== null && JSON.stringify(cur) === JSON.stringify(expected)
    if (!same) return false
    this.write(key, next, ttlSec)
    return true
  }
  async lpush(key: string, value: unknown, max: number, ttlSec: number): Promise<void> {
    const list = this.read<unknown[]>(key) ?? []
    const e = this.m.get(key)
    const next = [value, ...list].slice(0, Math.max(1, max))
    this.m.set(key, { v: JSON.stringify(next), exp: ttlSec > 0 ? Date.now() + ttlSec * 1000 : e?.exp })
  }
  async lrange<T>(key: string, count: number): Promise<T[]> {
    return ((this.read<T[]>(key) ?? []) as T[]).slice(0, Math.max(0, count))
  }
}

// Same rule as claimRule, run inside Redis so that it is atomic across serverless instances.
const CLAIM_LUA = `
local act = tonumber(redis.call('GET', KEYS[1]) or '-1')
local chk = tonumber(redis.call('GET', KEYS[2]) or '-1')
local c = tonumber(ARGV[1])
local now = tonumber(ARGV[3])
if ARGV[2] == '0' then
  if c <= math.max(act, chk) then return 'replay' end
  redis.call('SET', KEYS[2], ARGV[1])
  redis.call('SET', KEYS[3], ARGV[3])
  return 'ok'
end
if c <= act or c < chk then return 'replay' end
if c == chk then
  local at = tonumber(redis.call('GET', KEYS[3]) or '0')
  if now - at > tonumber(ARGV[4]) then return 'expired' end
end
redis.call('SET', KEYS[1], ARGV[1])
if c > chk then redis.call('SET', KEYS[2], ARGV[1]) end
return 'ok'
`
// Compare-and-set on the stored JSON text. ARGV[1] '' means "absent" (JSON text is never empty).
const CAS_LUA = `
local cur = redis.call('GET', KEYS[1])
if (cur == false and ARGV[1] == '') or cur == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  return 1
end
return 0
`
const LPUSH_LUA = `
redis.call('LPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], 0, tonumber(ARGV[2]) - 1)
if tonumber(ARGV[3]) > 0 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
return 1
`
const INCR_LUA = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n
`

class UpstashStore implements Store {
  kind = 'upstash' as const
  constructor(private url: string, private token: string) {}
  private async cmd(args: (string | number)[]): Promise<unknown> {
    const r = await fetch(this.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args.map(String)),
      signal: AbortSignal.timeout(8000),
    })
    const j = (await r.json()) as { result?: unknown; error?: string }
    if (!r.ok || j.error) throw new Error(`upstash: ${j.error ?? r.status}`)
    return j.result
  }
  async get<T>(key: string): Promise<T | null> {
    const r = await this.cmd(['GET', key])
    return typeof r === 'string' ? (JSON.parse(r) as T) : null
  }
  async set(key: string, value: unknown, ttlSec?: number): Promise<void> {
    await this.cmd(ttlSec ? ['SET', key, JSON.stringify(value), 'EX', ttlSec] : ['SET', key, JSON.stringify(value)])
  }
  async setNX(key: string, value: unknown, ttlSec: number): Promise<boolean> {
    return (await this.cmd(['SET', key, JSON.stringify(value), 'NX', 'EX', ttlSec])) === 'OK'
  }
  async incr(key: string, ttlSec: number): Promise<number> {
    return Number(await this.cmd(['EVAL', INCR_LUA, 1, key, ttlSec]))
  }
  async claimTap(k: TapKeys, counter: number, isAction: boolean, nowMs: number, handoffMs: number): Promise<ClaimResult> {
    const r = await this.cmd(['EVAL', CLAIM_LUA, 3, k.act, k.chk, k.chkAt, counter, isAction ? 1 : 0, nowMs, handoffMs])
    if (r === 'ok' || r === 'replay' || r === 'expired') return r
    throw new Error(`upstash: unexpected claim result ${String(r)}`)
  }
  async del(key: string): Promise<void> {
    await this.cmd(['DEL', key])
  }
  async cas(key: string, expected: unknown, next: unknown, ttlSec: number): Promise<boolean> {
    const exp = expected === null ? '' : JSON.stringify(expected)
    return Number(await this.cmd(['EVAL', CAS_LUA, 1, key, exp, JSON.stringify(next), Math.max(1, Math.ceil(ttlSec))])) === 1
  }
  async lpush(key: string, value: unknown, max: number, ttlSec: number): Promise<void> {
    await this.cmd(['EVAL', LPUSH_LUA, 1, key, JSON.stringify(value), Math.max(1, max), Math.max(0, Math.ceil(ttlSec))])
  }
  async lrange<T>(key: string, count: number): Promise<T[]> {
    if (count <= 0) return []
    const r = await this.cmd(['LRANGE', key, 0, count - 1])
    return Array.isArray(r) ? r.map((x) => JSON.parse(String(x)) as T) : []
  }
}

/** Upstash when configured. A deployment refuses to run on per-instance memory (no shared replay protection). */
export function getStore(): Store {
  const u = upstashConfig()
  if (u) return new UpstashStore(u.url, u.token)
  if (isDeployed()) throw new ApiError(503, 'STORE_REQUIRED', 'Server is not configured: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are required')
  return new MemoryStore()
}

/** Store kind for /api/health without throwing. */
export const storeKind = (): 'memory' | 'upstash' => (upstashConfig() ? 'upstash' : 'memory')
