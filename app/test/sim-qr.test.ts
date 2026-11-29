// The virtual chip as an auto-refreshing QR code (demos without NFC stickers): POST /api/sim?op=qr gives the chip's
// next tap URL to show as a QR, GET /api/sim?op=qr-status says when the QR on screen was scanned, so the seller's
// screen can switch to a new one. The scanned URL is an ordinary chip URL: the tap page verifies it like a real tap.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { callHandler } from './_support.js'

process.env.HALISI_OFFLINE = '1'
process.env.HALISI_PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'POSTGRES_URL', 'POSTGRES_CA_PEM', 'HALISI_ENABLE_SIM', 'VERCEL', 'NODE_ENV']) delete process.env[k]
const { base58Encode } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const { mintChip, nextTap, QR_REFRESH_MS, QR_STATUS_POLL_MS } = await import('../api/_lib/sim.js')
const { itemPda } = await import('../api/_lib/chain.js')
const { default: simHandler } = await import('../api/sim.js')
const { default: tapHandler } = await import('../api/tap.js')
const { Keypair } = await import('@solana/web3.js')

type Qr = { url: string; picc: string; cmac: string; counter: number; uid: string; issuedAt: number; refreshMs: number; statusPollMs: number }
type QrStatus = { uid: string; counter: number; consumed: boolean; superseded: boolean; lastUsed: number | null; lastIssued: number | null }
const qr = (body: unknown, ip?: string) => callHandler(simHandler, { url: '/api/sim?op=qr', body, ip })
const status = (uid: string, counter: number | string, ip?: string) => callHandler(simHandler, { url: `/api/sim?op=qr-status&uid=${uid}&counter=${counter}`, ip })
/** What the phone does after the camera opened the QR: the tap page verifies the URL (a Check). */
const scan = (url: string, o: { action?: string; actor?: string } = {}) => callHandler(tapHandler, { url: '/api/tap', body: { url, action: o.action ?? 'Check', actor: o.actor } })
const wallet = () => Keypair.generate().publicKey.toBase58()

test('a QR is the chip\'s next tap URL; scanning it is an ordinary tap; qr-status turns consumed, and the next QR is a new counter', async () => {
  const chip = await mintChip('QR chip')
  const item = itemPda(Buffer.from(chip.chipHash, 'hex')).toBase58()
  const r = await qr({ uid: chip.uid, item })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const a = r.json as unknown as Qr
  assert.match(a.url, /\/t\?picc=[0-9A-F]{32}&cmac=[0-9A-F]{16}$/i)
  assert.deepEqual([a.uid, a.refreshMs, a.statusPollMs, a.refreshMs], [chip.uid, QR_REFRESH_MS, QR_STATUS_POLL_MS, 20_000])
  assert.ok(Math.abs(a.issuedAt - Date.now()) < 5000)

  let s = (await status(chip.uid, a.counter)).json as unknown as QrStatus
  assert.deepEqual([s.consumed, s.superseded, s.lastUsed, s.lastIssued], [false, false, null, a.counter])

  // the buyer scans it: the tap page sends the same URL as a Check
  const t = await scan(a.url)
  assert.equal(t.status, 200, JSON.stringify(t.json))
  assert.deepEqual([t.json.counter, t.json.item, t.json.virtual], [a.counter, item, true])
  s = (await status(chip.uid, a.counter)).json as unknown as QrStatus
  assert.deepEqual([s.consumed, s.lastUsed], [true, a.counter])
  assert.equal((await scan(a.url)).json.code, 'REPLAY', 'a scanned QR cannot be scanned again')

  // the screen shows the next QR at once; the first scan's hand-off (one action within 2 minutes) still works
  const b = (await qr({ uid: chip.uid, item })).json as unknown as Qr
  assert.ok(b.counter > a.counter)
  assert.equal(((await status(chip.uid, a.counter)).json as unknown as QrStatus).superseded, true)
  assert.equal(((await status(chip.uid, b.counter)).json as unknown as QrStatus).consumed, false)
  const transfer = await scan(a.url, { action: 'Transfer', actor: wallet() })
  assert.equal(transfer.status, 200, `the hand-off action with the scanned URL: ${JSON.stringify(transfer.json)}`)

  // a later scan makes every earlier QR consumed
  assert.equal((await scan(b.url)).status, 200)
  const stale = (await qr({ uid: chip.uid })).json as unknown as Qr
  assert.equal(((await status(chip.uid, a.counter)).json as unknown as QrStatus).consumed, true)
  assert.equal(((await status(chip.uid, stale.counter)).json as unknown as QrStatus).consumed, false)
})

