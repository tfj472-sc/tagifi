import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { Keypair } from '@solana/web3.js'

process.env.HALISI_OFFLINE = '1'
process.env.PAYMENTS_MPESA = '1' // M-Pesa (mock and Daraja) is covered here; it is off by default (test/wallet-orders.test.ts)
process.env.HALISI_PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
const kp = nacl.sign.keyPair()
const { base58Encode } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(kp.secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const { processTap, HANDOFF_MS } = await import('../api/_lib/tap.js')
const { paramsFromUrl } = await import('../api/_lib/chips/registry.js')
const { mintChip, nextTap, staticUrl } = await import('../api/_lib/sim.js')
const { startStk, checkStatus, normalizePhone, handleCallback, stkPushBody, timestamp, checkCallbackSecret } = await import('../api/_lib/mpesa.js')
const { decodeItem, decodeItemManual, decodeSale, programId, salePda, itemPda, setSaleSource } = await import('../api/_lib/chain.js')
const { saleOpenAt, saleExpired, windowOf, SALE_WINDOW_SECS, DELIVERY_WINDOW_SECS, MPESA_GRACE_SECS } = await import('../api/_lib/sale-window.js')
const { IDL_PROGRAM_ID } = await import('../api/_lib/program-id.js')
const { getStore, claimRule, counterKeys } = await import('../api/_lib/store.js')
const { sunKeys, staticSecret, simEnabled, configProblems, offlineMode } = await import('../api/_lib/config.js')
const { sha256, chipHashOf, hexToBytes, staticChipHashOf } = await import('../api/_lib/util.js')
const { PublicKey } = await import('@solana/web3.js')
const { randomBytes } = await import('node:crypto')
const { Readable } = await import('node:stream')
const code = (c: string) => (e: { code?: string }) => e.code === c

const wallet = Keypair.generate().publicKey.toBase58()

/** A fresh Buy tap by `buyer` on a new virtual chip, and the Sale PDA of that chip's item. */
async function buyTap(buyer = wallet) {
  const chip = await mintChip('buyer tap')
  const r = await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: buyer })
  return { sale: salePda(new PublicKey(r.item)).toBase58(), tap: r.attestation }
}

/** Run `fn` with Date.now shifted forward by `ms`. */
async function later<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const old = Date.now
  Date.now = () => old() + ms
  try {
    return await fn()
  } finally {
    Date.now = old
  }
}

/** Temporarily set (or with undefined, delete) environment variables. */
async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}

test('virtual chip: tap, replay, next tap', async () => {
  const chip = await mintChip('test')
  const t1 = await nextTap(chip.uid)
  const r = await processTap({ url: t1.url, action: 'Check' })
  assert.equal(r.virtual, true)
  assert.equal(r.secure, true)
  assert.equal(r.chipHash, chip.chipHash)
  const msg = Buffer.from(r.attestation.message, 'base64')
  assert.equal(msg.length, 116)
  assert.ok(nacl.sign.detached.verify(msg, Buffer.from(r.attestation.signature, 'base64'), kp.publicKey))
  await assert.rejects(processTap({ url: t1.url, action: 'Check' }), (e: { code: string }) => e.code === 'REPLAY')
  const t2 = await nextTap(chip.uid)
  const r2 = await processTap({ url: t2.url, action: 'Register', actor: wallet })
  assert.ok(r2.counter > r.counter)
  await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Transfer' }), (e: { code: string }) => e.code === 'NO_ACTOR')
})

test('static sticker: signature required, counter monotonic, insecure', async () => {
  const s = await staticUrl('04a1b2c3d4e5f6')
  const a = await processTap({ url: s.url, action: 'Check' })
  const b = await processTap({ url: s.url, action: 'Check' })
  assert.equal(a.secure, false)
  assert.equal(b.counter, a.counter + 1)
  await assert.rejects(processTap({ uid: '04a1b2c3d4e5f6', sig: 'AAAAAAAAAAAAAAAAAAAAAA', action: 'Check' }), (e: { code: string }) => e.code === 'BAD_SIG')
  assert.equal((await staticUrl('04:A1:B2:C3:D4:E5:F6')).uid, '04a1b2c3d4e5f6') // Web NFC serialNumber format
})

test('mock mpesa: pending then paid with verifiable attestation', async () => {
  const { sale, tap } = await buyTap()
  const { checkoutRequestId } = await startStk({ sale, buyer: wallet, phone: '0712345678', amountKes: 5000, tap })
  assert.equal((await checkStatus(checkoutRequestId)).status, 'pending')
  await later(9000, async () => {
    const s = await checkStatus(checkoutRequestId)
    assert.equal(s.status, 'paid')
    const m = Buffer.from(s.attestation!.message, 'base64')
    assert.equal(m.length, 119)
    assert.deepEqual(m.subarray(47, 79), sha256(Buffer.from(s.receipt!)))
    assert.equal(m.readBigUInt64LE(39), 5000n)
  })
  await assert.rejects(checkStatus(checkoutRequestId.slice(0, -2) + 'xx'), (e: { code: string }) => e.code === 'BAD_ID')
})

test('an STK push needs a fresh Buy tap by this buyer for this sale', async () => {
  const { sale, tap } = await buyTap()
  const req = { sale, buyer: wallet, phone: '0712345678', amountKes: 10 }
  await assert.rejects(startStk(req), code('NEED_TAP'))
  const other = Keypair.generate().publicKey.toBase58()
  await assert.rejects(startStk({ ...req, buyer: other, tap }), code('BAD_TAP')) // tap names another wallet
  await assert.rejects(startStk({ ...req, sale: Keypair.generate().publicKey.toBase58(), tap }), code('BAD_TAP')) // other item
  const forged = { ...tap, signature: Buffer.alloc(64, 1).toString('base64') }
  await assert.rejects(startStk({ ...req, tap: forged }), code('BAD_TAP'))
  const chip = await mintChip('check only')
  const check = await processTap({ url: (await nextTap(chip.uid)).url, action: 'Check', actor: wallet })
  await assert.rejects(startStk({ ...req, sale: salePda(new PublicKey(check.item)).toBase58(), tap: check.attestation }), code('BAD_TAP'))
  await later(400_000, () => assert.rejects(startStk({ ...req, tap }), code('TAP_EXPIRED'))) // > 900 slots
  assert.equal((await startStk({ ...req, tap })).mock, true)
})

test('phone normalisation', () => {
  assert.equal(normalizePhone('0712 345 678'), '254712345678')
  assert.equal(normalizePhone('+254112345678'), '254112345678')
  assert.throws(() => normalizePhone('12345'))
})

test('manual Item decode follows the spec layout', async () => {
  const { createHash } = await import('node:crypto')
  const str = (s: string) => Buffer.concat([Buffer.from(new Uint32Array([s.length]).buffer), Buffer.from(s)])
  const c = Buffer.alloc(4); c.writeUInt32LE(77)
  const data = Buffer.concat([
    createHash('sha256').update('account:Item').digest().subarray(0, 8),
    Buffer.alloc(32, 1), Buffer.alloc(32, 2), Buffer.alloc(32, 3), Buffer.from([1]),
    str('Phone'), str('phone'), Buffer.alloc(32), c, Buffer.from([2, 0, 0, 0]),
  ])
  const it = decodeItemManual(data)
  assert.equal(it.lastCounter, 77)
  assert.equal(it.stolen, true)
  assert.equal(it.transferCount, 2)
})

