import test from 'node:test'
import assert from 'node:assert/strict'
import { aesCmac } from '../api/_lib/cmac.js'
import { buildSunParams, chipKeys, decryptPicc, diversifyAes128, sdmMac, sessionMacKey, verifyChipTap, verifySun } from '../api/_lib/sun.js'
import { buildPayMessage, buildTapMessage, PAY_FIELDS, PAY_LEN, parsePayMessage, parseTapMessage, TAP_FIELDS, TAP_LEN } from '../api/_lib/attestation.js'
import { base58Decode, base58Encode, chipHashOf } from '../api/_lib/util.js'

const hex = (s: string) => Buffer.from(s.replace(/\s/g, ''), 'hex')
const KEY = hex('2b7e1516 28aed2a6 abf71588 09cf4f3c')
const M = hex(
  '6bc1bee22e409f96e93d7e117393172a ae2d8a571e03ac9c9eb76fac45af8e51 30c81c46a35ce411e5fbc1191a0a52ef f69f2445df4f9b17ad2b417be66c3710',
)

test('AES-CMAC RFC 4493 vectors', () => {
  assert.equal(aesCmac(KEY, M.subarray(0, 0)).toString('hex'), 'bb1d6929e95937287fa37d129b756746')
  assert.equal(aesCmac(KEY, M.subarray(0, 16)).toString('hex'), '070a16b46b4d4144f79bdd9dd04a287c')
  assert.equal(aesCmac(KEY, M.subarray(0, 40)).toString('hex'), 'dfa66747de9ae63030ca32611497c827')
  assert.equal(aesCmac(KEY, M.subarray(0, 64)).toString('hex'), '51f0bebf7e3b9d92fc49741779363cfe')
})

const zero = { meta: Buffer.alloc(16), file: Buffer.alloc(16) }

test('NXP NTAG 424 DNA SUN known vector (AN12196, zero keys)', () => {
  const p = decryptPicc(zero, 'EF963FF7828658A599F3041510671E88')
  assert.equal(p.uid.toString('hex'), '04de5f1eacc040')
  assert.equal(p.counter, 61)
  // SV2 = 3CC3 0001 0080 || UID || SDMReadCtr (LSB first) -> KSesSDMFileReadMAC from the application note
  assert.equal(sessionMacKey(zero, p.uid, p.counter).toString('hex'), '3fb5f6e3a807a03d5e3570ace393776f')
  assert.equal(sdmMac(zero, p.uid, p.counter).toString('hex'), '94eed9ee65337086')
  assert.deepEqual(verifySun(zero, 'EF963FF7828658A599F3041510671E88', '94EED9EE65337086').counter, 61)
})

test('SUN simulator round trip and tamper detection', () => {
  const keys = { meta: Buffer.from('00112233445566778899aabbccddeeff', 'hex'), file: Buffer.from('ffeeddccbbaa99887766554433221100', 'hex') }
  const uid = Buffer.from('fe010203040506', 'hex')
  for (const ctr of [0, 1, 255, 256, 70000, 0xffffff]) {
    const { picc, cmac } = buildSunParams(keys, uid, ctr)
    const r = verifySun(keys, picc, cmac)
    assert.equal(r.counter, ctr)
    assert.equal(r.uid.toString('hex'), uid.toString('hex'))
  }
  const { picc, cmac } = buildSunParams(keys, uid, 5)
  const bad = (cmac[0] === '0' ? '1' : '0') + cmac.slice(1)
  assert.throws(() => verifySun(keys, picc, bad), /CMAC/)
  assert.throws(() => verifySun(zero, picc, cmac)) // wrong keys
})

