// The product's words are plain English: the old Swahili tagline "ni halisi" ("it is genuine") must not come back in
// anything a user sees (pages, components, API errors and messages, the page head, the PWA manifest). Internal
// identifiers keep the old name halisi (HALISI_* variables, halisi:* storage keys, --halisi-* CSS variables, the
// HALISI-CHIP / HALISI-SDMFILE domains, the halisi program and IDL, 'Halisi photo v1'): they never put "ni" and
// "halisi" side by side as two words, so they do not match.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NotifyEvent } from '../shared/api-contract'
import { renderTemplate } from '../api/_lib/integrations/messaging/templates.js'
import { buildShortCaptions, shortRefusal } from '../src/lib/short/captions'

const APP = fileURLToPath(new URL('..', import.meta.url))
const TEXT_FILE = /\.(tsx?|jsx?|mjs|cjs|css|html|json|webmanifest|sql|txt)$/

/**
 * "ni halisi" as two words, in any case: apart by white space (\s covers the no-break space), &nbsp;, markup
 * (<i>Ni</i> halisi) or a JSX {' '}. Not inside an identifier (ni_halisi, ni-halisi, niHalisi, uni halisi).
 */
const NI_HALISI = /\bni(?:\s|&nbsp;|<\/?[a-z][^<>]*>|\{\s*(['"`])\s*\1\s*\})+halisi\b/gi

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (TEXT_FILE.test(name)) out.push(p)
  }
  return out
}

/** "file:line: text" for every "ni halisi" in the file. */
function hits(file: string): string[] {
  const src = readFileSync(file, 'utf8')
  return [...src.matchAll(NI_HALISI)].map((m) => {
    const line = src.slice(0, m.index).split('\n').length
    return `${relative(APP, file)}:${line}: ${m[0]}`
  })
}

test('the "ni halisi" check finds the phrase in copy and leaves identifiers alone', () => {
  for (const s of ['Ni halisi - it is genuine', 'TagiFi, ni halisi', '<i>Ni halisi</i>', '<i>Ni</i> halisi', 'ni&nbsp;halisi', 'NI\u00a0HALISI', "Ni{' '}halisi", 'ni\n  halisi'])
    assert.equal([...s.matchAll(NI_HALISI)].length, 1, s)
  for (const s of ['HALISI_ENABLE_SIM', "'halisi:signed-in'", 'var(--halisi-focus)', 'HALISI-SDMFILE', 'ni_halisi', 'ni-halisi', 'niHalisi', 'uni halisi', 'Halisi photo v1', 'programs/halisi', 'it is genuine'])
    assert.equal([...s.matchAll(NI_HALISI)].length, 0, s)
})

test('no "ni halisi" in app/src, app/api, index.html or the PWA manifest: the product says it in English', () => {
  const files = [...walk(join(APP, 'src')), ...walk(join(APP, 'api')), join(APP, 'index.html'), join(APP, 'public', 'manifest.webmanifest')]
  assert.ok(files.length > 100, `scanned ${files.length} files`)
  assert.ok(files.some((f) => f.endsWith(join('src', 'App.tsx'))) && files.some((f) => f.endsWith(join('messaging', 'templates.ts'))))
  const found = files.flatMap(hits)
  assert.deepEqual(found, [], `Swahili tagline in product copy; write it in English (e.g. "it is genuine"):\n${found.join('\n')}`)
})

/**
 * Common Swahili words, whole words in any case. Left out on purpose: "pesa" (M-Pesa, a product name), "boda" (the
 * category matcher reads what users type), "halisi" (the internal identifiers above), and words that are also English
 * ("pole").
 */
const SWAHILI = /\b(?:karibu|asante|sawa|habari|jambo|hakuna|tafadhali|rafiki|nunua|kweli|hakika|ndiyo|hapana|mambo|kwaheri|nzuri|haraka|shikamoo)\b/gi

test('no other common Swahili words in the product either', () => {
  for (const s of ['Karibu!', 'Asante sana', "'sawa'", 'Habari yako', 'Hakuna matata', 'nunua sasa']) assert.ok(new RegExp(SWAHILI.source, 'i').test(s), s)
  for (const s of ['M-Pesa', 'boda boda', 'HALISI_ENABLE_SIM', 'sawant', 'Jamboree', 'pole']) assert.ok(!new RegExp(SWAHILI.source, 'i').test(s), s)
  const files = [...walk(join(APP, 'src')), ...walk(join(APP, 'api')), join(APP, 'index.html'), join(APP, 'public', 'manifest.webmanifest')]
  const found = files.flatMap((file) => {
    const src = readFileSync(file, 'utf8')
    return [...src.matchAll(SWAHILI)].map((m) => `${relative(APP, file)}:${src.slice(0, m.index).split('\n').length}: ${m[0]}`)
  })
  assert.deepEqual(found, [], `Swahili in product copy; write it in English:\n${found.join('\n')}`)
})

test('what TagiFi sends and records carries no Swahili: messages, the short video, the login modal, the header', () => {
  // every event: a new one fails the typecheck until it is listed here
  const EVENTS: Record<NotifyEvent, true> = {
    order_created: true, order_armed: true, courier_booked: true, picked_up: true, at_door: true, paid: true, completed: true,
    delivered: true, cancelled: true, returned: true, kyb_result: true, biz_review: true,
  }
  for (const ev of Object.keys(EVENTS) as NotifyEvent[])
    for (const to of ['buyer', 'seller', 'business'] as const) {
      const t = renderTemplate(ev, { item: 'Phone', price: '25 USDC', link: 'https://x', status: 'ok', note: 'n', pay: 'USDC from your wallet', to })
      assert.doesNotMatch(t, /halisi/i, `${ev} to ${to}: ${t}`)
    }
  // transactional only: buyer and seller both get it, so no claim about the item
  assert.equal(renderTemplate('completed', { item: 'Phone' }), 'TagiFi: ownership of Phone moved to the buyer on-chain.')

  const captions = buildShortCaptions({ name: 'Phone', verdict: 'genuine', stolen: false, stolenTs: 0, listed: true, issuerName: 'Shop', transferCount: 2, priceUsdc: 25_000_000n, locale: 'en-US' })
  for (const c of captions) assert.doesNotMatch(c.text, /halisi/i, c.text)
  for (const v of ['stolen', 'unapproved', 'unknown'] as const) assert.doesNotMatch(shortRefusal({ verdict: v, stolen: v === 'stolen' }) ?? '', /halisi/i)

  // Privy's modal wording (sign-up and log-in) and the header tagline next to the logo
  const privy = readFileSync(join(APP, 'src', 'auth', 'PrivyAuth.tsx'), 'utf8')
  const copy = privy.slice(privy.indexOf('const COPY'), privy.indexOf('}\n', privy.indexOf('const COPY')))
  assert.match(copy, /loginMessage: 'Welcome back\. Check, buy and sell genuine goods\.'/)
  assert.doesNotMatch(copy, /halisi/i)
  const app = readFileSync(join(APP, 'src', 'App.tsx'), 'utf8')
  assert.match(app, />know it’s genuine<\/Typography>/)
})