test('a tap URL serves one Check, then at most one action (iPhone hand-off); never more', async () => {
  const chip = await mintChip('handoff')
  const t = await nextTap(chip.uid)
  await processTap({ url: t.url, action: 'Check' })
  await assert.rejects(processTap({ url: t.url, action: 'Check' }), code('REPLAY'))
  const r = await processTap({ url: t.url, action: 'Register', actor: wallet })
  assert.equal(r.counter, t.counter)
  await assert.rejects(processTap({ url: t.url, action: 'Transfer', actor: wallet }), code('REPLAY'))
  await assert.rejects(processTap({ url: t.url, action: 'Check' }), code('REPLAY'))
  // an older URL is dead once a newer one was checked
  const t2 = await nextTap(chip.uid)
  const t3 = await nextTap(chip.uid)
  await processTap({ url: t3.url, action: 'Check' })
  await assert.rejects(processTap({ url: t2.url, action: 'Transfer', actor: wallet }), code('REPLAY'))
  await processTap({ url: t3.url, action: 'Transfer', actor: wallet })
  // the hand-off window is bounded: a checked URL left lying around cannot be used for an action later
  const t4 = await nextTap(chip.uid)
  await processTap({ url: t4.url, action: 'Check' })
  await later(HANDOFF_MS + 1000, () => assert.rejects(processTap({ url: t4.url, action: 'Buy', actor: wallet }), code('HANDOFF_EXPIRED')))
  // a URL nobody checked is still good for one action
  await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet })
})

test('concurrent requests with the same tap URL: exactly one attestation', async () => {
  const chip = await mintChip('race')
  const t = await nextTap(chip.uid)
  const rs = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => processTap({ url: t.url, action: 'Transfer', actor: i ? wallet : Keypair.generate().publicKey.toBase58() })))
  assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1)
  assert.ok(rs.every((r) => r.status === 'fulfilled' || (r.reason as { code: string }).code === 'REPLAY'))
})

test('claim rule: Check, hand-off action, expiry, replays', () => {
  const s0 = { act: -1, chk: -1, chkAt: 0 }
  assert.deepEqual(claimRule(s0, 5, false, 1000, 100).next, { act: -1, chk: 5, chkAt: 1000 })
  const s1 = { act: -1, chk: 5, chkAt: 1000 }
  assert.equal(claimRule(s1, 5, false, 1001, 100).result, 'replay')
  assert.equal(claimRule(s1, 4, true, 1001, 100).result, 'replay')
  assert.equal(claimRule(s1, 5, true, 1100, 100).result, 'ok')
  assert.equal(claimRule(s1, 5, true, 1101, 100).result, 'expired')
  assert.deepEqual(claimRule(s1, 6, true, 99999, 100).next, { act: 6, chk: 6, chkAt: 1000 })
  assert.equal(claimRule({ act: 6, chk: 6, chkAt: 1000 }, 6, true, 1001, 100).result, 'replay')
})

test('virtual chip taps continue above every counter seen, even without the minted record', async () => {
  const uid = 'fe' + randomBytes(6).toString('hex')
  assert.equal((await nextTap(uid)).counter, 1) // not minted on this instance: still works
  await getStore().set(counterKeys(chipHashOf(hexToBytes(uid))).act, 41)
  const t = await nextTap(uid)
  assert.equal(t.counter, 42)
  assert.equal((await processTap({ url: t.url, action: 'Check' })).counter, 42)
  await assert.rejects(nextTap('04' + randomBytes(6).toString('hex')), code('NOT_VIRTUAL'))
})

test("a static sticker URL for a secure chip's UID is a different item and can never stand in for the chip", async () => {
  const chip = await mintChip('secure')
  const sun = await processTap({ url: (await nextTap(chip.uid)).url, action: 'Check' })
  const s = await staticUrl(chip.uid) // anyone can read a UID; the server may sign it, but only in the sticker namespace
  const st = await processTap({ url: s.url, action: 'Transfer', actor: wallet })
  assert.equal(st.secure, false)
  assert.equal(st.chipHash, staticChipHashOf(hexToBytes(chip.uid)).toString('hex'))
  assert.notEqual(st.chipHash, sun.chipHash)
  assert.notEqual(st.item, sun.item)
  await assert.rejects(processTap({ url: s.url, action: 'Transfer', actor: wallet, item: sun.item }), code('ITEM_MISMATCH'))
  const m = Buffer.from(st.attestation.message, 'base64')
  assert.notDeepEqual(m.subarray(40, 72), Buffer.from(sun.chipHash, 'hex')) // the program binds chip_hash and item
})

test('static stickers and virtual chips are refused when the simulator is off', async () => {
  const s = await staticUrl('04beefbeef0001')
  const chip = await mintChip('off')
  const t = await nextTap(chip.uid)
  await withEnv({ HALISI_ENABLE_SIM: '0' }, async () => {
    await assert.rejects(processTap({ url: s.url, action: 'Check' }), code('SIM_DISABLED'))
    await assert.rejects(processTap({ url: t.url, action: 'Check' }), code('SIM_DISABLED'))
    await assert.rejects(staticUrl('04beefbeef0002'), code('SIM_DISABLED'))
    await assert.rejects(mintChip('x'), code('SIM_DISABLED'))
  })
})

test('a deployment fails closed: no simulator, dev keys, dev secrets or memory store by default', async () => {
  await withEnv({ VERCEL: '1', HALISI_ENABLE_SIM: undefined, HALISI_K_META_HEX: undefined, HALISI_K_FILE_HEX: undefined, HALISI_STATIC_HMAC_SECRET: undefined }, async () => {
    assert.equal(simEnabled(), false)
    assert.equal(offlineMode(), false) // HALISI_OFFLINE is ignored on a deployment
    assert.throws(() => sunKeys(), code('MISCONFIGURED'))
    assert.throws(() => staticSecret(), code('MISCONFIGURED'))
    assert.throws(() => getStore(), code('STORE_REQUIRED'))
    const p = configProblems().join('\n')
    for (const name of ['HALISI_K_META_HEX', 'HALISI_STATIC_HMAC_SECRET', 'UPSTASH_REDIS_REST_URL', 'HALISI_APP_URL']) assert.match(p, new RegExp(name))
    await withEnv({ HALISI_K_META_HEX: '00'.repeat(16), HALISI_K_FILE_HEX: '11'.repeat(16) }, async () => assert.throws(() => sunKeys(), code('MISCONFIGURED')))
    await withEnv({ HALISI_K_META_HEX: '22'.repeat(16), HALISI_K_FILE_HEX: '11'.repeat(16) }, async () => assert.equal(sunKeys().meta.toString('hex'), '22'.repeat(16)))
    // K_FILE is the per-chip master and never on a chip; K_META is on every chip, so they must differ
    await withEnv({ HALISI_K_META_HEX: '33'.repeat(16), HALISI_K_FILE_HEX: '33'.repeat(16) }, async () => assert.throws(() => sunKeys(), code('MISCONFIGURED')))
    await withEnv({ HALISI_K_META_HEX: 'AB'.repeat(16), HALISI_K_FILE_HEX: 'ab'.repeat(16) }, async () => assert.throws(() => sunKeys(), code('MISCONFIGURED')))
    await withEnv({ HALISI_ENABLE_SIM: '1' }, async () => assert.equal(simEnabled(), true)) // a demo deployment opts in explicitly
  })
  assert.equal(simEnabled(), true) // local default
})

