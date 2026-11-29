// Pure helpers behind the seller's sale screen, the buyer's USDC balance and the virtual-chip QR panel, in the default
// wallet-only mode (M-Pesa off): no M-Pesa hold, no KES price re-armed, a scan of a replaced QR code still counts, a
// refresh during a balance read is not dropped and a missing mint is asked again; the DB outage text; the check page's
// "could not check" for a server or RPC outage; and the demo chip picker's first choice.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { payLabels } from '../src/components/buy/prices'
import { cachedFound, serialRunner } from '../src/components/buy/readers'
import { countScan, isNewScan, type QrScanWatch } from '../src/components/qr/qrScan'
import { ApiError, friendlyError, isServiceError } from '../src/lib/errors'
import { defaultSimChip } from '../src/lib/simChips'

const { DELIVERY_WINDOW_SECS, MPESA_GRACE_SECS, SALE_WINDOW_SECS, reopenPrices, sellerHoldSecs } = await import('../src/lib/sale.js')

const t0 = 1_700_000_000
const at = (s: number) => (t0 + s) * 1000
const kesListing = { createdTs: t0, windowSecs: SALE_WINDOW_SECS, priceKes: 1500n, priceUsdc: 12_500_000n }

test('seller hold: none when M-Pesa is off (no M-Pesa payment can exist), as before when it is on', () => {
  const closed = at(SALE_WINDOW_SECS + 60)
  assert.equal(sellerHoldSecs(kesListing, closed, false), 0, 'wallet-only: cancel and change at once')
  assert.equal(sellerHoldSecs(kesListing, closed, true), MPESA_GRACE_SECS - 60)
  assert.equal(sellerHoldSecs(kesListing, closed), MPESA_GRACE_SECS - 60, 'default: M-Pesa may be on')
})

test('seller screen prices: wallet-only shows the USDC price alone; a KES-only listing has nothing payable', () => {
  assert.deepEqual(payLabels(kesListing, false), ['12.5 USDC'])
  assert.deepEqual(payLabels({ ...kesListing, priceUsdc: 0n }, false), [])
  assert.equal(payLabels(kesListing, true)[0].startsWith('KES'), true, 'M-Pesa on: KES first as before')
})

test('reopen: wallet-only drops the KES price of an in-person listing, refuses one without a USDC price, keeps a delivery order price', () => {
  assert.deepEqual(reopenPrices(kesListing, false), { priceKes: 0n, priceUsdc: 12_500_000n })
  assert.equal(reopenPrices({ ...kesListing, priceUsdc: 0n }, false), null, 'nothing a buyer could pay: the form instead')
  assert.deepEqual(reopenPrices(kesListing, true), { priceKes: 1500n, priceUsdc: 12_500_000n })
  assert.deepEqual(reopenPrices({ ...kesListing, priceUsdc: 0n }, true), { priceKes: 1500n, priceUsdc: 0n })
  // a delivery listing must keep the order's prices (the API arms the order only at the ordered price)
  assert.deepEqual(reopenPrices({ ...kesListing, windowSecs: DELIVERY_WINDOW_SECS }, false), { priceKes: 1500n, priceUsdc: 12_500_000n })
})

test('QR panel: a scan of a code already replaced on screen counts (lastUsed rises), once; the code on screen too', () => {
  let w: QrScanWatch = { first: 4, seen: null }
  // the buyer opened code 4 after the panel moved on to 6
  const late = { counter: 6, consumed: false, lastUsed: 4 }
  assert.equal(isNewScan(w, late), true)
  w = countScan(w, late)
  assert.equal(isNewScan(w, late), false, 'counted once')
  assert.equal(isNewScan(w, { counter: 7, consumed: false, lastUsed: 4 }), false, 'the next code, same scan')
  // the code on screen itself
  const direct = { counter: 7, consumed: true, lastUsed: 7 }
  assert.equal(isNewScan(w, direct), true)
  w = countScan(w, direct)
  assert.deepEqual(w, { first: 4, seen: 7 })
  // a tap from before this panel opened (the seller's Sell tap) is not a scan of its codes
  assert.equal(isNewScan({ first: 4, seen: null }, { counter: 4, consumed: false, lastUsed: 3 }), false)
  assert.equal(isNewScan({ first: 4, seen: null }, { counter: 4, consumed: false, lastUsed: null }), false)
})

test('balance reader: a refresh during a read is queued, not dropped; reads never overlap', async () => {
  let calls = 0
  let active = 0
  let maxActive = 0
  let release: (() => void) | null = null
  const run = serialRunner(async () => {
    calls++
    active++
    maxActive = Math.max(maxActive, active)
    await new Promise<void>((r) => (release = r))
    active--
  })
  run()
  run() // "Check your USDC balance again" while the first read is in flight
  run()
  assert.equal(calls, 1)
  release!()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(calls, 2, 'one more read after the first, with what is true by then')
  release!()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(calls, 2)
  assert.equal(maxActive, 1)
  // a failing read does not wedge the runner
  let n = 0
  const failing = serialRunner(async () => {
    n++
    throw new Error('rpc down')
  })
  failing()
  await new Promise((r) => setTimeout(r, 0))
  failing()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(n, 2)
})

