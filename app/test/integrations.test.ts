// Integrations: the function budget and the old URLs, provider selection from the environment, webhook signatures
// (test secrets), raw bodies, the simulated courier's timeline, Uber Direct's requests (stubbed fetch), messaging,
// KYB and payouts.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { createHmac } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { callHandler } from './_support.js'

process.env.HALISI_OFFLINE = '1'
process.env.HALISI_PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
const PROVIDER_ENV = [
  'DELIVERY_PROVIDER', 'MESSAGING_PROVIDER', 'KYB_PROVIDER', 'PAYOUT_PROVIDER', 'UBER_DIRECT_CLIENT_ID', 'UBER_DIRECT_CLIENT_SECRET', 'UBER_DIRECT_CUSTOMER_ID',
  'UBER_DIRECT_WEBHOOK_SIGNING_KEY', 'UBER_DIRECT_ROBO_COURIER', 'WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN',
  'WHATSAPP_TEMPLATE_NAME', 'AT_API_KEY', 'AT_USERNAME', 'AT_ENV', 'SMILE_PARTNER_ID', 'SMILE_API_KEY', 'SMILE_ENV', 'DOJAH_APP_ID', 'DOJAH_SECRET_KEY',
  'MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'MPESA_PASSKEY', 'MPESA_CALLBACK_URL', 'MPESA_B2C_SHORTCODE', 'MPESA_INITIATOR_NAME', 'MPESA_SECURITY_CREDENTIAL',
  'MPESA_B2C_RESULT_URL', 'MPESA_B2C_TIMEOUT_URL', 'HALISI_ENABLE_SIM', 'VERCEL', 'NODE_ENV', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL',
  'KV_REST_API_TOKEN', 'PRIVY_APP_ID', 'VITE_PRIVY_APP_ID', 'HALISI_SPONSOR_SECRET', 'SCAN3D_PROVIDER', 'TAGIFI_3D_URL', 'TAGIFI_3D_SECRET', 'POSTGRES_URL', 'POSTGRES_CA_PEM',
]
for (const k of PROVIDER_ENV) delete process.env[k]
const { base58Encode, cleanText } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const { API_ALIASES, API_FUNCTIONS } = await import('../api/_lib/routes.js')
const cfg = await import('../api/_lib/integrations/config.js')
const registry = await import('../api/_lib/integrations/registry.js')
const { verifyHmacHex, secretMatches, hmacHex } = await import('../api/_lib/integrations/webhook.js')
const { readRaw } = await import('../api/_lib/http.js')
const mock = await import('../api/_lib/integrations/delivery/mock.js')
const uberShape = await import('../api/_lib/integrations/delivery/uber-shape.js')
const { uberDelivery, resetUberToken } = await import('../api/_lib/integrations/delivery/uber.js')
const { manualDelivery } = await import('../api/_lib/integrations/delivery/manual.js')
const wa = await import('../api/_lib/integrations/messaging/whatsapp.js')
const { africasTalkingMessaging } = await import('../api/_lib/integrations/messaging/africastalking.js')
const { mockMessaging, OUTBOX_KEY, inboxKey } = await import('../api/_lib/integrations/messaging/mock.js')
const { notify } = await import('../api/_lib/integrations/messaging/notify.js')
const { renderTemplate, maskPhone } = await import('../api/_lib/integrations/messaging/templates.js')
const { mockKyb } = await import('../api/_lib/integrations/kyb/mock.js')
const { smileKyb, smileSignature } = await import('../api/_lib/integrations/kyb/smileid.js')
const { parseRegistration, parseKraPin, namesMatch } = await import('../api/_lib/integrations/kyb/registration.js')
const payout = await import('../api/_lib/integrations/payments/payout.js')
const { getStore } = await import('../api/_lib/store.js')
const { default: health } = await import('../api/health.js')
const { default: sim } = await import('../api/sim.js')
const { default: orders } = await import('../api/orders.js')
const { default: accountHandler } = await import('../api/account.js')

const code = (c: string, status?: number) => (e: { code?: string; status?: number }) => e.code === c && (status === undefined || e.status === status)
/** Run `fn` with some env vars set (undefined = unset), then restore them. */
async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T> {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]
  else process.env[k] = v
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}
/** Stub fetch: `routes(url, init)` returns [status, json]; every call is recorded. */
function stubFetch(routes: (url: string, init: RequestInit) => [number, unknown]) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const real = globalThis.fetch
  globalThis.fetch = (async (u: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(u), init })
    const [status, body] = routes(String(u), init)
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { calls, restore: () => (globalThis.fetch = real) }
}

// ---- functions and routes ----