test('tap attestation layout is 116 bytes', () => {
  const item = Buffer.alloc(32, 1), chip = chipHashOf(Buffer.from('fe010203040506', 'hex')), actor = Buffer.alloc(32, 3)
  const m = buildTapMessage({ action: 'Buy', item, chipHash: chip, counter: 0x01020304, actor, slot: 0x1122334455667788n })
  assert.equal(m.length, TAP_LEN)
  assert.equal(m.subarray(0, 7).toString('ascii'), 'HLS1TAP')
  assert.equal(m[7], 2)
  assert.deepEqual(m.subarray(8, 40), item)
  assert.deepEqual(m.subarray(40, 72), chip)
  assert.deepEqual([...m.subarray(72, 76)], [4, 3, 2, 1])
  assert.deepEqual(m.subarray(76, 108), actor)
  assert.equal(m.readBigUInt64LE(108), 0x1122334455667788n)
})

test('payment attestation layout is 119 bytes', () => {
  const sale = Buffer.alloc(32, 7), rh = Buffer.alloc(32, 8), buyer = Buffer.alloc(32, 9)
  const m = buildPayMessage({ sale, amountKes: 12500, receiptHash: rh, buyer, slot: 42 })
  assert.equal(m.length, PAY_LEN)
  assert.equal(m.subarray(0, 7).toString('ascii'), 'HLS1PAY')
  assert.deepEqual(m.subarray(7, 39), sale)
  assert.equal(m.readBigUInt64LE(39), 12500n)
  assert.deepEqual(m.subarray(47, 79), rh)
  assert.deepEqual(m.subarray(79, 111), buyer)
  assert.equal(m.readBigUInt64LE(111), 42n)
})

test('attestation parsers read back what the builders wrote; the named offsets match the layout above', async () => {
  const item = Buffer.alloc(32, 1), chip = Buffer.alloc(32, 2), actor = Buffer.alloc(32, 3)
  const tap = buildTapMessage({ action: 'Transfer', item, chipHash: chip, counter: 77, actor, slot: 123456789n })
  assert.deepEqual(parseTapMessage(tap), { action: 1, item, chipHash: chip, counter: 77, actor, slot: 123456789n })
  assert.deepEqual(TAP_FIELDS, { action: 7, item: 8, chipHash: 40, counter: 72, actor: 76, slot: 108 })
  assert.equal(parseTapMessage(tap.subarray(0, 115)), null)
  assert.equal(parseTapMessage(Buffer.concat([Buffer.from('HLS1PAY'), tap.subarray(7)])), null)
  const sale = Buffer.alloc(32, 7), rh = Buffer.alloc(32, 8), buyer = Buffer.alloc(32, 9)
  const pay = buildPayMessage({ sale, amountKes: 650, receiptHash: rh, buyer, slot: 5 })
  assert.deepEqual(parsePayMessage(pay), { sale, amountKes: 650n, receiptHash: rh, buyer, slot: 5n })
  assert.deepEqual(PAY_FIELDS, { sale: 7, amountKes: 39, receiptHash: 47, buyer: 79, slot: 111 })
  assert.equal(parsePayMessage(tap), null)
  // the app reads receipt_hash at the same offset (app/src/lib/attest.ts)
  const client = await import('../src/lib/attest')
  assert.deepEqual([client.PAY_LEN, client.PAY_RECEIPT_HASH_OFFSET], [PAY_LEN, PAY_FIELDS.receiptHash])
})

test('base58 round trip', () => {
  const b = Buffer.concat([Buffer.alloc(2), Buffer.from('deadbeef', 'hex')])
  assert.deepEqual(base58Decode(base58Encode(b)), b)
  assert.equal(base58Encode(Buffer.alloc(32)), '11111111111111111111111111111111')
})

test('frontend pure-JS SHA-256 matches node:crypto (serial / police report hashes)', async () => {
  const { sha256 } = await import('../src/lib/sha256')
  const { createHash } = await import('node:crypto')
  for (const n of [0, 1, 3, 55, 56, 63, 64, 65, 119, 120, 1000]) {
    const d = Buffer.alloc(n, n % 251)
    assert.equal(Buffer.from(sha256(d)).toString('hex'), createHash('sha256').update(d).digest('hex'), `len ${n}`)
  }
})