test('mock M-Pesa is refused when the simulator is off or Daraja is configured', async () => {
  const { sale, tap } = await buyTap()
  const { checkoutRequestId } = await startStk({ sale, buyer: wallet, phone: '0712345678', amountKes: 10, tap })
  await withEnv({ HALISI_ENABLE_SIM: '0' }, async () => {
    await assert.rejects(startStk({ sale, buyer: wallet, phone: '0712345678', amountKes: 10, tap }), code('MPESA_DISABLED'))
    await assert.rejects(checkStatus(checkoutRequestId), code('MPESA_DISABLED'))
  })
  await withEnv(DARAJA_ENV, () => later(9000, () => assert.rejects(checkStatus(checkoutRequestId), code('BAD_ID'))))
})

test('Daraja STK push request: EAT timestamp, password, field limits', () => {
  assert.equal(timestamp(Date.UTC(2026, 0, 31, 22, 5, 9)), '20260201010509') // 22:05 UTC = 01:05 EAT next day
  const body = stkPushBody(
    { shortcode: '174379', passkey: 'pk', callbackUrl: 'https://h.example/api/mpesa/callback' },
    { sale: 'Abcdefghijk', phone: '254712345678', amountKes: 650, ts: '20260201010509' },
  )
  assert.equal(Buffer.from(body.Password, 'base64').toString(), '174379pk20260201010509')
  assert.equal(body.TransactionType, 'CustomerPayBillOnline')
  assert.equal(body.PartyB, body.BusinessShortCode)
  assert.equal(body.PartyA, body.PhoneNumber)
  assert.ok(body.AccountReference.length <= 12 && body.TransactionDesc.length <= 13)
  // both are shown on the buyer's phone: the TagiFi name, not the old (Swahili) one
  assert.deepEqual([body.AccountReference, body.TransactionDesc], ['TAGIFIAbcdef', 'TagiFi sale'])
})

const DARAJA_ENV = {
  MPESA_CONSUMER_KEY: 'ck',
  MPESA_CONSUMER_SECRET: 'cs',
  MPESA_PASSKEY: 'pk',
  MPESA_CALLBACK_URL: 'https://h.example/api/mpesa/callback',
  MPESA_CALLBACK_SECRET: 'cb-secret',
}

const pushes: string[] = [] // CallBackURL of every fake STK push
/** Fake Daraja: OAuth and STK push always work; STK query answers from `results` (undefined = still processing). */
async function withDaraja<T>(results: Map<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url)
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (u.includes('/oauth/')) return json(200, { access_token: 't', expires_in: '3599' })
    if (u.includes('/stkpush/v1/processrequest')) {
      const b = JSON.parse(String(init?.body)) as { CallBackURL: string }
      pushes.push(b.CallBackURL)
      return json(200, { ResponseCode: '0', CheckoutRequestID: 'ws_CO_' + randomBytes(6).toString('hex'), MerchantRequestID: 'm' })
    }
    if (u.includes('/stkpushquery/')) {
      const id = (JSON.parse(String(init?.body)) as { CheckoutRequestID: string }).CheckoutRequestID
      const rc = results.get(id)
      if (rc === undefined) return json(500, { errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' })
      return json(200, { ResponseCode: '0', CheckoutRequestID: id, ResultCode: rc, ResultDesc: rc === '0' ? 'The service request is processed successfully.' : 'Request cancelled by user' })
    }
    throw new Error('unexpected fetch ' + u)
  }) as typeof fetch
  try {
    return await withEnv(DARAJA_ENV, fn)
  } finally {
    globalThis.fetch = real
  }
}

test('Daraja: a callback is only a hint; the oracle attests after the STK query confirms, with one receipt per checkout', async () => {
  const sale = Keypair.generate().publicKey.toBase58()
  const rec = (amountKes: number) => ({ sale, buyer: wallet, amountKes, phone: '254708374149', status: 'pending', createdAt: Date.now() })
  const cb = (id: string, resultCode: number, amount: number, receipt = 'NLJ7RT61SV') => ({
    Body: {
      stkCallback: {
        MerchantRequestID: '29115-34620561-1',
        CheckoutRequestID: id,
        ResultCode: resultCode,
        ResultDesc: resultCode ? 'Request cancelled by user' : 'The service request is processed successfully.',
        ...(resultCode
          ? {}
          : {
              CallbackMetadata: {
                Item: [
                  { Name: 'Amount', Value: amount },
                  { Name: 'MpesaReceiptNumber', Value: receipt },
                  { Name: 'TransactionDate', Value: 20191219102115 },
                  { Name: 'PhoneNumber', Value: 254708374149 },
                ],
              },
            }),
      },
    },
  })
  const newId = async (amount = 650) => {
    const id = 'ws_CO_' + randomBytes(6).toString('hex')
    await getStore().set(`mpesa:${id}`, rec(amount))
    return id
  }
  const daraja = new Map<string, string | undefined>()
  await withDaraja(daraja, async () => {
    // genuine: callback + Daraja confirms
    const ok = await newId()
    assert.equal(await handleCallback(cb(ok, 0, 650)), true)
    assert.equal(await handleCallback(cb(ok, 0, 650, 'OTHER12345')), false) // duplicate / second callback ignored
    daraja.set(ok, '0')
    const s = await checkStatus(ok)
    assert.equal(s.status, 'paid')
    assert.equal(s.receipt, 'NLJ7RT61SV')
    const m = Buffer.from(s.attestation!.message, 'base64')
    assert.equal(base58Encode(m.subarray(7, 39)), sale)
    assert.equal(m.readBigUInt64LE(39), 650n)
    assert.deepEqual(m.subarray(47, 79), sha256(Buffer.from('NLJ7RT61SV')))
    assert.equal(base58Encode(m.subarray(79, 111)), wallet)

    // forged "paid" callback for a checkout Daraja has not confirmed: no attestation, ever
    const forged = await newId()
    await handleCallback(cb(forged, 0, 650))
    const f1 = await checkStatus(forged)
    assert.equal(f1.status, 'pending')
    assert.equal(f1.attestation, undefined)
    daraja.set(forged, '1032')
    const f2 = await later(11_000, () => checkStatus(forged))
    assert.equal(f2.status, 'failed')
    assert.equal(f2.attestation, undefined)

    // wrong amount in the callback is ignored as a receipt source; Daraja's answer decides
    const short = await newId()
    await handleCallback(cb(short, 0, 1))
    daraja.set(short, '1')
    assert.equal((await checkStatus(short)).status, 'failed')

    // no callback (localhost): the query decides; a late callback cannot change the receipt
    const quiet = await newId()
    assert.equal((await checkStatus(quiet)).status, 'pending') // too early to query
    daraja.set(quiet, '0')
    const q = await later(11_000, () => checkStatus(quiet))
    assert.equal(q.status, 'paid')
    assert.match(q.receipt!, /^QRY/)
    await handleCallback(cb(quiet, 0, 650, 'LATE123456'))
    assert.equal((await checkStatus(quiet)).receipt, q.receipt)

    await assert.rejects(handleCallback({ nope: 1 }), code('BAD_CALLBACK'))
    // the callback secret is required and compared in constant time
    assert.throws(() => checkCallbackSecret(undefined), code('FORBIDDEN'))
    assert.throws(() => checkCallbackSecret('cb-secreT'), code('FORBIDDEN'))
    checkCallbackSecret('cb-secret')
    await withEnv({ MPESA_CALLBACK_SECRET: undefined }, async () => {
      assert.throws(() => checkCallbackSecret('cb-secret'), code('MISCONFIGURED'))
      await assert.rejects(checkStatus(await newId()), code('MISCONFIGURED'))
    })
  })
})