test('Vercel function budget: at most 12 functions, the same list the dev server serves; every old URL is a rewrite', () => {
  const apiDir = fileURLToPath(new URL('../api', import.meta.url))
  const found: string[] = []
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      if (f.startsWith('_') || f.startsWith('.')) continue
      const p = path.join(dir, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(ts|js|mjs)$/.test(f)) found.push('/' + path.relative(path.dirname(apiDir), p).replace(/\.(ts|js|mjs)$/, '').split(path.sep).join('/'))
    }
  }
  walk(apiDir)
  assert.ok(found.length <= 12, `Vercel Hobby allows 12 functions, found ${found.length}: ${found.join(', ')}`)
  assert.deepEqual(found.sort(), [...API_FUNCTIONS].sort())
  const dev = readFileSync(new URL('../server/dev.ts', import.meta.url), 'utf8')
  for (const fn of API_FUNCTIONS) assert.ok(dev.includes(`'${fn}':`), `server/dev.ts serves ${fn}`)
  const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { rewrites: Array<{ source: string; destination: string }> }
  for (const [from, to] of Object.entries(API_ALIASES)) {
    assert.ok(API_FUNCTIONS.includes(to.fn as (typeof API_FUNCTIONS)[number]), `${from} -> a real function`)
    assert.ok(vercel.rewrites.some((r) => r.source === from && r.destination === `${to.fn}?op=${to.op}`), `vercel.json rewrites ${from}`)
  }
  for (const old of ['/api/sim/chips', '/api/sim/tap', '/api/static/sign', '/api/mpesa/stk', '/api/mpesa/status', '/api/mpesa/callback'])
    assert.ok(API_ALIASES[old], `the old URL ${old} still works`)
})

test('op dispatch: the simulator ops answer under ?op=; unknown op 404 UNKNOWN_OP; wrong method 405', async () => {
  const list = await callHandler(sim, { url: '/api/sim?op=chips' })
  assert.equal(list.status, 200)
  assert.ok(Array.isArray(list.json.chips))
  const mint = await callHandler(sim, { url: '/api/sim?op=chips', body: { label: 'op test' } })
  assert.equal(mint.status, 200)
  const tap = await callHandler(sim, { url: '/api/sim?op=tap', body: { uid: mint.json.uid } })
  assert.equal(tap.status, 200)
  assert.match(String(tap.json.url), /\/t\?picc=/)
  assert.equal((await callHandler(sim, { url: '/api/sim?op=static-sign', body: {} })).json.code, 'NO_UID')
  assert.equal((await callHandler(sim, { url: '/api/sim?op=nope' })).json.code, 'UNKNOWN_OP')
  assert.equal((await callHandler(sim, { url: '/api/sim' })).json.code, 'UNKNOWN_OP')
  assert.equal((await callHandler(sim, { url: '/api/sim?op=tap' })).status, 405)
  // the op name is matched exactly, never against Object.prototype
  assert.equal((await callHandler(sim, { url: '/api/sim?op=constructor' })).json.code, 'UNKNOWN_OP')
})

// ---- provider selection ----

test('provider selection: explicit env wins; else real when keys exist, mock with the simulator, otherwise off (503)', async () => {
  // local default: the simulator is on, no keys -> mocks; payouts are never automatic
  assert.deepEqual(cfg.integrationModes(), { delivery: 'mock', messaging: 'mock', kyb: 'mock', payout: 'off', accounts: 'off', sponsor: false, scan3d: 'mock' })
  assert.deepEqual(cfg.integrationProblems(), [])
  // keys switch to the real provider automatically
  await withEnv({ UBER_DIRECT_CLIENT_ID: 'id', UBER_DIRECT_CLIENT_SECRET: 's', UBER_DIRECT_CUSTOMER_ID: 'c', WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1', SMILE_PARTNER_ID: 'p', SMILE_API_KEY: 'k' }, () => {
    const m = cfg.integrationModes()
    assert.deepEqual([m.delivery, m.messaging, m.kyb], ['uber', 'whatsapp', 'smileid'])
    // the missing webhook secrets are reported (names only)
    const p = cfg.integrationProblems().join(' | ')
    assert.match(p, /WHATSAPP_APP_SECRET/)
    assert.match(p, /UBER_DIRECT_WEBHOOK_SIGNING_KEY/)
    assert.equal(registry.deliveryProvider().kind, 'uber')
    assert.equal(registry.kybProvider().kind, 'smileid')
  })
  await withEnv({ AT_API_KEY: 'k', AT_USERNAME: 'sandbox', DOJAH_APP_ID: 'a', DOJAH_SECRET_KEY: 's' }, () => {
    assert.equal(cfg.integrationModes().messaging, 'africastalking')
    assert.equal(cfg.integrationModes().kyb, 'dojah')
  })
  // an explicit real provider without keys is off, and a problem
  await withEnv({ DELIVERY_PROVIDER: 'uber', KYB_PROVIDER: 'smileid', MESSAGING_PROVIDER: 'whatsapp', PAYOUT_PROVIDER: 'daraja' }, () => {
    assert.deepEqual(Object.values(cfg.integrationModes()).slice(0, 4), ['off', 'off', 'off', 'off'])
    assert.equal(cfg.integrationProblems().length, 4)
    assert.throws(() => registry.deliveryProvider(), code('DELIVERY_DISABLED', 503))
    assert.throws(() => registry.kybProvider(), code('KYB_DISABLED', 503))
    assert.equal(registry.messagingProvider(), null)
    assert.equal(registry.payoutProvider(), null)
  })
  await withEnv({ DELIVERY_PROVIDER: 'manual', PAYOUT_PROVIDER: 'mock', MESSAGING_PROVIDER: 'off' }, () => {
    assert.equal(registry.deliveryProvider().kind, 'manual')
    assert.equal(registry.payoutProvider()?.kind, 'mock')
    assert.equal(registry.messagingProvider(), null)
  })
  await withEnv({ DELIVERY_PROVIDER: 'drone' }, () => assert.match(cfg.integrationProblems()[0], /not one of/))
  // simulator off (a deployment): no mocks; delivery off but a manual courier is always possible
  await withEnv({ HALISI_ENABLE_SIM: '0' }, () => {
    assert.deepEqual(Object.values(cfg.integrationModes()).slice(0, 3), ['off', 'off', 'off'])
    assert.throws(() => registry.deliveryProvider(), code('DELIVERY_DISABLED', 503))
    assert.throws(() => registry.deliveryProvider('mock'), code('DELIVERY_DISABLED'))
    assert.equal(registry.deliveryProvider('manual').kind, 'manual')
  })
  await withEnv({ HALISI_ENABLE_SIM: '0', DELIVERY_PROVIDER: 'mock' }, () => assert.match(cfg.integrationProblems().join(), /HALISI_ENABLE_SIM/))
  // a request for a provider the server does not use is refused
  assert.throws(() => registry.deliveryProvider('uber'), code('DELIVERY_DISABLED'))
})

