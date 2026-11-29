import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The promo video maker (#/short) is a seller's tool: buyers never see its button, and its page refuses them.
const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

test('the item page shows "Make a promo video" only to the owner or the managing issuer', () => {
  const item = src('pages/ItemPage.tsx')
  assert.match(item, /if \(verdict === 'genuine' && \(mine \|\| isIssuer\)\)\s*actions\.push\(\s*<PillButton key="promo"/)
})

test('the promo page refuses anyone who is not the owner or the managing issuer', () => {
  const page = src('pages/ShortPage.tsx')
  assert.match(page, /const manager = !!item && !!publicKey && \(item\.owner\.equals\(publicKey\) \|\| \(item\.issuer\.equals\(publicKey\) && issuerMaySetPhoto\(item, issuer\)\)\)/)
  assert.match(page, /if \(!manager\)/)
  assert.match(page, /Only the item’s owner can make its promo video\./)
  // the refusal comes before the video is offered
  assert.ok(page.indexOf('if (!manager)') < page.indexOf('<ShortVideo'))
})
