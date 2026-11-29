// The short video's script (app/src/lib/short/captions.ts) and file helpers (app/src/lib/short/media.ts): captions are
// on-chain facts only, in a fixed order and inside the 15 s video; non-GENUINE items get no video.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BRAND_TEXT,
  CLEAN_TEXT,
  CTA_TEXT,
  GENUINE_TEXT,
  VERIFY_TEXT,
  ISSUER_MAX,
  NAME_MAX,
  SHORT_END_FROM,
  SHORT_MODEL_FROM,
  SHORT_SECONDS,
  ShortRefusedError,
  buildShortCaptions,
  captionAlpha,
  cleanText,
  shortRefusal,
  shortSegments,
  shortShareText,
  truncate,
  type ShortFacts,
} from '../src/lib/short/captions'
import { SHORT_MIME_TYPES, pickShortMime, shortExt, shortFilename, shortSlug, whatsappShareUrl } from '../src/lib/short/media'

const genuine: ShortFacts = {
  name: 'Sony WH-1000XM5 headphones',
  verdict: 'genuine',
  stolen: false,
  issuerName: 'Westlands Electronics',
  transferCount: 2,
  stolenTs: 0,
  listed: true,
  priceUsdc: 25_000_000n,
  locale: 'en-US',
}

test('short captions: name, genuine, issuer, owner, theft report, then price, call to action and brand', () => {
  const c = buildShortCaptions(genuine)
  assert.deepEqual(
    c.map((x) => x.kind),
    ['name', 'genuine', 'issuer', 'owner', 'clean', 'price', 'cta', 'brand'],
  )
  assert.deepEqual(
    c.map((x) => x.text),
    ['Sony WH-1000XM5 headphones', GENUINE_TEXT, 'Registered by Westlands Electronics', 'Owner #2', CLEAN_TEXT, '25 USDC', CTA_TEXT, BRAND_TEXT],
  )
  assert.equal(GENUINE_TEXT, 'Genuine · verified on Solana')
  assert.equal(CTA_TEXT, 'Scan the chip to buy · pay in person')
  // in order of appearance
  for (let i = 1; i < c.length; i++) assert.ok(c[i].t0 >= c[i - 1].t0, `${c[i].kind} starts after ${c[i - 1].kind}`)
})

test('short captions: every caption lies within 0..15 s; facts before the end card, the end card after 11 s', () => {
  for (const f of [genuine, { ...genuine, issuerName: null, transferCount: null, priceUsdc: null }, { ...genuine, name: '' }]) {
    const c = buildShortCaptions(f)
    for (const x of c) {
      assert.ok(x.t0 >= 0 && x.t1 <= SHORT_SECONDS, `${x.kind} ${x.t0}..${x.t1}`)
      assert.ok(x.t1 > x.t0, `${x.kind} lasts`)
      const end = x.kind === 'price' || x.kind === 'cta' || x.kind === 'brand'
      if (end) assert.ok(x.t0 >= SHORT_END_FROM && x.t1 === SHORT_SECONDS, `${x.kind} on the end card`)
      else assert.ok(x.t1 <= SHORT_END_FROM, `${x.kind} before the end card`)
    }
    // the rotating facts follow one another without overlapping
    const facts = c.filter((x) => x.kind === 'issuer' || x.kind === 'owner' || x.kind === 'clean')
    for (let i = 1; i < facts.length; i++) assert.ok(facts[i].t0 >= facts[i - 1].t1, 'no overlap')
    // "No theft report" for a GENUINE item never reported (stolenTs 0), and the last fact stays as long as the GENUINE line
    assert.ok(facts.some((x) => x.kind === 'clean'))
    assert.equal(facts.at(-1)!.t1, c.find((x) => x.kind === 'genuine')!.t1)
  }
})

test('short captions: refused for every verdict but GENUINE, with the reason', () => {
  for (const verdict of ['stolen', 'unapproved', 'unknown'] as const) {
    const f = { ...genuine, verdict, stolen: verdict === 'stolen' }
    assert.throws(
      () => buildShortCaptions(f),
      (e: unknown) => e instanceof ShortRefusedError && e.verdict === verdict && e.message === shortRefusal(f) && /only of genuine items/.test(e.message),
      verdict,
    )
    assert.ok(shortRefusal(f))
  }
  assert.match(shortRefusal({ verdict: 'stolen', stolen: true })!, /reported stolen/)
  assert.match(shortRefusal({ verdict: 'unapproved', stolen: false })!, /not approved/)
  assert.match(shortRefusal({ verdict: 'unknown', stolen: false })!, /not registered/)
  // a stolen flag always wins, whatever the verdict says
  assert.throws(() => buildShortCaptions({ ...genuine, stolen: true }), (e: unknown) => e instanceof ShortRefusedError && e.verdict === 'stolen')
  assert.equal(shortRefusal(genuine), null)
})