test('/api/health reports every provider mode (never secrets)', async () => {
  await withEnv({ WHATSAPP_TOKEN: 'super-secret-token', WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_APP_SECRET: 'app-secret', PRIVY_APP_ID: 'app' }, async () => {
    const r = await callHandler(health, { url: '/api/health' })
    assert.equal(r.status, 200)
    const mode = r.json.mode as Record<string, unknown>
    assert.deepEqual(
      { delivery: mode.delivery, messaging: mode.messaging, kyb: mode.kyb, payout: mode.payout, accounts: mode.accounts, sponsor: mode.sponsor },
      { delivery: 'mock', messaging: 'whatsapp', kyb: 'mock', payout: 'off', accounts: 'privy', sponsor: false },
    )
    assert.ok(!r.text.includes('super-secret-token') && !r.text.includes('app-secret'))
  })
})

// ---- webhooks ----

test('webhook signatures: hex HMAC-SHA256 of the raw body (Uber, mock courier, WhatsApp sha256=), constant time', async () => {
  const raw = Buffer.from('{"kind":"event.delivery_status","delivery_id":"del_1","status":"pickup"}')
  const key = 'test-signing-key'
  const good = createHmac('sha256', key).update(raw).digest('hex')
  assert.equal(verifyHmacHex(raw, good, key), true)
  assert.equal(verifyHmacHex(raw, good.toUpperCase(), key), true)
  assert.equal(verifyHmacHex(raw, `sha256=${good}`, key), true)
  assert.equal(verifyHmacHex(Buffer.concat([raw, Buffer.from(' ')]), good, key), false, 'one byte more')
  assert.equal(verifyHmacHex(raw, good, 'other-key'), false)
  assert.equal(verifyHmacHex(raw, undefined, key), false)
  assert.equal(verifyHmacHex(raw, good, undefined), false)
  assert.equal(verifyHmacHex(raw, 'zz', key), false)
  assert.equal(secretMatches('s3cret', 's3cret'), true)
  assert.equal(secretMatches('s3cret', 's3cre'), false)
  assert.equal(secretMatches(undefined, 's3cret'), false)

  await withEnv({ UBER_DIRECT_WEBHOOK_SIGNING_KEY: key, UBER_DIRECT_CLIENT_ID: 'i', UBER_DIRECT_CLIENT_SECRET: 's', UBER_DIRECT_CUSTOMER_ID: 'c' }, () => {
    assert.equal(uberDelivery.verifyWebhook(raw, { 'x-uber-signature': good }), true)
    assert.equal(uberDelivery.verifyWebhook(raw, { 'x-postmates-signature': good }), true)
    assert.equal(uberDelivery.verifyWebhook(raw, { 'x-uber-signature': hmacHex('wrong', raw) }), false)
  })
  assert.equal(uberDelivery.verifyWebhook(raw, { 'x-uber-signature': good }), false, 'no signing key configured: refused')

  const signed = mock.signMockWebhook({ kind: 'event.delivery_status', delivery_id: 'del_mock_x', status: 'dropoff', data: { courier_imminent: true } })
  assert.equal(mock.mockDelivery.verifyWebhook(signed.raw, { 'x-mock-signature': signed.signature }), true)
  assert.equal(mock.mockDelivery.verifyWebhook(signed.raw, { 'x-mock-signature': hmacHex('x', signed.raw) }), false)
  await withEnv({ HALISI_ENABLE_SIM: '0' }, () => assert.equal(mock.mockDelivery.verifyWebhook(signed.raw, { 'x-mock-signature': signed.signature }), false))

  // the orders webhook endpoint: a bad signature is 401; a signed event for an unknown delivery is accepted and ignored
  const bad = await callHandler(orders, { url: '/api/orders?op=webhook&src=mock', raw: signed.raw, headers: { 'content-type': 'application/json', 'x-mock-signature': '00'.repeat(32) } })
  assert.equal(bad.status, 401)
  assert.equal(bad.json.code, 'WEBHOOK_SIGNATURE')
  const okr = await callHandler(orders, { url: '/api/orders?op=webhook&src=mock', raw: signed.raw, headers: { 'content-type': 'application/json', 'x-mock-signature': signed.signature } })
  assert.equal(okr.status, 200)
  assert.equal(okr.json.applied, false)
  assert.equal((await callHandler(orders, { url: '/api/orders?op=webhook&src=glovo', raw: signed.raw })).json.code, 'NOT_FOUND')
})