test('Daraja STK push: needs the callback secret, puts it on the callback URL, limits prompts per phone', async () => {
  const { sale, tap } = await buyTap()
  const req = { sale, buyer: wallet, phone: '0722000' + String(randomBytes(1)[0] % 900 + 100), amountKes: 650, tap }
  await withDaraja(new Map(), async () => {
    await withEnv({ MPESA_CALLBACK_SECRET: undefined }, () => assert.rejects(startStk(req), code('MISCONFIGURED')))
    const r = await startStk(req)
    assert.equal(r.mock, false)
    assert.equal(pushes.at(-1), 'https://h.example/api/mpesa/callback?s=cb-secret')
    await startStk(req)
    await startStk(req)
    await assert.rejects(startStk(req), code('RATE_LIMITED')) // 4th prompt to the same phone within 10 minutes
  })
})

test('Item / Sale decoding: manual layout agrees with the real IDL (BorshAccountsCoder)', async () => {
  const { BorshAccountsCoder, BN } = await import('@anchor-lang/core')
  const { readFileSync } = await import('node:fs')
  const idl = JSON.parse(readFileSync(new URL('../src/program/idl/halisi.json', import.meta.url), 'utf8')) as { address: string }
  assert.equal(idl.address, IDL_PROGRAM_ID, 'run `pnpm sync-idl`: program-id.ts is stale')
  const coder = new BorshAccountsCoder(idl as never)
  const issuer = Keypair.generate().publicKey
  const owner = Keypair.generate().publicKey
  const data = await coder.encode('Item', {
    chip_hash: Array(32).fill(7), issuer, owner, status: { Stolen: {} }, name: 'Boda boda', category: 'motorbike',
    serial_hash: Array(32).fill(1), last_counter: 1234, transfer_count: 3, registered_ts: new BN(10), stolen_ts: new BN(20),
    stolen_report_hash: Array(32).fill(2), bump: 254,
  })
  const want = { chipHash: '07'.repeat(32), issuer: issuer.toBase58(), owner: owner.toBase58(), stolen: true, lastCounter: 1234, transferCount: 3 }
  assert.deepEqual(decodeItemManual(data), want)
  assert.deepEqual(await decodeItem(data), want)
  const sale = { item: issuer, seller: owner, price_usdc: new BN(5_000_000), price_kes: new BN(650), created_ts: new BN(1_764_300_000), bump: 1 }
  const sdata = await coder.encode('Sale', { ...sale, window_secs: new BN(600), reserved_buyer: PublicKey.default })
  const wantSale = { item: issuer.toBase58(), seller: owner.toBase58(), priceUsdc: 5_000_000n, priceKes: 650n, createdTs: 1_764_300_000 }
  assert.equal(sdata.length, 137)
  assert.deepEqual(decodeSale(sdata), { ...wantSale, windowSecs: 600, reservedBuyer: null })
  // a delivery listing reserved for one buyer
  const buyer = Keypair.generate().publicKey
  const reserved = await coder.encode('Sale', { ...sale, window_secs: new BN(86_400), reserved_buyer: buyer })
  assert.deepEqual(decodeSale(reserved), { ...wantSale, windowSecs: 86_400, reservedBuyer: buyer.toBase58() })
  // an account in the layout before window_secs / reserved_buyer were appended reads as in person, open to anyone
  assert.deepEqual(decodeSale(sdata.subarray(0, 97)), { ...wantSale, windowSecs: SALE_WINDOW_SECS, reservedBuyer: null })
  assert.throws(() => decodeSale(sdata.subarray(0, 96)), /truncated/)
  delete process.env.HALISI_PROGRAM_ID
  assert.equal(programId().toBase58(), IDL_PROGRAM_ID)
})

type Listing = Awaited<ReturnType<typeof decodeSale>>
const err = (c: string, status: number) => (e: { code?: string; status?: number }) => e.code === c && e.status === status
const listing = (createdTs: number, priceKes = 650n, o: Partial<Listing> = {}): Listing => ({
  item: wallet, seller: wallet, priceUsdc: 5_000_000n, priceKes, createdTs, windowSecs: SALE_WINDOW_SECS, reservedBuyer: null, ...o,
})

/** Run `fn` with listings read from `sales` (sale PDA -> listing) and the window clock from `now`, instead of the chain. */
async function withSales<T>(sales: Map<string, Listing>, now: () => number, fn: () => Promise<T>): Promise<T> {
  setSaleSource({ now, fetchSale: async (pk) => sales.get(pk.toBase58()) ?? null })
  try {
    return await fn()
  } finally {
    setSaleSource(null)
  }
}

const saleOfChip = (chip: { chipHash: string }) => salePda(itemPda(Buffer.from(chip.chipHash, 'hex'))).toBase58()