test('mint lookup: a found program is cached, a missing mint or a failure is asked again', async () => {
  const cache = new Map<string, Promise<string | null>>()
  let asked = 0
  let answer: string | null = null
  const load = async () => (asked++, answer)
  assert.equal(await cachedFound(cache, 'mint', load), null)
  await new Promise((r) => setTimeout(r, 0))
  answer = 'TokenkegQ'
  assert.equal(await cachedFound(cache, 'mint', load), 'TokenkegQ', 'the null was not kept')
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(await cachedFound(cache, 'mint', load), 'TokenkegQ')
  assert.equal(asked, 2, 'found: cached')
  const failing = new Map<string, Promise<string | null>>()
  await assert.rejects(cachedFound(failing, 'm', async () => Promise.reject(new Error('rpc'))))
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(failing.size, 0)
})

test('a database outage tells the user to try again, not to call the operator', () => {
  const msg = friendlyError(new ApiError('DB_UNAVAILABLE', 'The database is not reachable just now. Try again in a moment.'))
  assert.match(msg, /try again/i)
  assert.doesNotMatch(msg, /operator|settings/i)
  assert.match(friendlyError(new ApiError('MISCONFIGURED', 'x')), /operator/)
})

test('check page: a server or RPC outage reads "could not check right now" with a retry, never "the tap was rejected"', () => {
  for (const c of ['RPC_UNAVAILABLE', 'RPC_ERROR', 'MISCONFIGURED', 'STORE_REQUIRED', 'DB_UNAVAILABLE', 'RATE_LIMITED', 'INTERNAL', 'NETWORK', 'BAD_RESPONSE'])
    assert.equal(isServiceError(new ApiError(c, 'x')), true, c)
  for (const c of ['BAD_CMAC', 'BAD_PICC', 'BAD_SIG', 'REPLAY', 'STALE_COUNTER', 'HANDOFF_EXPIRED', 'SIM_DISABLED', 'ITEM_MISMATCH'])
    assert.equal(isServiceError(new ApiError(c, 'x')), false, c)
  assert.equal(isServiceError(new Error('RPC_UNAVAILABLE')), false)
  const page = readFileSync(new URL('../src/pages/CheckPage.tsx', import.meta.url), 'utf8')
  const service = page.slice(page.indexOf('if (err && serviceErr)'), page.indexOf('  if (err)\n'))
  assert.match(service, /title="COULD NOT CHECK"/)
  assert.match(service, /says nothing about the chip/)
  assert.match(service, /onClick=\{retry\}>Try again</)
  assert.doesNotMatch(service, /rejected/)
  assert.match(page, /service: isServiceError\(e\)/)
  assert.match(page, /taps\.delete\(query\)/, 'a retry asks the API again with the same link (the refused tap was not claimed)')
  // BAD_PICC has the app's own text, with the TagiFi name (it used to fall back to the API's "Halisi" message)
  assert.match(friendlyError(new ApiError('BAD_PICC', 'Not a valid Halisi chip tap (PICC data)')), /TagiFi/)
  assert.doesNotMatch(friendlyError(new ApiError('BAD_PICC', 'Not a valid Halisi chip tap (PICC data)')), /Halisi/)
})

test('demo chip picker: the bound item, then a chip minted here, then a GENUINE item\'s chip; never just whoever minted last', () => {
  const chip = (uid: string, chipHash: string, createdAt: number) => ({ uid, chipHash, createdAt })
  const demo = chip('fe0000000000a1', 'aa'.repeat(32), 1)
  const mineOld = chip('fe0000000000b1', 'bb'.repeat(32), 2)
  const mineNew = chip('fe0000000000b2', 'b2'.repeat(32), 3)
  const strangers = chip('fe0000000000c1', 'cc'.repeat(32), 4) // newest, minted by someone else, any label
  const chips = [demo, mineOld, mineNew, strangers]
  const genuine = new Set([demo.chipHash])
  assert.equal(defaultSimChip(chips), '', 'nothing known: the visitor chooses')
  assert.equal(defaultSimChip(chips, { genuineChipHashes: genuine }), demo.uid, 'a GENUINE item, not the newest chip')
  assert.equal(defaultSimChip(chips, { genuineChipHashes: genuine, mine: [mineOld.uid, mineNew.uid] }), mineNew.uid, 'the newest chip minted here')
  assert.equal(defaultSimChip([...chips].reverse(), { mine: [mineOld.uid, mineNew.uid.toUpperCase()] }), mineNew.uid, 'any list order, any case')
  assert.equal(defaultSimChip(chips, { mine: [mineNew.uid], itemChipHash: demo.chipHash.toUpperCase() }), demo.uid, 'a dialog bound to an item: its chip')
  assert.equal(defaultSimChip(chips, { mine: ['fe00000000dead'], itemChipHash: 'dd'.repeat(32) }), '', 'unknown chips are never picked')
  const picker = readFileSync(new URL('../src/components/SimChipPicker.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(picker, /chips\[chips\.length - 1\]/)
  assert.match(picker, /defaultSimChip\(chips, \{ itemChipHash: bound\?\.chipHash, mine, genuineChipHashes: genuine \}\)/)
  assert.match(readFileSync(new URL('../src/components/TapDialog.tsx', import.meta.url), 'utf8'), /<SimChipPicker disabled=\{busy\} onUrl=\{verify\} item=\{item\} \/>/)
})
