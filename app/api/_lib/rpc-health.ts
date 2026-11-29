/**
 * The Solana RPC part of /api/health: whether this instance's own RPC (SOLANA_RPC_URL, config.ts rpcSetting) answers a
 * `getSlot` within 2.5 s. Every tap (Check, Register, Sell, Buy), listing check, photo upload and order sync reads the
 * chain through it, so a missing, malformed or unreachable setting shows here and in `problems`, not only as a 503 on
 * /api/tap. Cached per instance: 30 s when fine, 5 s after a failure.
 * Only short codes describe a failure: never the URL (it holds the Helius key), a host or a server message.
 */
import type { HealthResponse } from '../../shared/api-contract.js'
import { offlineMode, rpcSetting } from './config.js'
import { RpcError, rpcCall } from './chain.js'

export type RpcHealth = HealthResponse['rpc']

export const RPC_PING_TIMEOUT_MS = 2_500
export const RPC_HEALTH_CACHE_MS = 30_000
export const RPC_HEALTH_FAIL_CACHE_MS = 5_000

let cache: { url: string; at: number; ttl: number; v: RpcHealth } | undefined

export async function rpcHealth(): Promise<RpcHealth> {
  if (offlineMode()) return { ok: true, offline: true }
  const s = rpcSetting()
  if (s.problem !== undefined) return { ok: false, code: 'MISCONFIGURED' } // configProblems() names the setting
  if (cache && cache.url === s.url && Date.now() - cache.at < cache.ttl) return cache.v
  const v = await probe()
  cache = { url: s.url, at: Date.now(), ttl: v.ok ? RPC_HEALTH_CACHE_MS : RPC_HEALTH_FAIL_CACHE_MS, v }
  return v
}

async function probe(): Promise<RpcHealth> {
  const t0 = performance.now()
  try {
    const slot = await rpcCall<unknown>('getSlot', [{ commitment: 'finalized' }], { timeoutMs: RPC_PING_TIMEOUT_MS })
    const latencyMs = Math.round(performance.now() - t0)
    if (typeof slot !== 'number') return { ok: false, latencyMs, code: 'RPC_ERROR', detail: 'BAD_RESPONSE' }
    return { ok: true, latencyMs }
  } catch (err) {
    if (err instanceof RpcError) return { ok: false, code: err.code === 'RPC_ERROR' ? 'RPC_ERROR' : 'RPC_UNAVAILABLE', ...(err.detail ? { detail: err.detail } : {}) }
    return { ok: false, code: 'RPC_ERROR' }
  }
}

/** The `problems` line for a failed probe (a bad setting is already named by configProblems). */
export function rpcProblem(h: RpcHealth): string | undefined {
  if (h.ok || h.code === 'MISCONFIGURED') return undefined
  return `Solana RPC (SOLANA_RPC_URL) is not usable (${h.code ?? 'RPC_ERROR'}${h.detail ? ` ${h.detail}` : ''})`
}

/** Tests: forget the cached probe. */
export function resetRpcHealthForTests(): void {
  cache = undefined
}
