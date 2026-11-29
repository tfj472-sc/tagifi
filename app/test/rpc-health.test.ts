// The server's own Solana RPC (SOLANA_RPC_URL): the setting as pasted (whitespace, quotes), a deployment that fails
// closed without it (no silent fallback to the browser Worker or 127.0.0.1), failures described by short codes only
// (never the URL, which holds the Helius key), /api/health probing it with getSlot like it probes Postgres, and a tap
// refused during an outage before it is claimed. Against a stubbed fetch: no real RPC is called.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { callHandler } from './_support.js'

delete process.env.HALISI_OFFLINE
for (const k of [
  'SOLANA_RPC_URL', 'VITE_RPC_URL', 'VERCEL', 'NODE_ENV', 'HALISI_ENABLE_SIM', 'PAYMENTS_MPESA', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
  'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'POSTGRES_URL', 'POSTGRES_CA_PEM',
])
  delete process.env[k]
process.env.HALISI_PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
const { base58Encode } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const { rpcSetting, rpcUrl, configProblems } = await import('../api/_lib/config.js')
const { currentSlot, getAccountData, rpcCall, programId, RpcError } = await import('../api/_lib/chain.js')
const { resetRpcHealthForTests, RPC_PING_TIMEOUT_MS } = await import('../api/_lib/rpc-health.js')
const { processTap } = await import('../api/_lib/tap.js')
const { mintChip, nextTap } = await import('../api/_lib/sim.js')
const { default: health } = await import('../api/health.js')

/** A Helius-like URL with a key in it: no answer, message or log may ever contain it. */
const KEY = 's3cret-helius-key'
const RPC = `https://devnet.helius-rpc.example/?api-key=${KEY}`
const leaks = (text: string) => text.includes(KEY) || text.includes('helius-rpc.example')

type Mode = 'ok' | 'refused' | 'http403' | 'hang'
let mode: Mode = 'ok'
const calls: Array<{ url: string; method: string }> = []
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const { method } = JSON.parse(String(init?.body)) as { method: string }
  calls.push({ url: String(url), method })
  // undici's shape: TypeError('fetch failed') whose cause is the system error (its message names the host)
  if (mode === 'refused') throw new TypeError('fetch failed', { cause: Object.assign(new Error(`connect ECONNREFUSED ${String(url)}`), { code: 'ECONNREFUSED' }) })
  if (mode === 'hang')
    return new Promise<Response>((_, reject) => {
      const alive = setInterval(() => {}, 1000) // AbortSignal.timeout's timer alone does not keep the test process running
      init?.signal?.addEventListener('abort', () => {
        clearInterval(alive)
        reject(init.signal!.reason)
      })
    })
  if (mode === 'http403') return json(403, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'origin not allowed' } })
  if (method === 'getSlot') return json(200, { jsonrpc: '2.0', id: 1, result: 4242 })
  if (method === 'getAccountInfo') return json(200, { jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: null } })
  throw new Error(`unexpected RPC method ${method}`)
}) as typeof fetch

/** Temporarily set (or with undefined, delete) environment variables. */
async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}
const code = (c: string) => (e: { code?: string; message?: string }) => e.code === c && !leaks(String(e.message))

test('the server RPC setting: SOLANA_RPC_URL as pasted (whitespace, quotes); locally VITE_RPC_URL, then the local validator', async () => {
  assert.deepEqual(rpcSetting(), { url: 'http://127.0.0.1:8899' })
  await withEnv({ VITE_RPC_URL: 'http://127.0.0.1:9999' }, () => assert.equal(rpcUrl(), 'http://127.0.0.1:9999'))
  for (const pasted of [RPC, `  ${RPC}\n`, `"${RPC}"`, `'${RPC}'`, ` "${RPC} " `])
    await withEnv({ SOLANA_RPC_URL: pasted, VITE_RPC_URL: 'http://127.0.0.1:9999' }, () => assert.equal(rpcUrl(), RPC, JSON.stringify(pasted)))
})

test('common pastes are repaired without echoing the value: NAME= prefix, missing https://, a bare Helius key', async () => {
  const uuid = '0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123'
  const cases: Array<[string, string, RegExp]> = [
    [`SOLANA_RPC_URL=${RPC}`, RPC, /NAME= prefix/],
    [`SOLANA_RPC_URL="${RPC}"`, RPC, /NAME= prefix/],
    [`devnet.helius-rpc.example/?api-key=${KEY}`, RPC, /no scheme/],
    [uuid, `https://devnet.helius-rpc.com/?api-key=${uuid}`, /bare Helius API key/],
  ]
  for (const [pasted, url, why] of cases) {
    for (const deployed of [false, true]) {
      await withEnv({ SOLANA_RPC_URL: pasted, VERCEL: deployed ? '1' : undefined }, () => {
        const s = rpcSetting()
        assert.equal(s.url, url, pasted)
        assert.match(String(s.warning), why)
        assert.ok(!String(s.warning).includes(KEY) && !String(s.warning).includes(uuid), 'the warning never holds the value')
        assert.ok(!configProblems().some((p) => /RPC/.test(p)))
      })
    }
  }
  await withEnv({ SOLANA_RPC_URL: uuid, VITE_SOLANA_CLUSTER: 'mainnet-beta' }, () => assert.equal(rpcSetting().url, `https://mainnet.helius-rpc.com/?api-key=${uuid}`))
})