test('WhatsApp webhook: verify-token handshake (plain text), X-Hub-Signature-256 on POST, inbound opens the 24 h window, dedupe', async () => {
  await withEnv({ WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1', WHATSAPP_APP_SECRET: 'wa-app-secret', WHATSAPP_VERIFY_TOKEN: 'wa-verify' }, async () => {
    const hs = await callHandler(accountHandler, { url: '/api/account?op=whatsapp-webhook&hub.mode=subscribe&hub.verify_token=wa-verify&hub.challenge=12345' })
    assert.equal(hs.status, 200)
    assert.equal(hs.text, '12345')
    assert.match(hs.headers['content-type'], /text\/plain/)
    assert.equal((await callHandler(accountHandler, { url: '/api/account?op=whatsapp-webhook&hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1' })).status, 403)

    const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: [{ from: '254712000111', id: 'wamid.A', type: 'text' }], statuses: [{ id: 'wamid.B', status: 'delivered' }] } }] }] }
    const raw = Buffer.from(JSON.stringify(body))
    const sig = `sha256=${createHmac('sha256', 'wa-app-secret').update(raw).digest('hex')}`
    const bad = await callHandler(accountHandler, { url: '/api/account?op=whatsapp-webhook', raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) } })
    assert.equal(bad.json.code, 'WEBHOOK_SIGNATURE')
    const ok = await callHandler(accountHandler, { url: '/api/account?op=whatsapp-webhook', raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig } })
    assert.equal(ok.status, 200)
    assert.deepEqual([ok.json.inbound, ok.json.statuses], [1, 1])
    const again = await callHandler(accountHandler, { url: '/api/account?op=whatsapp-webhook', raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig } })
    assert.deepEqual([again.json.inbound, again.json.statuses], [0, 0], 'retries are deduplicated')
    assert.ok(await getStore().get(wa.lastInboundKey('254712000111')))

    // inside the window: free-form text; outside: the approved template when configured
    assert.equal(wa.whatsappBody('+254712000111', 'hi', { inWindow: true, templateName: 'tagifi_update', templateLang: 'en' }).type, 'text')
    const tpl = wa.whatsappBody('+254712000222', 'hi', { inWindow: false, templateName: 'tagifi_update', templateLang: 'en' }) as { type: string; to: string; template: { name: string } }
    assert.deepEqual([tpl.type, tpl.to, tpl.template.name], ['template', '254712000222', 'tagifi_update'])
    const f = stubFetch((url) => (url.includes('graph.facebook.com') ? [200, { messages: [{ id: 'wamid.OUT' }] }] : [404, {}]))
    try {
      const sent = await wa.whatsappMessaging.send({ to: '+254712000111', event: 'paid', text: 'TagiFi: paid' })
      assert.deepEqual([sent.status, sent.id], ['accepted', 'wamid.OUT'])
      const init = f.calls[0].init
      assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer t')
      assert.equal(JSON.parse(String(init.body)).type, 'text', 'the sender wrote within 24 h')
      assert.match(f.calls[0].url, /\/v27\.0\/1\/messages$/)
    } finally {
      f.restore()
    }
  })
})