test('frontend Ed25519 instruction has the layout the program parses (u16::MAX indexes)', async () => {
  const { attestationIx, receiptHashOf } = await import('../src/lib/attest')
  const msg = buildPayMessage({ sale: Buffer.alloc(32, 7), amountKes: 650, receiptHash: Buffer.alloc(32, 8), buyer: Buffer.alloc(32, 9), slot: 5 })
  const att = { message: msg.toString('base64'), signature: Buffer.alloc(64, 1).toString('base64'), pubkey: base58Encode(Buffer.alloc(32, 2)) }
  const ix = attestationIx(att)
  const d = ix.data
  assert.equal(ix.programId.toBase58(), 'Ed25519SigVerify111111111111111111111111111')
  assert.equal(d[0], 1)
  const u16 = (o: number) => d.readUInt16LE(o)
  assert.deepEqual([u16(4), u16(8), u16(14)], [0xffff, 0xffff, 0xffff])
  assert.deepEqual(d.subarray(u16(6), u16(6) + 32), Buffer.alloc(32, 2))
  assert.deepEqual(d.subarray(u16(2), u16(2) + 64), Buffer.alloc(64, 1))
  assert.equal(u16(12), PAY_LEN)
  assert.deepEqual(d.subarray(u16(10), u16(10) + u16(12)), msg)
  assert.deepEqual(Buffer.from(receiptHashOf(att)), Buffer.alloc(32, 8))
})

test('per-chip keys: NXP AN10922 AES-128 diversification vector', () => {
  // AN10922 section 2.2.1: M = UID 04782E21801D80 || AID 3042F5 || system identifier "NXP Abu"
  const k = diversifyAes128(hex('00112233445566778899AABBCCDDEEFF'), hex('04782E21801D803042F54E585020416275'))
  assert.equal(k.toString('hex').toUpperCase(), 'A8DD63A3B89D54B37CA802473FDA9175')
  // outside 16..31 bytes plain CMAC padding would differ from AN10922, so those inputs are refused
  assert.throws(() => diversifyAes128(Buffer.alloc(16), Buffer.alloc(15)))
  assert.throws(() => diversifyAes128(Buffer.alloc(16), Buffer.alloc(32)))
  assert.throws(() => diversifyAes128(Buffer.alloc(15), Buffer.alloc(20)))
})

test('per-chip keys: each chip signs with its own key; shared-key and cross-chip taps are refused', () => {
  const deployment = { meta: hex('00112233445566778899aabbccddeeff'), file: hex('ffeeddccbbaa99887766554433221100') }
  const a = hex('04a1b2c3d4e5f6')
  const b = hex('04a1b2c3d4e5f7')
  const ka = chipKeys(deployment, a)
  const kb = chipKeys(deployment, b)
  assert.ok(ka.meta.equals(deployment.meta) && kb.meta.equals(deployment.meta)) // K_meta stays shared
  assert.ok(!ka.file.equals(kb.file) && !ka.file.equals(deployment.file)) // K_file never leaves the server as-is
  // a chip personalised with its own key verifies
  const t = buildSunParams(ka, a, 42)
  assert.equal(verifyChipTap(deployment, t.picc, t.cmac).counter, 42)
  // a tap signed with the shared master K_file (the old scheme) is refused
  const old = buildSunParams(deployment, a, 43)
  assert.throws(() => verifyChipTap(deployment, old.picc, old.cmac), (e: { code?: string }) => e.code === 'BAD_CMAC')
  // chip B's key cannot sign for chip A, and a PICC claiming B with A's CMAC fails too
  const forged = buildSunParams(kb, a, 44)
  assert.throws(() => verifyChipTap(deployment, forged.picc, forged.cmac), (e: { code?: string }) => e.code === 'BAD_CMAC')
  const swapped = buildSunParams(ka, b, 45)
  assert.throws(() => verifyChipTap(deployment, swapped.picc, swapped.cmac), (e: { code?: string }) => e.code === 'BAD_CMAC')
})
