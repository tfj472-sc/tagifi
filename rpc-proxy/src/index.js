/**
 * TagiFi Solana RPC proxy (Cloudflare Worker). The browser talks to this Worker; only the Worker knows the Helius
 * API key (secret HELIUS_API_KEY), so the key never reaches a bundle or a user's devtools.
 *
 * - HTTP: JSON-RPC POST only (single or batch), methods limited to METHODS, body <= MAX_BODY bytes.
 * - WebSocket: upgraded requests are passed through to Helius (subscriptions used by @solana/web3.js).
 * - Browsers: only origins listed in CORS_ALLOW_ORIGINS (comma separated) may call it; requests without an Origin
 *   header (curl, servers) are refused unless ALLOW_NO_ORIGIN = "1".
 *
 * Vars (wrangler.toml): HELIUS_NETWORK ("devnet" | "mainnet"), CORS_ALLOW_ORIGINS, ALLOW_NO_ORIGIN.
 * Secret: HELIUS_API_KEY (set in the Cloudflare dashboard or with `wrangler secret put HELIUS_API_KEY`).
 */

const MAX_BODY = 256 * 1024

// Read and send methods the app and @solana/web3.js / Anchor use. Anything else (e.g. airdrops, admin or
// expensive history scans) is refused, so a leaked proxy URL cannot burn the Helius credit on arbitrary calls.
const METHODS = new Set([
  'getAccountInfo',
  'getBalance',
  'getBlockHeight',
  'getEpochInfo',
  'getFeeForMessage',
  'getGenesisHash',
  'getHealth',
  'getLatestBlockhash',
  'getMinimumBalanceForRentExemption',
  'getMultipleAccounts',
  'getParsedAccountInfo',
  'getProgramAccounts',
  'getRecentPrioritizationFees',
  'getSignatureStatuses',
  'getSlot',
  'getTokenAccountBalance',
  'getTokenAccountsByOwner',
  'getTransaction',
  'getVersion',
  'isBlockhashValid',
  'sendTransaction',
  'simulateTransaction',
])

const upstreamHost = (env) => (env.HELIUS_NETWORK === 'mainnet' ? 'mainnet.helius-rpc.com' : 'devnet.helius-rpc.com')

function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin')
  if (!origin) return env.ALLOW_NO_ORIGIN === '1' ? '' : null
  const list = (env.CORS_ALLOW_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)
  return list.includes(origin) ? origin : null
}

function corsHeaders(origin) {
  const h = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, solana-client',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
  if (origin) h['Access-Control-Allow-Origin'] = origin
  return h
}

const json = (status, body, origin) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff', ...corsHeaders(origin) },
  })

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

export default {
  async fetch(request, env) {
    if (!env.HELIUS_API_KEY) return json(503, rpcError(null, -32000, 'proxy not configured'), null)
    const origin = allowedOrigin(request, env)
    if (origin === null) return json(403, rpcError(null, -32000, 'origin not allowed'), null)

    // WebSocket subscriptions: pass the upgrade through to Helius with the key added server-side.
    if ((request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
      const url = `https://${upstreamHost(env)}/?api-key=${encodeURIComponent(env.HELIUS_API_KEY)}`
      return fetch(url, request)
    }

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(origin) })
    if (request.method !== 'POST') return json(405, rpcError(null, -32600, 'use POST'), origin)

    const len = Number(request.headers.get('Content-Length') || '0')
    if (len > MAX_BODY) return json(413, rpcError(null, -32600, 'request too large'), origin)
    const text = await request.text()
    if (text.length > MAX_BODY) return json(413, rpcError(null, -32600, 'request too large'), origin)

    let body
    try {
      body = JSON.parse(text)
    } catch {
      return json(400, rpcError(null, -32700, 'parse error'), origin)
    }
    const calls = Array.isArray(body) ? body : [body]
    if (calls.length === 0 || calls.length > 20) return json(400, rpcError(null, -32600, 'batch of 1..20 calls'), origin)
    for (const c of calls) {
      if (!c || typeof c !== 'object' || typeof c.method !== 'string' || !METHODS.has(c.method))
        return json(403, rpcError(c && c.id, -32601, `method not allowed: ${c && typeof c.method === 'string' ? c.method.slice(0, 60) : '?'}`), origin)
    }

    const upstream = await fetch(`https://${upstreamHost(env)}/?api-key=${encodeURIComponent(env.HELIUS_API_KEY)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: text,
    })
    // Pass the JSON-RPC response through (never the upstream URL or headers that could reveal the key).
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff', ...corsHeaders(origin) },
    })
  },
}