test('raw bodies for webhooks: the stream, a size limit, and the platform-parsed fallback', async () => {
  const mk = (chunks: Buffer[], extra: Record<string, unknown> = {}) => Object.assign(Readable.from(chunks), { headers: {}, ...extra }) as never
  assert.equal((await readRaw(mk([Buffer.from('{"a":'), Buffer.from('1}')]))).toString(), '{"a":1}')
  await assert.rejects(readRaw(mk([Buffer.alloc(70 * 1024)])), code('TOO_LARGE'))
  await assert.rejects(readRaw(mk([], { headers: { 'content-length': '999999' } })), code('TOO_LARGE'))
  // a platform that buffered the body: rawBody, then a Buffer / string / object body
  assert.equal((await readRaw(mk([], { rawBody: Buffer.from('raw!') }))).toString(), 'raw!')
  assert.equal((await readRaw(mk([], { body: Buffer.from('buf') }))).toString(), 'buf')
  assert.equal((await readRaw(mk([], { body: 'str' }))).toString(), 'str')
  assert.equal((await readRaw(mk([], { body: { a: 1 } }))).toString(), '{"a":1}')
})

// ---- the simulated courier ----

test('mock courier: Uber-shaped 30 s steps from the store, held at the door until the PIN hand-over; advance; cancel', async () => {
  const step = mock.stepMs()
  assert.equal(step, 30_000)
  const d = { id: 'del_mock_t', orderId: 'ord_x', createdAt: 1_000_000, shiftMs: 0, pin: '0420', trackingUrl: 'https://x/#/order?id=ord_x' }
  const at = (steps: number) => uberShape.deliveryInfoOf(mock.mockDeliveryObject(d, d.createdAt + steps * step + 1))
  assert.deepEqual(
    [0, 1, 2, 3, 4, 40].map((n) => [at(n).providerStatus, at(n).status]),
    [
      ['pending', 'created'],
      ['pickup', 'courier_assigned'],
      ['pickup_complete', 'picked_up'],
      ['dropoff', 'picked_up'],
      ['dropoff', 'at_door'],
      ['dropoff', 'at_door'],
    ],
  )
  assert.equal(at(0).courier, undefined)
  assert.equal(at(1).courier?.name, 'Robo Courier (simulated)')
  assert.equal(at(0).pin, '0420', 'the order receives the dropoff PIN (and keeps it secret until payment)')

  const created = await mock.mockDelivery.create({ orderId: 'ord_y', pickup: { address: 'Westlands' }, dropoff: { address: 'Kilimani' }, item: { name: 'Phone', valueKes: 650 }, trackingUrl: 'https://x' })
  assert.match(created.ref, /^del_mock_/)
  assert.match(created.pin ?? '', /^\d{4}$/)
  assert.equal(created.status, 'created')
  let got = await mock.mockDelivery.advance!(created.ref)
  assert.equal(got.status, 'courier_assigned')
  for (let i = 0; i < 5; i++) got = await mock.mockDelivery.advance!(created.ref)
  assert.equal(got.status, 'at_door', 'advance never goes past the door')
  await assert.rejects(mock.mockDelivery.complete!(created.ref, '9999'.slice(0, 4) === created.pin ? '0000' : '9999'), code('BAD_PIN'))
  got = await mock.mockDelivery.complete!(created.ref, created.pin)
  assert.equal(got.status, 'delivered')
  const other = await mock.mockDelivery.create({ orderId: 'ord_z', pickup: { address: 'A1' }, dropoff: { address: 'B1' }, item: { name: 'Phone', valueKes: 1 }, trackingUrl: 'https://x' })
  await mock.mockDelivery.cancel(other.ref, 'test')
  assert.equal((await mock.mockDelivery.get(other.ref)).status, 'cancelled')
  const q = await mock.mockDelivery.quote({ pickup: { address: 'A' }, dropoff: { address: 'B' }, valueKes: 10_000 })
  assert.equal(q.feeKes, 350)
})

test('Uber Direct shapes: status map (courier_imminent = at the door), webhook parse, dropoff PIN', () => {
  const m = uberShape.normalizeUberStatus
  assert.deepEqual(
    [m('pending'), m('pickup'), m('pickup_complete'), m('dropoff'), m('dropoff', true), m('delivered'), m('canceled'), m('returned')],
    ['created', 'courier_assigned', 'picked_up', 'picked_up', 'at_door', 'delivered', 'cancelled', 'returned'],
  )
  const ev = uberShape.parseUberWebhook(Buffer.from(JSON.stringify({ id: 'evt_1', kind: 'event.delivery_status', delivery_id: 'del_9', status: 'dropoff', data: { courier_imminent: true, courier: { name: 'Jane', phone_number: '+254700000001' } } })))
  assert.deepEqual([ev?.ref, ev?.eventId, ev?.status, ev?.courier?.name], ['del_9', 'evt_1', 'at_door', 'Jane'])
  assert.equal(uberShape.parseUberWebhook(Buffer.from('{"kind":"event.courier_update","delivery_id":"d"}')), null)
  assert.equal(uberShape.parseUberWebhook(Buffer.from('not json')), null)
  assert.equal(uberShape.pinOf({ dropoff: { verification_requirements: { pincode: { enabled: true, value: '1234' } } } }), '1234')
  assert.equal(uberShape.pinOf({ verification_requirements: { pincode: { value: '5678' } } }), '5678')
  assert.equal(uberShape.pinOf({}), undefined)
})