test('a devnet deployment with an unusable SOLANA_RPC_URL falls back to the public devnet RPC and warns; mainnet fails closed', async () => {
  for (const bad of [undefined, `wss://devnet.helius-rpc.example/?api-key=${KEY}`, `"${RPC}`, KEY, 'http://127.0.0.1:8899']) {
    await withEnv({ VERCEL: '1', SOLANA_RPC_URL: bad, VITE_RPC_URL: 'https://tagifi-rpc.example.workers.dev' }, async () => {
      const s = rpcSetting()
      assert.equal(s.url, 'https://api.devnet.solana.com', String(bad))
      assert.match(String(s.warning), /using the public devnet RPC/)
      assert.ok(!String(s.warning).includes(KEY))
      assert.ok(!configProblems().some((p) => /RPC/.test(p)))
      mode = 'ok'
      assert.equal(await currentSlot(), 4242)
      assert.equal(calls.at(-1)?.url, 'https://api.devnet.solana.com', 'never the browser Worker')
    })
    await withEnv({ VERCEL: '1', SOLANA_RPC_URL: bad, VITE_SOLANA_CLUSTER: 'mainnet-beta' }, async () => {
      assert.ok(rpcSetting().problem, String(bad))
      await assert.rejects(currentSlot(), code('MISCONFIGURED'))
    })
  }
})

test('a SOLANA_RPC_URL that is not an http(s) URL is named in problems and refused with 503 MISCONFIGURED, never echoed', async () => {
  for (const bad of [`wss://devnet.helius-rpc.example/?api-key=${KEY}`, `"${RPC}`, KEY]) {
    await withEnv({ SOLANA_RPC_URL: bad }, async () => {
      const s = rpcSetting()
      assert.match(String(s.problem), /^SOLANA_RPC_URL is not (a valid|an http\(s\)) URL$/, bad)
      assert.ok(configProblems().includes(String(s.problem)))
      assert.throws(() => rpcUrl(), (e: { status?: number; code?: string; message: string }) => e.status === 503 && e.code === 'MISCONFIGURED' && !e.message.includes(KEY))
      const n = calls.length
      await assert.rejects(currentSlot(), code('MISCONFIGURED'))
      assert.equal(calls.length, n, 'no request with a bad setting')
    })
  }
  assert.ok(!configProblems().some((p) => /RPC/.test(p)), 'the local default has no RPC problem')
})

test('a mainnet deployment needs SOLANA_RPC_URL: no fallback to the browser Worker (VITE_RPC_URL) or to 127.0.0.1', async () => {
  await withEnv({ VERCEL: '1', VITE_SOLANA_CLUSTER: 'mainnet-beta', VITE_RPC_URL: 'https://tagifi-rpc.example.workers.dev' }, async () => {
    assert.match(String(rpcSetting().problem), /^SOLANA_RPC_URL missing/)
    assert.ok(configProblems().some((p) => /^SOLANA_RPC_URL missing/.test(p)))
    const n = calls.length
    await assert.rejects(currentSlot(), code('MISCONFIGURED'))
    await assert.rejects(getAccountData(programId()), code('MISCONFIGURED'))
    assert.equal(calls.length, n, 'the Worker is never asked')
  })
  for (const local of ['http://127.0.0.1:8899', 'http://localhost:8899', 'http://[::1]:8899'])
    await withEnv({ VERCEL: '1', VITE_SOLANA_CLUSTER: 'mainnet-beta', SOLANA_RPC_URL: local }, () => assert.match(String(rpcSetting().problem), /points to localhost/, local))
  await withEnv({ NODE_ENV: 'production', SOLANA_RPC_URL: RPC }, () => {
    assert.deepEqual(rpcSetting(), { url: RPC })
    assert.ok(!configProblems().some((p) => /RPC/.test(p)))
  })
})

test('RPC failures carry short codes only: ECONNREFUSED, HTTP_403, TIMEOUT; never the URL', async () => {
  await withEnv({ SOLANA_RPC_URL: RPC }, async () => {
    mode = 'refused'
    await assert.rejects(currentSlot(), (e: unknown) => e instanceof RpcError && e.status === 503 && e.code === 'RPC_UNAVAILABLE' && e.detail === 'ECONNREFUSED' && !leaks(e.message))
    mode = 'http403'
    await assert.rejects(currentSlot(), (e: unknown) => e instanceof RpcError && e.code === 'RPC_ERROR' && e.detail === 'HTTP_403' && !leaks(e.message))
    mode = 'hang'
    await assert.rejects(rpcCall('getSlot', [], { timeoutMs: 50 }), (e: unknown) => e instanceof RpcError && e.code === 'RPC_UNAVAILABLE' && e.detail === 'TIMEOUT')
    mode = 'ok'
    assert.equal(await currentSlot(), 4242)
    assert.equal(calls.at(-1)?.url, RPC)
  })
})