test('sale window: program IDL, API and app agree on the constants, the inclusive bound and the error mapping', async () => {
  const { readFileSync } = await import('node:fs')
  const app = await import('../src/lib/sale.js')
  const errs = await import('../src/lib/errors.js')
  const generated = await import('../api/_lib/program-constants.js')
  const idl = JSON.parse(readFileSync(new URL('../src/program/idl/halisi.json', import.meta.url), 'utf8')) as {
    constants: { name: string; value: string }[]
    errors: { name: string; code: number }[]
  }
  // One source of truth: the program's #[constant]s in the IDL. The API's copy is generated by pnpm sync-idl
  // (program-constants.ts) and the app reads the IDL itself; only the anchor test spells out 600 / 300.
  const k = (n: string) => Number(idl.constants.find((c) => c.name === n)?.value)
  const W = k('SALE_WINDOW_SECS')
  const D = k('DELIVERY_WINDOW_SECS')
  const G = k('MPESA_GRACE_SECS')
  assert.ok(Number.isSafeInteger(W) && W > 0 && Number.isSafeInteger(G) && G > 0 && Number.isSafeInteger(D) && D > W)
  assert.deepEqual({ ...generated }, Object.fromEntries(idl.constants.map((c) => [c.name, Number(c.value)])), 'run pnpm sync-idl')
  assert.deepEqual([SALE_WINDOW_SECS, MPESA_GRACE_SECS], [W, G])
  assert.deepEqual([app.SALE_WINDOW_SECS, app.MPESA_GRACE_SECS], [W, G])
  assert.deepEqual([DELIVERY_WINDOW_SECS, app.DELIVERY_WINDOW_SECS], [D, D])
  // SaleExpired, InvalidWindow and NotReservedBuyer were appended: earlier error codes did not shift
  assert.deepEqual(idl.errors.map((e) => e.code), idl.errors.map((_, i) => 6000 + i))
  assert.deepEqual(idl.errors.slice(-3).map((e) => [e.name, e.code]), [['SaleExpired', 6014], ['InvalidWindow', 6015], ['NotReservedBuyer', 6016]])
  assert.equal(idl.errors.find((e) => e.name === 'InvalidParams')?.code, 6013)
  const t = 1_764_300_000
  assert.equal(app.saleDeadline(t), t + W)
  for (const [ms, open, left] of [
    [t * 1000, true, W],
    [(t + W - 1) * 1000 + 500, true, 1],
    [(t + W) * 1000 + 999, true, 0], // now <= created_ts + SALE_WINDOW_SECS, like the program
    [(t + W + 1) * 1000, false, 0], // just expired
    [(t + W + 4400) * 1000, false, 0],
  ] as const) {
    assert.equal(app.saleOpen(t, ms), open, `app ${ms}`)
    assert.equal(saleOpenAt(t, ms), open, `api ${ms}`)
    assert.equal(app.saleSecondsLeft(t, ms), left, `left ${ms}`)
  }
  assert.equal(saleOpenAt(t, (t + W + G) * 1000, MPESA_GRACE_SECS), true)
  assert.equal(saleOpenAt(t, (t + W + G + 1) * 1000, MPESA_GRACE_SECS), false)
  assert.equal(app.mpesaGraceSecondsLeft(t, (t + W) * 1000), G)
  assert.equal(app.mpesaGraceSecondsLeft(t, (t + W + G) * 1000 + 999), 0)
  assert.equal(app.mpesaGraceSecondsLeft(t, (t + W + G + 1) * 1000), 0)
  assert.equal(app.saleOpen(t), false) // default clock: Date.now()
  // the wording follows the constant; today: "10-minute" / "10 minutes" / "10 min"
  assert.deepEqual(app.SALE_WINDOW, { long: `${W / 60} minutes`, short: `${W / 60} min`, adj: `${W / 60}-minute` })
  const text = `The ${app.SALE_WINDOW.adj} payment window has closed. Ask the seller to reopen the sale.`
  assert.equal(text, 'The 10-minute payment window has closed. Ask the seller to reopen the sale.') // unchanged for 600 s
  assert.equal(saleExpired().message, text) // the API says it in the app's words
  // the API names the listing's own window; the app shows the API's message as is (it knows the window)
  assert.deepEqual(app.DELIVERY_WINDOW, { long: `${D / 3600} hours`, short: `${D / 3600} h`, adj: `${D / 3600}-hour` })
  const deliveryText = `The ${app.DELIVERY_WINDOW.adj} payment window has closed. Ask the seller to reopen the sale.`
  assert.equal(deliveryText, 'The 24-hour payment window has closed. Ask the seller to reopen the sale.')
  assert.equal(saleExpired(D).message, deliveryText)
  for (const m of [text, deliveryText]) assert.equal(errs.friendlyError(new errs.ApiError('SALE_EXPIRED', m)), m)
  // the program's SaleExpired does not say which window the listing had
  const generic = 'The payment window has closed. Ask the seller to reopen the sale.'
  assert.equal(errs.detectErrorName(undefined, [], 'custom program error: 0x177e'), 'SaleExpired') // 6014
  assert.equal(errs.friendlyError(new errs.TxError('failed', [], 'SaleExpired')), `SaleExpired: ${generic}`)
  assert.equal(errs.detectErrorName(undefined, [], 'custom program error: 0x177f'), 'InvalidWindow') // 6015
  assert.equal(errs.detectErrorName(undefined, [], 'custom program error: 0x1780'), 'NotReservedBuyer') // 6016
  assert.match(errs.friendlyError(new errs.TxError('failed', [], 'NotReservedBuyer')), /reserved for another buyer/)
  // a delivery listing has its own window, in the app and the API alike
  const del = { createdTs: t, windowSecs: D }
  for (const [ms, open, left] of [
    [(t + W + 1) * 1000, true, D - W - 1], // past the in-person window, still open
    [(t + D) * 1000 + 999, true, 0],
    [(t + D + 1) * 1000, false, 0],
  ] as const) {
    assert.equal(app.saleOpen(del, ms), open, `app delivery ${ms}`)
    assert.equal(saleOpenAt(t, ms, 0, windowOf(listing(t, 650n, { windowSecs: D }))), open, `api delivery ${ms}`)
    assert.equal(app.saleSecondsLeft(del, ms), left, `left delivery ${ms}`)
  }
  assert.equal(app.saleDeadline(del), t + D)
  assert.equal(app.mpesaGraceSecondsLeft(del, (t + D) * 1000), G)
  assert.equal(saleOpenAt(t, (t + D + G) * 1000, MPESA_GRACE_SECS, D), true)
  assert.equal(saleOpenAt(t, (t + D + G + 1) * 1000, MPESA_GRACE_SECS, D), false)
  // a bare created_ts, or a window the program cannot have written, means the in-person window
  assert.equal(app.saleDeadline(t), t + W)
  assert.equal(app.saleDeadline({ createdTs: t, windowSecs: 1234 }), t + W)
  assert.equal(windowOf(listing(t, 650n, { windowSecs: 1234 })), W)
  assert.equal(app.isDeliverySale(del), true)
  assert.equal(app.isDeliverySale(t), false)
  assert.equal(app.saleWindowWords(del).long, '24 hours')
})

test('PDAs: the app (lib/pdas.ts) and the API (chain.ts) derive the same addresses from the same seeds', async () => {
  const app = await import('../src/lib/pdas.js')
  const { issuerPda } = await import('../api/_lib/chain.js')
  assert.equal(app.PROGRAM_ID.toBase58(), programId().toBase58())
  for (let i = 0; i < 4; i++) {
    const k = Keypair.generate().publicKey
    const chip = randomBytes(32)
    assert.ok(app.itemPda(chip).equals(itemPda(chip)))
    assert.ok(app.salePda(k).equals(salePda(k)))
    assert.ok(app.issuerPda(k).equals(issuerPda(k)))
  }
})

test('tap hand-off timing: app and API agree on HANDOFF_MS and its wording', async () => {
  const policy = await import('../src/lib/tapPolicy.js')
  const errs = await import('../src/lib/errors.js')
  assert.equal(policy.HANDOFF_MS, HANDOFF_MS)
  assert.equal(policy.HANDOFF.long, '2 minutes')
  assert.ok(policy.CHECK_TAP_USABLE_MS < HANDOFF_MS)
  assert.equal(errs.friendlyError(new errs.ApiError('HANDOFF_EXPIRED', 'x')), 'This tap was checked more than 2 minutes ago. Tap the chip again.')
  // spent-tap codes the buy flow answers with "tap again" instead of an error
  for (const c of ['REPLAY', 'HANDOFF_EXPIRED', 'STALE_COUNTER']) assert.equal(errs.isSpentTapError(new errs.ApiError(c, 'x')), true, c)
  for (const c of ['BAD_CMAC', 'SALE_EXPIRED', 'ITEM_MISMATCH']) assert.equal(errs.isSpentTapError(new errs.ApiError(c, 'x')), false, c)
  assert.equal(errs.isSpentTapError(new Error('REPLAY')), false)
  assert.equal(policy.isFreshTap({ at: 1000 }, 1000 + policy.TAP_MAX_AGE_MS - 1), true)
  assert.equal(policy.isFreshTap({ at: 1000 }, 1000 + policy.TAP_MAX_AGE_MS), false)
})