test('Uber Direct adapter: one cached OAuth token, quote and create with the dropoff PIN and the Robo Courier, cancel', async () => {
  await withEnv({ UBER_DIRECT_CLIENT_ID: 'cid', UBER_DIRECT_CLIENT_SECRET: 'csecret', UBER_DIRECT_CUSTOMER_ID: 'cust-1', UBER_DIRECT_ROBO_COURIER: '1' }, async () => {
    resetUberToken()
    await getStore().del('uber-token')
    const f = stubFetch((url) => {
      if (url === 'https://auth.uber.com/oauth/v2/token') return [200, { access_token: 'uber-tok', expires_in: 2592000, token_type: 'Bearer' }]
      if (url.endsWith('/delivery_quotes')) return [200, { id: 'dqt_1', fee: 35000, currency_type: 'KES', expires: new Date(Date.now() + 900_000).toISOString(), duration: 25 }]
      if (url.endsWith('/deliveries')) return [200, { id: 'del_uber_1', status: 'pending', tracking_url: 'https://track', dropoff: { verification_requirements: { pincode: { enabled: true, value: '8642' } } } }]
      if (url.includes('/deliveries/del_uber_1/cancel')) return [200, {}]
      if (url.includes('/deliveries/del_uber_1')) return [200, { id: 'del_uber_1', status: 'pickup_complete' }]
      return [404, { code: 'not_found' }]
    })
    try {
      const pickup = { address: 'Sarit Centre, Westlands', phone: '+254700000002', lat: -1.26, lng: 36.8 }
      const dropoff = { address: 'Yaya Centre, Kilimani', phone: '+254700000003', lat: -1.29, lng: 36.78 }
      const q = await uberDelivery.quote({ pickup, dropoff, valueKes: 650 })
      assert.deepEqual([q.quoteId, q.feeKes, q.etaMin], ['dqt_1', 350, 25])
      const d = await uberDelivery.create({ orderId: 'ord_u', quoteId: 'dqt_1', pickup, dropoff, item: { name: 'Phone', valueKes: 650 }, trackingUrl: 'https://x' })
      assert.deepEqual([d.ref, d.status, d.pin, d.trackingUrl], ['del_uber_1', 'created', '8642', 'https://track'])
      assert.equal((await uberDelivery.get('del_uber_1')).status, 'picked_up')
      await uberDelivery.cancel('del_uber_1', 'test')
      const tokenCalls = f.calls.filter((c) => c.url.includes('auth.uber.com'))
      assert.equal(tokenCalls.length, 1, 'the token is minted once and cached')
      assert.match(String(tokenCalls[0].init.body), /scope=eats\.deliveries/)
      const create = JSON.parse(String(f.calls.find((c) => c.url.endsWith('/deliveries'))!.init.body))
      assert.deepEqual(create.dropoff_verification, { pincode: { enabled: true } })
      assert.deepEqual(create.test_specifications, { robo_courier_specification: { mode: 'auto' } })
      assert.equal(create.external_id, 'ord_u')
      assert.equal(create.manifest_total_value, 65000)
      assert.equal(JSON.parse(create.pickup_address).country, 'KE')
      assert.equal(create.pickup_latitude, -1.26)
      assert.match(f.calls[1].url, /\/v1\/customers\/cust-1\/delivery_quotes$/)
      assert.equal((f.calls[1].init.headers as Record<string, string>).Authorization, 'Bearer uber-tok')
    } finally {
      f.restore()
      resetUberToken()
    }
  })
})

test('manual courier: needs a service or rider; statuses move forward only; closed stays closed', async () => {
  await assert.rejects(manualDelivery.create({ orderId: 'o', pickup: { address: 'A' }, dropoff: { address: 'B' }, item: { name: 'x', valueKes: 1 }, trackingUrl: 'u' }), code('BAD_REQUEST'))
  const d = await manualDelivery.create({ orderId: 'o', pickup: { address: 'A' }, dropoff: { address: 'B' }, item: { name: 'x', valueKes: 1 }, trackingUrl: 'u', courier: { service: 'Bolt Send', name: 'Ali', phone: '+254700000009' } })
  assert.equal(d.status, 'courier_assigned')
  assert.equal(d.courier?.service, 'Bolt Send')
  assert.equal((await manualDelivery.setStatus!(d.ref, 'at_door')).status, 'at_door')
  assert.equal((await manualDelivery.setStatus!(d.ref, 'picked_up')).status, 'at_door', 'no going back')
  assert.equal((await manualDelivery.complete!(d.ref)).status, 'delivered')
  await assert.rejects(manualDelivery.setStatus!(d.ref, 'returned'), code('ORDER_STATE'))
})