test('/api/health probes the server RPC: ok with latency; an outage is a code and a problem (never the URL), cached briefly', async () => {
  await withEnv({ SOLANA_RPC_URL: RPC }, async () => {
    resetRpcHealthForTests()
    mode = 'ok'
    const ok = await callHandler(health, { url: '/api/health' })
    const r = ok.json.rpc as { ok: boolean; latencyMs: number; code?: string }
    assert.deepEqual([ok.status, r.ok, typeof r.latencyMs, r.code], [200, true, 'number', undefined])
    assert.ok(!(ok.json.problems as string[]).some((p) => /RPC/.test(p)))
    assert.equal(calls.filter((c) => c.method === 'getSlot').at(-1)?.url, RPC)

    resetRpcHealthForTests()
    mode = 'refused'
    const down = await callHandler(health, { url: '/api/health' })
    assert.equal(down.status, 200)
    assert.deepEqual(down.json.rpc, { ok: false, code: 'RPC_UNAVAILABLE', detail: 'ECONNREFUSED' })
    assert.ok((down.json.problems as string[]).includes('Solana RPC (SOLANA_RPC_URL) is not usable (RPC_UNAVAILABLE ECONNREFUSED)'))
    assert.ok(!leaks(down.text) && !down.text.includes('connect ECONNREFUSED'))
    const n = calls.length
    await callHandler(health, { url: '/api/health' })
    assert.equal(calls.length, n, 'cached per instance')

    resetRpcHealthForTests()
    mode = 'http403' // e.g. the Worker's URL put here: it refuses requests without an Origin
    assert.deepEqual((await callHandler(health, { url: '/api/health' })).json.rpc, { ok: false, code: 'RPC_ERROR', detail: 'HTTP_403' })

    resetRpcHealthForTests()
    mode = 'hang'
    const t0 = Date.now()
    const slow = await callHandler(health, { url: '/api/health' })
    assert.deepEqual(slow.json.rpc, { ok: false, code: 'RPC_UNAVAILABLE', detail: 'TIMEOUT' })
    assert.ok(Date.now() - t0 < RPC_PING_TIMEOUT_MS + 1500, 'the probe has its own short limit')
    mode = 'ok'
  })
  resetRpcHealthForTests()
  await withEnv({ VERCEL: '1', VITE_SOLANA_CLUSTER: 'mainnet-beta' }, async () => {
    const n = calls.length
    const h = await callHandler(health, { url: '/api/health' })
    assert.deepEqual(h.json.rpc, { ok: false, code: 'MISCONFIGURED' })
    assert.ok((h.json.problems as string[]).some((p) => /^SOLANA_RPC_URL missing/.test(p)))
    assert.ok(!(h.json.problems as string[]).some((p) => /^Solana RPC/.test(p)), 'named once, by the setting')
    assert.equal(calls.length, n)
  })
  // devnet: the public RPC stands in, and health says so in warnings (never the bad value)
  resetRpcHealthForTests()
  await withEnv({ VERCEL: '1', SOLANA_RPC_URL: KEY }, async () => {
    mode = 'ok'
    const h = await callHandler(health, { url: '/api/health' })
    assert.equal((h.json.rpc as { ok: boolean }).ok, true)
    assert.ok((h.json.warnings as string[]).some((w) => /^SOLANA_RPC_URL is not a valid URL: using the public devnet RPC/.test(w)))
    assert.ok(!JSON.stringify(h.json).includes(KEY))
    assert.equal(calls.at(-1)?.url, 'https://api.devnet.solana.com')
  })
  await withEnv({ HALISI_OFFLINE: '1' }, async () => assert.deepEqual((await callHandler(health, { url: '/api/health' })).json.rpc, { ok: true, offline: true }))
})

test('a tap during an RPC outage is refused before it is claimed: the same link checks fine once the RPC is back', async () => {
  await withEnv({ SOLANA_RPC_URL: RPC }, async () => {
    const chip = await mintChip('rpc outage')
    mode = 'refused'
    const { url } = await nextTap(chip.uid) // the simulator itself does not need the chain
    await assert.rejects(processTap({ url, action: 'Check' }), code('RPC_UNAVAILABLE'))
    mode = 'ok'
    const r = await processTap({ url, action: 'Check' })
    assert.deepEqual([r.virtual, r.secure, r.exists, typeof r.attestation.signature], [true, true, false, 'string'])
  })
})