test('sale window: a Buy tap needs an open listing (open, just expired, missing); a refusal does not burn the tap', async () => {
  const now = Date.now()
  const sec = Math.floor(now / 1000)
  const chip = await mintChip('window')
  const sale = saleOfChip(chip)
  const sales = new Map<string, Listing>()
  await withSales(sales, () => now, async () => {
    const t = await nextTap(chip.uid)
    await assert.rejects(processTap({ url: t.url, action: 'Buy', actor: wallet }), err('NO_SALE', 404)) // not listed
    sales.set(sale, listing(sec - SALE_WINDOW_SECS - 1)) // listed 601 s ago
    await assert.rejects(processTap({ url: t.url, action: 'Buy', actor: wallet }), err('SALE_EXPIRED', 409))
    // Check taps (and the program's other actions) do not depend on the listing
    await processTap({ url: (await nextTap(chip.uid)).url, action: 'Check' })
    // the seller reopens (new created_ts): a fresh tap is issued
    sales.set(sale, listing(sec))
    const ok = await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet })
    assert.ok(ok.counter > t.counter)
    // exactly 600 s after listing is still open (the program checks now <= created_ts + 600)
    sales.set(sale, listing(sec - SALE_WINDOW_SECS))
    await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet })
  })
  // the refused URL was never consumed: once the listing is open it still serves one action
  const chip2 = await mintChip('window 2')
  const t2 = await nextTap(chip2.uid)
  await withSales(new Map([[saleOfChip(chip2), listing(sec - 700)]]), () => now, () =>
    assert.rejects(processTap({ url: t2.url, action: 'Buy', actor: wallet }), code('SALE_EXPIRED')),
  )
  await withSales(new Map([[saleOfChip(chip2), listing(sec)]]), () => now, async () => {
    assert.equal((await processTap({ url: t2.url, action: 'Buy', actor: wallet })).counter, t2.counter)
  })
  // offline without a chain there is no listing to read: no check here (the program still enforces the window)
  await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet })
})

test('sale window: an STK push only inside the window (open, just expired, missing); its buyer may re-tap during the grace', async () => {
  const chip = await mintChip('grace')
  const sale = saleOfChip(chip)
  const t0 = Date.now()
  const created = Math.floor(t0 / 1000)
  let now = t0
  const sales = new Map<string, Listing>([[sale, listing(created)]])
  const other = Keypair.generate().publicKey.toBase58()
  await withSales(sales, () => now, async () => {
    const { attestation: tap } = await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet })
    const req = { sale, buyer: wallet, phone: '0712345678', amountKes: 650, tap }
    await assert.rejects(startStk({ ...req, amountKes: 651 }), code('PRICE_MISMATCH'))
    sales.delete(sale)
    await assert.rejects(startStk(req), err('NO_SALE', 404))
    sales.set(sale, listing(created))
    now = (created + SALE_WINDOW_SECS + 1) * 1000 // just expired
    await assert.rejects(startStk(req), err('SALE_EXPIRED', 409))
    now = (created + SALE_WINDOW_SECS) * 1000 // last second of the window
    assert.equal((await startStk(req)).mock, true)
    // after the window, inside the M-Pesa grace: the buyer who started the payment can get a fresh Buy tap to
    // complete it (their first tap may be too old by then); anyone else cannot, and nobody can start a new STK push
    now = (created + SALE_WINDOW_SECS + MPESA_GRACE_SECS) * 1000
    await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet })
    await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: other }), code('SALE_EXPIRED'))
    await assert.rejects(startStk(req), code('SALE_EXPIRED'))
    // the grace belongs to the listing the payment was started for, not to a later one at the same PDA
    sales.set(sale, listing(created - 1))
    await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet }), code('SALE_EXPIRED'))
    sales.set(sale, listing(created))
    now += 1000 // grace over
    await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet }), code('SALE_EXPIRED'))
  })
})

test('two-tap sale: the seller gets a Sell tap (action 4, actor = seller); a reserved or delivery listing is judged by its own terms', async () => {
  const { parseTapMessage, ACTIONS } = await import('../api/_lib/attestation.js')
  const chip = await mintChip('two-tap')
  const sale = saleOfChip(chip)
  // Sell needs the seller's wallet; offline there is no chain owner to compare with (test/two-tap.test.ts covers that)
  await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Sell' }), code('NO_ACTOR'))
  const sell = await processTap({ url: (await nextTap(chip.uid)).url, action: 'sell', actor: wallet })
  const m = parseTapMessage(Buffer.from(sell.attestation.message, 'base64'))
  assert.ok(m)
  assert.equal(m.action, 4)
  assert.equal(ACTIONS.Sell, 4)
  assert.equal(base58Encode(m.actor), wallet)
  await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Sold', actor: wallet }), (e: { code?: string; message?: string }) =>
    e.code === 'BAD_ACTION' && /Sell/.test(e.message ?? ''))

  const now = Date.now()
  const sec = Math.floor(now / 1000)
  const buyer = Keypair.generate().publicKey.toBase58()
  const sales = new Map<string, Listing>()
  await withSales(sales, () => now, async () => {
    // Buy taps of two wallets while the listing is open to anyone (valid STK proofs for each)
    sales.set(sale, listing(sec))
    const walletTap = (await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet })).attestation
    const buyerTap = (await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: buyer })).attestation
    // the seller reserves the sale for `buyer`: anyone else is refused before the tap is claimed, so the URL still works
    sales.set(sale, listing(sec, 650n, { reservedBuyer: buyer }))
    const t = await nextTap(chip.uid)
    await assert.rejects(processTap({ url: t.url, action: 'Buy', actor: wallet }), err('NOT_RESERVED_BUYER', 403))
    assert.equal((await processTap({ url: t.url, action: 'Buy', actor: buyer })).counter, t.counter)
    // an STK push only for the reserved buyer
    await assert.rejects(startStk({ sale, buyer: wallet, phone: '0712345678', amountKes: 650, tap: walletTap }), err('NOT_RESERVED_BUYER', 403))
    assert.equal((await startStk({ sale, buyer, phone: '0712345678', amountKes: 650, tap: buyerTap })).mock, true)

    // a delivery listing (paid on handover) is still payable after the in-person window, until its own window ends
    sales.set(sale, listing(sec - SALE_WINDOW_SECS - 1, 650n, { windowSecs: DELIVERY_WINDOW_SECS }))
    await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet })
    sales.set(sale, listing(sec - DELIVERY_WINDOW_SECS - 1, 650n, { windowSecs: DELIVERY_WINDOW_SECS }))
    await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet }), (e: { code?: string; message?: string }) =>
      e.code === 'SALE_EXPIRED' && /24-hour/.test(e.message ?? ''))
    // the in-person window is unchanged
    sales.set(sale, listing(sec - SALE_WINDOW_SECS - 1))
    await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: wallet }), (e: { code?: string; message?: string }) =>
      e.code === 'SALE_EXPIRED' && /10-minute/.test(e.message ?? ''))
  })
})