test('an older QR nobody scanned stays usable until a later tap of the chip is used (like a chip URL)', async () => {
  const chip = await mintChip('QR older')
  const a = (await qr({ uid: chip.uid })).json as unknown as Qr
  const b = (await qr({ uid: chip.uid })).json as unknown as Qr
  assert.equal(b.counter, a.counter + 1)
  assert.equal((await scan(a.url)).status, 200)
  assert.equal(((await status(chip.uid, b.counter)).json as unknown as QrStatus).consumed, false)
  assert.equal((await scan(b.url)).status, 200)
  // the chip's other way of getting a tap (the virtual chip picker) continues above the QRs
  assert.ok((await nextTap(chip.uid)).counter > b.counter)
})

test('QR inputs: virtual chips only, the given item must match, a valid counter; simulator only', async () => {
  const chip = await mintChip('QR input')
  assert.equal((await qr({ uid: chip.uid, item: itemPda(nacl.randomBytes(32)).toBase58() })).json.code, 'ITEM_MISMATCH')
  assert.equal((await qr({ uid: chip.uid, item: 'nope' })).json.code, 'BAD_PUBKEY')
  assert.equal((await qr({ uid: chip.uid, item: '' })).json.code, 'BAD_PUBKEY')
  assert.equal((await qr({})).json.code, 'NO_UID')
  assert.equal((await qr({ uid: '04' + chip.uid.slice(2) })).json.code, 'NOT_VIRTUAL')
  assert.equal((await qr({ uid: 'fe00' })).json.code, 'BAD_HEX')
  assert.equal((await status('04' + chip.uid.slice(2), 1)).json.code, 'NOT_VIRTUAL')
  for (const c of ['0', '-1', 'abc', '1.5', '99999999', '']) assert.equal((await status(chip.uid, c)).json.code, 'BAD_REQUEST', c)
  assert.equal((await callHandler(simHandler, { url: `/api/sim?op=qr-status&counter=1` })).json.code, 'NO_UID')
  assert.equal((await callHandler(simHandler, { url: `/api/sim?op=qr-status&uid=${chip.uid}&counter=1`, method: 'POST', body: {} })).json.code, 'METHOD')
  process.env.HALISI_ENABLE_SIM = '0'
  try {
    assert.deepEqual([(await qr({ uid: chip.uid })).status, (await qr({ uid: chip.uid })).json.code], [403, 'SIM_DISABLED'])
    assert.equal((await status(chip.uid, 1)).json.code, 'SIM_DISABLED')
  } finally {
    delete process.env.HALISI_ENABLE_SIM
  }
})

test('QR rate limits suit a 20 s refresh and a 2.5 s status poll: 30 QRs and 120 status checks per minute per IP', async () => {
  const chip = await mintChip('QR limits')
  const ip = '10.77.0.1'
  for (let i = 0; i < 30; i++) assert.equal((await qr({ uid: chip.uid }, ip)).status, 200)
  assert.equal((await qr({ uid: chip.uid }, ip)).json.code, 'RATE_LIMITED')
  assert.equal((await qr({ uid: chip.uid }, '10.77.0.2')).status, 200, 'another IP is not affected')
  for (let i = 0; i < 120; i++) assert.equal((await status(chip.uid, 1, ip)).status, 200)
  assert.equal((await status(chip.uid, 1, ip)).json.code, 'RATE_LIMITED')
  // one screen for an hour: 3 QRs and 24 polls a minute stay well inside
  assert.ok(60_000 / QR_REFRESH_MS <= 30 / 4 && 60_000 / QR_STATUS_POLL_MS <= 120 / 4)
})