test('short captions: unknown facts are left out, never guessed', () => {
  // no issuer name, no owner count, no USDC price, theft-report status and listing unknown
  const bare = buildShortCaptions({ name: 'Desk lamp', verdict: 'genuine', stolen: false })
  assert.deepEqual(
    bare.map((x) => x.kind),
    ['name', 'genuine', 'cta', 'brand'],
  )
  assert.ok(!bare.some((x) => /USDC|Owner|Registered by|theft|to buy/.test(x.text)))
  assert.equal(bare.find((x) => x.kind === 'cta')?.text, VERIFY_TEXT)
  // blank issuer name, 0 / fractional / negative owner counts, zero price
  for (const extra of [{ issuerName: '   ' }, { transferCount: 0 }, { transferCount: 1.5 }, { transferCount: -1 }, { priceUsdc: 0n }]) {
    const c = buildShortCaptions({ ...genuine, ...extra })
    if ('issuerName' in extra) assert.ok(!c.some((x) => x.kind === 'issuer'))
    if ('transferCount' in extra) assert.ok(!c.some((x) => x.kind === 'owner'))
    if ('priceUsdc' in extra) assert.ok(!c.some((x) => x.kind === 'price'))
  }
  // Owner #1 right after registration
  assert.equal(buildShortCaptions({ ...genuine, transferCount: 1 }).find((x) => x.kind === 'owner')?.text, 'Owner #1')
  // exact USDC amounts, never rounded
  assert.equal(buildShortCaptions({ ...genuine, priceUsdc: 1_249_994_999n }).find((x) => x.kind === 'price')?.text, '1,249.994999 USDC')
  // a blank name: no title, the rest stays
  const noName = buildShortCaptions({ ...genuine, name: ' \n ' })
  assert.ok(!noName.some((x) => x.kind === 'name'))
  assert.equal(noName[0].kind, 'genuine')
})

test('short captions: long names and issuers end with an ellipsis; hidden characters are removed', () => {
  const long = 'Very long name of a mountain bike with many extras and a bell'.repeat(4)
  const name = buildShortCaptions({ ...genuine, name: long }).find((x) => x.kind === 'name')!.text
  assert.ok(Array.from(name).length <= NAME_MAX, name)
  assert.ok(name.endsWith('…'))
  assert.ok(long.startsWith(name.slice(0, -1)))
  const issuer = buildShortCaptions({ ...genuine, issuerName: 'X'.repeat(80) }).find((x) => x.kind === 'issuer')!.text
  assert.equal(issuer, `Registered by ${'X'.repeat(ISSUER_MAX - 1)}…`)
  // emoji stay whole (no broken surrogate pair at the cut)
  const emoji = truncate('🚲'.repeat(50), 10)
  assert.equal(emoji, `${'🚲'.repeat(9)}…`)
  assert.equal(truncate('short', 10), 'short')
  // a name exactly at the limit is kept as it is
  assert.equal(truncate('a'.repeat(NAME_MAX), NAME_MAX), 'a'.repeat(NAME_MAX))
  // newlines, control and bidi characters
  assert.equal(cleanText('Desk\nlamp\u202e  \u0007 blue'), 'Desk lamp blue')
  assert.equal(buildShortCaptions({ ...genuine, name: 'Lamp\u202egnp.exe' }).find((x) => x.kind === 'name')!.text, 'Lamp gnp.exe')
})

test('short segments: photo, 3D turn, end card; without a model the photo runs to 11 s', () => {
  assert.deepEqual(shortSegments(true), { photo: { t0: 0, t1: SHORT_MODEL_FROM }, model: { t0: SHORT_MODEL_FROM, t1: SHORT_END_FROM }, end: { t0: SHORT_END_FROM, t1: SHORT_SECONDS } })
  assert.deepEqual(shortSegments(false), { photo: { t0: 0, t1: SHORT_END_FROM }, model: null, end: { t0: SHORT_END_FROM, t1: SHORT_SECONDS } })
  assert.equal(SHORT_MODEL_FROM, 5)
  assert.equal(SHORT_END_FROM, 11)
  assert.equal(SHORT_SECONDS, 15)
})

test('short captions: fade in and out, end-card captions stay to the last frame', () => {
  const c = { t0: 2, t1: 4 }
  assert.equal(captionAlpha(c, 1.9), 0)
  assert.equal(captionAlpha(c, 2), 0)
  assert.ok(captionAlpha(c, 2.1) > 0 && captionAlpha(c, 2.1) < 1)
  assert.equal(captionAlpha(c, 3), 1)
  assert.ok(captionAlpha(c, 3.9) < 1)
  assert.equal(captionAlpha(c, 4.01), 0)
  assert.equal(captionAlpha({ t0: 12, t1: SHORT_SECONDS }, SHORT_SECONDS), 1)
})