test('chip kinds: the app knows the same URL parameters as the API, and one tap matches exactly one kind', async () => {
  const { CHIP_SCHEMES, CHIP_URL_PARAMS, schemeFor } = await import('../api/_lib/chips/registry.js')
  // lib/chip.ts touches DOM globals in other functions, so it is imported untyped (the API tsconfig has node types only)
  const chipModule = '../src/lib/chip.ts'
  const client = (await import(chipModule)) as { CHIP_PARAM_SETS: string[][]; chipQuery: (s: string) => string | null }
  assert.deepEqual(client.CHIP_PARAM_SETS, CHIP_SCHEMES.map((s) => [...s.params]))
  assert.deepEqual(CHIP_URL_PARAMS, ['picc', 'cmac', 'uid', 'sig'])
  assert.equal(schemeFor({ picc: 'A', cmac: 'B' })?.id, 'sun424')
  assert.equal(schemeFor({ uid: '04', sig: 'x' })?.id, 'static-sticker')
  assert.equal(schemeFor({ picc: 'A', cmac: 'B', uid: '04', sig: 'x' })?.id, 'sun424') // the secure kind wins
  assert.equal(schemeFor({ picc: 'A', uid: '04' }), null)
  assert.equal(client.chipQuery('https://h.example/t?cmac=B&picc=A'), 'picc=A&cmac=B')
  assert.equal(client.chipQuery('https://h.example/#/t?uid=04ab&sig=x-y'), 'uid=04ab&sig=x-y')
  assert.equal(client.chipQuery('picc=A&uid=04'), null)
  assert.equal(CHIP_SCHEMES.find((s) => s.id === 'sun424')?.security, 'secure')
  assert.equal(CHIP_SCHEMES.find((s) => s.id === 'static-sticker')?.security, 'clonable')
})

test('tap input forms: full chip URL, hash-routed URL and the bare query string the app sends', async () => {
  for (const u of ['https://h.example/t?picc=AA&cmac=BB', 'https://h.example/#/t?picc=AA&cmac=BB', 'picc=AA&cmac=BB', '/t?picc=AA&cmac=BB#x'])
    assert.deepEqual([paramsFromUrl(u).get('picc'), paramsFromUrl(u).get('cmac')], ['AA', 'BB'], u)
  const chip = await mintChip('forms')
  const t = await nextTap(chip.uid)
  const r = await processTap({ url: `picc=${t.picc}&cmac=${t.cmac}`, action: 'Check' }) // what CheckPage / TapDialog send
  assert.equal(r.counter, t.counter)
  const s = await staticUrl('04c0ffee0000aa')
  assert.equal((await processTap({ url: `uid=${s.uid}&sig=${s.sig}`, action: 'Check' })).secure, false)
})

/** Call a real handler with a fake request. */
async function call(
  handler: (req: never, res: never) => unknown,
  o: { method?: string; headers?: Record<string, string>; body?: string; ip?: string; parsed?: unknown; bodyGetter?: () => unknown },
) {
  const req = Object.assign(Readable.from(o.body === undefined ? [] : [Buffer.from(o.body)]), {
    method: o.method ?? 'POST',
    url: '/api/x',
    headers: { host: 'halisi.example', ...(o.headers ?? {}) },
    socket: { remoteAddress: o.ip ?? '10.0.0.1' },
    // Vercel hands handlers an already-parsed req.body; the local dev server leaves it undefined (stream path).
    ...('parsed' in o ? { body: o.parsed } : {}),
  })
  // Vercel's req.body is a lazy getter that parses on first read and throws on malformed JSON.
  if (o.bodyGetter) Object.defineProperty(req, 'body', { get: o.bodyGetter, configurable: true })
  const res = {
    statusCode: 0,
    writableEnded: false,
    body: '',
    setHeader() {},
    end(b: string) {
      this.body = b
      this.writableEnded = true
    },
  }
  await handler(req as never, res as never)
  return { status: res.statusCode, json: JSON.parse(res.body) as { code?: string } }
}

test('HTTP guard: JSON content type, same-origin browsers, per-IP rate limit', async () => {
  const { default: tapHandler } = await import('../api/tap.js')
  const json = { 'content-type': 'application/json' }
  const body = JSON.stringify({ action: 'Check', uid: '04a1', sig: 'x' })
  assert.equal((await call(tapHandler, { headers: { 'content-type': 'text/plain' }, body })).json.code, 'BAD_CONTENT_TYPE')
  assert.equal((await call(tapHandler, { headers: { ...json, origin: 'https://evil.example' }, body })).json.code, 'BAD_ORIGIN')
  assert.equal((await call(tapHandler, { headers: { ...json, origin: 'https://halisi.example' }, body })).json.code, 'BAD_UID') // reached the handler
  assert.equal((await call(tapHandler, { headers: { ...json, origin: 'http://localhost:5199' }, body })).json.code, 'BAD_UID') // HALISI_APP_URL
  const ip = '10.9.9.' + (randomBytes(1)[0] % 250)
  const codes = []
  for (let i = 0; i < 61; i++) codes.push((await call(tapHandler, { headers: json, body, ip })).json.code)
  assert.equal(codes.filter((c) => c === 'RATE_LIMITED').length, 1)
  assert.equal(codes[60], 'RATE_LIMITED')
})

test('body size: over 64 KB is refused on the stream path, from Content-Length, and on a platform-parsed body', async () => {
  const { default: tapHandler } = await import('../api/tap.js')
  const json = { 'content-type': 'application/json' }
  const ip = () => '10.7.' + (randomBytes(1)[0] % 250) + '.' + (randomBytes(1)[0] % 250)
  const big = { action: 'Check', uid: '04a1', sig: 'x', pad: 'a'.repeat(70 * 1024) }
  const small = { action: 'Check', uid: '04a1', sig: 'x' }
  // local dev server: raw stream
  assert.equal((await call(tapHandler, { headers: json, body: JSON.stringify(big), ip: ip() })).json.code, 'TOO_LARGE')
  // Vercel: declared length is checked before the platform parses the body
  assert.equal((await call(tapHandler, { headers: { ...json, 'content-length': String(100_000) }, parsed: small, ip: ip() })).json.code, 'TOO_LARGE')
  // Vercel without Content-Length (chunked): the parsed value is measured
  assert.equal((await call(tapHandler, { headers: json, parsed: big, ip: ip() })).json.code, 'TOO_LARGE')
  assert.equal((await call(tapHandler, { headers: json, parsed: JSON.stringify(big), ip: ip() })).json.code, 'TOO_LARGE')
  assert.equal((await call(tapHandler, { headers: json, parsed: Buffer.from(JSON.stringify(big)), ip: ip() })).json.code, 'TOO_LARGE')
  // normal-sized bodies still reach the handler on both paths
  assert.equal((await call(tapHandler, { headers: json, parsed: small, ip: ip() })).json.code, 'BAD_UID')
  assert.equal((await call(tapHandler, { headers: json, parsed: Buffer.from(JSON.stringify(small)), ip: ip() })).json.code, 'BAD_UID')
  assert.equal((await call(tapHandler, { headers: { ...json, 'content-length': '60' }, body: JSON.stringify(small), ip: ip() })).json.code, 'BAD_UID')
})