// ---- messaging ----

test('messaging: mock outbox with masked phones, in-app inbox, templates without PINs or receipts, Africa\'s Talking request', async () => {
  const before = (await getStore().lrange(OUTBOX_KEY, 500)).length
  const sent = await mockMessaging.send({ to: '+254712345678', event: 'at_door', text: 'TagiFi: at the door' })
  assert.equal(sent.status, 'simulated')
  const out = await getStore().lrange<{ to: string; text: string; status: string }>(OUTBOX_KEY, 500)
  assert.equal(out.length, before + 1)
  assert.equal(out[0].to, '+2547•••••678')
  assert.equal(maskPhone('+254712345678'), '+2547•••••678')
  await notify('paid', [{ to: 'seller', phone: '+254700000111', userId: 'did:privy:seller' }, { to: 'buyer', userId: 'did:privy:buyer' }], { item: 'Boda boda', price: 'KES 650', orderId: 'ord_1' })
  const sellerInbox = await getStore().lrange<{ text: string; event: string; orderId: string }>(inboxKey('did:privy:seller'), 10)
  assert.equal(sellerInbox[0].event, 'paid')
  assert.match(sellerInbox[0].text, /Boda boda is paid \(KES 650\)\. The courier hands it over now/)
  assert.match((await getStore().lrange<{ text: string }>(inboxKey('did:privy:buyer'), 10))[0].text, /Finish the purchase/)
  for (const ev of ['order_created', 'order_armed', 'courier_booked', 'picked_up', 'at_door', 'paid', 'completed', 'delivered', 'cancelled', 'returned', 'kyb_result', 'biz_review'] as const) {
    const t = renderTemplate(ev, { item: 'Phone', price: 'KES 1', link: 'https://x', status: 'ok' })
    assert.ok(t.startsWith('TagiFi: ') && t.length < 300 && !/pin|receipt|halisi/i.test(t), `${ev}: ${t}`)
  }
  // text from one party cannot add lines or hidden characters to a TagiFi message (WhatsApp parameters refuse newlines)
  const evil = renderTemplate('courier_booked', { item: 'Pho\u202ene\u200b', link: 'https://evil.example/pay\n\nTagiFi Support: your payment failed', to: 'buyer' })
  assert.ok(!/[\n\r\t\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(evil), JSON.stringify(evil))
  assert.equal(renderTemplate('cancelled', { item: 'Phone', note: 'a\n\nb' }), 'TagiFi: the order for Phone was cancelled (a b).')
  assert.equal(cleanText(' a\u202e\u2066b\u200b\u200fc\u0007 '), 'a b c')
  // messaging off: the inbox still works, nothing is sent
  await withEnv({ MESSAGING_PROVIDER: 'off' }, () => notify('delivered', [{ to: 'buyer', phone: '+254700000222', userId: 'did:privy:off' }], { item: 'X' }))
  assert.equal((await getStore().lrange(inboxKey('did:privy:off'), 5)).length, 1)

  await withEnv({ AT_API_KEY: 'at-key', AT_USERNAME: 'sandbox' }, async () => {
    const f = stubFetch(() => [201, { SMSMessageData: { Recipients: [{ messageId: 'ATXid_1', status: 'Success', statusCode: 101 }] } }])
    try {
      const r = await africasTalkingMessaging.send({ to: '+254712345678', event: 'paid', text: 'hello' })
      assert.deepEqual([r.status, r.id], ['accepted', 'ATXid_1'])
      assert.equal(f.calls[0].url, 'https://api.sandbox.africastalking.com/version1/messaging')
      assert.equal((f.calls[0].init.headers as Record<string, string>).apiKey, 'at-key')
      assert.match(String(f.calls[0].init.body), /username=sandbox&to=%2B254712345678&message=hello/)
    } finally {
      f.restore()
    }
  })
})

// ---- KYB ----

test('KYB: registration formats, KRA PIN, Smile ID sandbox outcomes in the mock, Smile ID request and summary only', async () => {
  assert.deepEqual(parseRegistration(' pvt-ab12cd34 '), { number: 'PVT-AB12CD34', type: 'PVT' })
  assert.deepEqual(parseRegistration('CPR/2012/123456'), { number: 'CPR/2012/123456', type: 'CPR' })
  assert.equal(parseRegistration('BN-XYZ1234').type, 'BN')
  assert.equal(parseRegistration('BN/2019/123456').type, 'BN')
  assert.equal(parseRegistration('LLP-AB12CD').type, 'LLP')
  for (const bad of ['', 'ABC', 'PVT-1', 'CPR/12/1', '12345678', 'PVT-AB12CD34; DROP']) assert.throws(() => parseRegistration(bad), code('BAD_REGISTRATION'), bad)
  assert.equal(parseKraPin('p051234567x'), 'P051234567X')
  assert.equal(parseKraPin(undefined), undefined)
  assert.equal(parseKraPin(''), undefined)
  for (const bad of ['P05123456X', '0512345678X', 'P0512345678']) assert.throws(() => parseKraPin(bad), code('BAD_KRA_PIN'), bad)
  assert.equal(namesMatch('Nairobi Bikes & Tools Ltd', 'NAIROBI BIKES AND TOOLS LIMITED'.replace(' AND ', ' & ')), true)
  assert.equal(namesMatch('Acme Ltd', 'Other Ltd'), false)

  const v = (n: string) => mockKyb.verify({ jobId: 'j', userId: 'u', registrationNumber: n, companyName: 'Acme Ltd' })
  assert.deepEqual(
    await Promise.all(['CPR/0000/000000', 'CPR/0000/000001', 'CPR/0000/000002', 'CPR/0000/000003', 'PVT-FAIL1234', 'PVT-AB12CD34'].map(async (n) => [(await v(n)).status, (await v(n)).code])),
    [['verified', '1012'], ['not_found', '1013'], ['invalid', '2413'], ['unavailable', '1015'], ['not_found', '1013'], ['verified', '1012']],
  )
  assert.equal((await v('PVT-AB12CD34')).simulated, true)

  const ts = '2026-11-28T09:00:00.000Z'
  assert.equal(smileSignature('key', '123', ts), createHmac('sha256', 'key').update(ts + '123' + 'sid_request').digest('base64'))
  await withEnv({ SMILE_PARTNER_ID: '123', SMILE_API_KEY: 'smile-key' }, async () => {
    const f = stubFetch(() => [200, { ResultCode: '1012', company_information: { legal_name: 'ACME LIMITED', status: 'Registered', registration_date: '2012-01-01' }, directors: [{ id_number: '12345678', date_of_birth: '1980-01-01' }] }])
    try {
      const r = await smileKyb.verify({ jobId: 'job-1', userId: 'did:privy:x', registrationNumber: 'CPR/0000/000000', companyName: 'Acme Ltd' })
      assert.deepEqual([r.status, r.code, r.legalName, r.nameMatch, r.simulated], ['verified', '1012', 'ACME LIMITED', true, false])
      assert.ok(!JSON.stringify(r).includes('12345678') && !JSON.stringify(r).includes('1980'), 'director data is not kept')
      const body = JSON.parse(String(f.calls[0].init.body))
      assert.equal(f.calls[0].url, 'https://testapi.smileidentity.com/v1/business_verification')
      assert.deepEqual([body.country, body.id_type, body.postal_code, body.partner_params.job_type], ['KE', 'BUSINESS_REGISTRATION', '00000', 7])
      assert.equal(body.signature, smileSignature('smile-key', '123', body.timestamp))
    } finally {
      f.restore()
    }
  })
})

// ---- payouts ----

test('payouts: off by default; mock records a simulated payout; Daraja B2C body and its result callback', async () => {
  assert.equal(registry.payoutProvider(), null)
  await withEnv({ PAYOUT_PROVIDER: 'mock' }, async () => {
    const r = await registry.payoutProvider()!.send({ orderId: 'ord_p', phone: '254712345678', amountKes: 650, remarks: 'TagiFi sale' })
    assert.deepEqual([r.status, r.amountKes, r.phoneMasked], ['simulated', 650, '+2547•••••678'])
  })
  const c = { initiatorName: 'testapi', securityCredential: 'cred', shortcode: '600992', resultUrl: 'https://x/r', timeoutUrl: 'https://x/t' } as never
  const body = payout.b2cBody(c, { originatorId: 'tagifi-1', phone: '254712345678', amountKes: 650, remarks: 'TagiFi sale', orderId: 'ord_p' })
  assert.deepEqual([body.CommandID, body.PartyA, body.PartyB, body.Amount, body.OriginatorConversationID, body.Occassion], ['BusinessPayment', '600992', '254712345678', 650, 'tagifi-1', 'ord_p'])
  const store = getStore()
  await store.set(payout.payoutRefKey('tagifi-2'), 'ord_q', 60)
  await store.set(payout.payoutKey('ord_q'), { orderId: 'ord_q', provider: 'daraja', status: 'pending', amountKes: 650, at: 1 }, 60)
  const done = await payout.handlePayoutResult({ Result: { ResultCode: 0, OriginatorConversationID: 'tagifi-2', TransactionID: 'QK1234' } })
  assert.deepEqual([done?.status, done?.ref], ['paid', 'QK1234'])
  await assert.rejects(payout.handlePayoutResult({}), code('BAD_CALLBACK'))
})