test('short share text: name, GENUINE line and price from the captions', () => {
  assert.equal(shortShareText(buildShortCaptions(genuine)), `Sony WH-1000XM5 headphones — ${GENUINE_TEXT} — 25 USDC`)
  assert.equal(shortShareText(buildShortCaptions({ ...genuine, priceUsdc: null })), `Sony WH-1000XM5 headphones — ${GENUINE_TEXT}`)
})

test('short media: MP4 first, then WebM; file names and the WhatsApp link', () => {
  assert.equal(SHORT_MIME_TYPES[0], 'video/mp4;codecs=avc1.42E01E')
  // Safari
  assert.equal(pickShortMime((t) => t === 'video/mp4'), 'video/mp4')
  // Chrome without MP4 recording
  assert.equal(pickShortMime((t) => t.startsWith('video/webm')), 'video/webm;codecs=vp9')
  assert.equal(pickShortMime((t) => t === 'video/webm;codecs=vp8' || t === 'video/webm'), 'video/webm;codecs=vp8')
  assert.equal(pickShortMime(() => true), 'video/mp4;codecs=avc1.42E01E')
  assert.equal(pickShortMime(() => false), null)
  assert.equal(
    pickShortMime(() => {
      throw new Error('no')
    }),
    null,
  )
  assert.equal(shortExt('video/mp4;codecs=avc1.42E01E'), 'mp4')
  assert.equal(shortExt('video/webm;codecs=vp9'), 'webm')
  assert.equal(shortSlug('Sony WH-1000XM5 Kopfhörer!'), 'sony-wh-1000xm5-kopfhorer')
  assert.equal(shortSlug('🚲🚲'), 'item')
  assert.ok(shortSlug('a b '.repeat(40)).length <= 40)
  assert.ok(!shortSlug('a b '.repeat(40)).endsWith('-'))
  assert.equal(shortFilename('Desk lamp', 'video/mp4'), 'tagifi-desk-lamp-short.mp4')
  assert.equal(shortFilename('Desk lamp', 'video/webm;codecs=vp8'), 'tagifi-desk-lamp-short.webm')
  const wa = whatsappShareUrl('Desk lamp — Genuine · verified on Solana', 'https://app.example/#/item?a=abc')
  assert.ok(wa.startsWith('https://wa.me/?text='))
  assert.equal(decodeURIComponent(wa.slice('https://wa.me/?text='.length)), 'Desk lamp — Genuine · verified on Solana https://app.example/#/item?a=abc')
})

test('short captions: "No theft report" only for an item never reported; a recovered item keeps its report on chain', () => {
  // report_stolen sets stolen_ts; mark_recovered makes the item Active (GENUINE) again but keeps stolen_ts and the hash
  const recovered = buildShortCaptions({ ...genuine, stolen: false, stolenTs: 1_700_000_000 })
  assert.ok(!recovered.some((x) => x.kind === 'clean' || x.text === CLEAN_TEXT), 'no clean-history claim the chain contradicts')
  assert.deepEqual(recovered.map((x) => x.kind), ['name', 'genuine', 'issuer', 'owner', 'price', 'cta', 'brand'])
  for (const stolenTs of [undefined, null, -1, Number.NaN]) assert.ok(!buildShortCaptions({ ...genuine, stolenTs }).some((x) => x.kind === 'clean'), String(stolenTs))
  assert.equal(buildShortCaptions({ ...genuine, stolenTs: 0 }).find((x) => x.kind === 'clean')?.text, CLEAN_TEXT)
})

test('short captions: only a listed item ends with the price and "Scan the chip to buy"; any other with "Verify it"', () => {
  const unlisted = buildShortCaptions({ ...genuine, listed: false })
  assert.ok(!unlisted.some((x) => x.kind === 'price' || x.text === CTA_TEXT), 'no buy claim for an item nobody sells')
  assert.equal(unlisted.find((x) => x.kind === 'cta')?.text, VERIFY_TEXT)
  // a price passed without a listing is still not shown
  assert.ok(!buildShortCaptions({ ...genuine, listed: undefined, priceUsdc: 5_000_000n }).some((x) => x.kind === 'price'))
  const listed = buildShortCaptions(genuine)
  assert.equal(listed.find((x) => x.kind === 'cta')?.text, CTA_TEXT)
  assert.equal(listed.find((x) => x.kind === 'price')?.text, '25 USDC')
  // listed without a USDC price: how to buy, but no price
  const noPrice = buildShortCaptions({ ...genuine, priceUsdc: 0n })
  assert.deepEqual([noPrice.some((x) => x.kind === 'price'), noPrice.find((x) => x.kind === 'cta')?.text], [false, CTA_TEXT])
})