test('length limits: string fields, public keys and base58 input are bounded before decoding', async () => {
  const { default: tapHandler } = await import('../api/tap.js')
  const { pubkeyBytes, ZERO_PUBKEY } = await import('../api/_lib/attestation.js')
  const { base58Decode, base58Encode: enc } = await import('../api/_lib/util.js')
  const json = { 'content-type': 'application/json' }
  const r = await call(tapHandler, { headers: json, body: JSON.stringify({ action: 'Check', url: 'picc=AA&cmac=BB', actor: '2'.repeat(3000) }), ip: '10.6.0.' + (randomBytes(1)[0] % 250) })
  assert.equal(r.status, 400)
  assert.equal(r.json.code, 'FIELD_TOO_LONG')
  for (const bad of ['2'.repeat(45), '2'.repeat(1000), '2'.repeat(31), ''])
    assert.throws(() => pubkeyBytes(bad, 'actor'), code('BAD_PUBKEY'), `len ${bad.length}`)
  assert.equal(pubkeyBytes(wallet).length, 32)
  assert.equal(pubkeyBytes(ZERO_PUBKEY).length, 32) // all-zero key: 32 characters
  assert.throws(() => base58Decode('2'.repeat(129)), /too long/)
  const sk = nacl.sign.keyPair().secretKey
  assert.deepEqual(base58Decode(enc(sk)), Buffer.from(sk)) // 64-byte secrets (<= 88 chars) still decode
  // an over-long actor that skips the HTTP layer is refused by pubkeyBytes' length check before any decoding
  const chip = await mintChip('long actor')
  await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Register', actor: '2'.repeat(5000) }), code('BAD_PUBKEY'))
})

test('body parsing: lazy body untouched when oversized, nesting capped on every path, typed M-Pesa fields', async () => {
  const { default: tapHandler } = await import('../api/tap.js')
  // POST /api/mpesa?op=stk (the old /api/mpesa/stk is a rewrite to it)
  const { default: mpesaHandler } = await import('../api/mpesa.js')
  const stkHandler = ((req: { url?: string }, res: never) => mpesaHandler(Object.assign(req, { url: '/api/mpesa?op=stk' }) as never, res)) as (req: never, res: never) => unknown
  const json = { 'content-type': 'application/json' }
  const ip = () => '10.5.' + (randomBytes(1)[0] % 250) + '.' + (randomBytes(1)[0] % 250)
  // an oversized declared length is refused before the platform parses anything
  let reads = 0
  const r1 = await call(tapHandler, { headers: { ...json, 'content-length': '4000000' }, ip: ip(), bodyGetter: () => (reads++, {}) })
  assert.equal(r1.json.code, 'TOO_LARGE')
  assert.equal(reads, 0)
  // the platform's parse error becomes BAD_JSON
  const r2 = await call(tapHandler, { headers: json, ip: ip(), bodyGetter: () => { throw new SyntaxError('Unexpected token') } })
  assert.equal(r2.json.code, 'BAD_JSON')
  // deep nesting is a client error, not a 500, with or without Content-Length and on the stream path
  let deep: unknown = 1
  for (let i = 0; i < 7000; i++) deep = [deep]
  const deepBody = { action: 'Check', x: deep }
  const text = `{"action":"Check","x":${'['.repeat(7000)}1${']'.repeat(7000)}}` // built by hand: JSON.stringify overflows here
  for (const r of [
    await call(tapHandler, { headers: { ...json, 'content-length': String(text.length) }, parsed: deepBody, ip: ip() }),
    await call(tapHandler, { headers: json, parsed: deepBody, ip: ip() }),
    await call(tapHandler, { headers: json, body: text, ip: ip() }),
  ]) {
    assert.equal(r.status, 400)
    assert.equal(r.json.code, 'BAD_JSON')
  }
  // a realistic Daraja-shaped body (6 levels) is accepted
  const daraja = { Body: { stkCallback: { CallbackMetadata: { Item: [{ Name: 'Amount', Value: 1 }] } } } }
  assert.equal((await call(tapHandler, { headers: json, parsed: { ...daraja, action: 'Check', uid: '04a1', sig: 'x' }, ip: ip() })).json.code, 'BAD_UID')
  // M-Pesa: phone and amount are read with their types, never coerced from nested values
  const key = Keypair.generate().publicKey.toBase58()
  const stk = (b: Record<string, unknown>) => call(stkHandler, { headers: json, parsed: { sale: key, buyer: key, ...b }, ip: ip() })
  assert.equal((await stk({ phone: [[['0712345678']]], amountKes: 1 })).json.code, 'BAD_REQUEST')
  assert.equal((await stk({ phone: { a: 1 }, amountKes: 1 })).json.code, 'BAD_REQUEST')
  assert.equal((await stk({ phone: '0712345678', amountKes: '650' })).json.code, 'BAD_AMOUNT')
  assert.equal((await stk({ phone: '0712345678', amountKes: [[650]] })).json.code, 'BAD_AMOUNT')
  assert.equal((await stk({ phone: '0712345678', amountKes: 650 })).json.code, 'NEED_TAP') // well-formed: reaches the tap check
  assert.equal((await stk({ phone: 712345678, amountKes: 650 })).json.code, 'NEED_TAP') // numeric phone still accepted
})

test('a real (04) chip verifies through processTap only with its own per-chip key, never the shared deployment key', async () => {
  const { buildSunParams, chipKeys } = await import('../api/_lib/sun.js')
  const uid = Buffer.from('04' + randomBytes(6).toString('hex'), 'hex')
  const good = buildSunParams(chipKeys(sunKeys(), uid), uid, 7)
  const r = await processTap({ picc: good.picc, cmac: good.cmac, action: 'Check' })
  assert.equal(r.counter, 7)
  assert.equal(r.secure, true)
  assert.equal(r.virtual, false)
  assert.equal(r.chipHash, chipHashOf(uid).toString('hex')) // item identity is unchanged by the key scheme
  // a chip personalised with the shared master K_file (the old scheme) is refused
  const shared = buildSunParams(sunKeys(), uid, 8)
  await assert.rejects(processTap({ picc: shared.picc, cmac: shared.cmac, action: 'Check' }), (e: { code?: string; status?: number }) => e.code === 'BAD_CMAC' && e.status === 401)
  // another chip's own key cannot sign for this UID
  const other = Buffer.from('04' + randomBytes(6).toString('hex'), 'hex')
  const cross = buildSunParams(chipKeys(sunKeys(), other), uid, 9)
  await assert.rejects(processTap({ picc: cross.picc, cmac: cross.cmac, action: 'Check' }), code('BAD_CMAC'))
})
