import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The section tabs (src/navTabs.ts): the ledger is for the admin wallet only, the Business tab for business accounts.
// The client module is loaded untyped: the API tsconfig has node types only (same as auth-gate.test.ts).
interface NavTab {
  route: string
  label: string
}
const tabsModule: string = '../src/navTabs.ts'
const { visibleTabs, tabOf, TABS } = (await import(tabsModule)) as {
  visibleTabs: (o: { business: boolean; admin: boolean }) => NavTab[]
  tabOf: (route: string, tabs: readonly { route: string }[]) => string | false
  TABS: readonly NavTab[]
}
const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const routes = (o: { business: boolean; admin: boolean }) => visibleTabs(o).map((t) => t.route)

test('the ledger tab shows for the admin wallet only', () => {
  assert.deepEqual(routes({ business: false, admin: false }), ['scan', 'sell', 'shop', 'items', 'issuer', 'sim'])
  assert.ok(!routes({ business: true, admin: false }).includes('ledger'))
  assert.deepEqual(routes({ business: false, admin: true }).slice(-1), ['ledger'])
  assert.deepEqual(routes({ business: true, admin: true }).slice(-2), ['biz', 'ledger'])
  assert.ok(!TABS.some((t) => t.route === 'ledger'))
})

test('a route without its own tab lights up the right one, and the ledger lights nothing for others', () => {
  const user = visibleTabs({ business: false, admin: false })
  assert.equal(tabOf('ledger', user), false)
  assert.equal(tabOf('ledger', visibleTabs({ business: false, admin: true })), 'ledger')
  assert.equal(tabOf('t', user), 'scan')
  assert.equal(tabOf('item', user), 'shop')
  assert.equal(tabOf('account', user), false)
})

test('the app and the ledger page both check the admin wallet', () => {
  const app = src('App.tsx')
  assert.match(app, /visibleTabs\(\{ business, admin \}\)/)
  assert.match(app, /useIsAdmin\(\)/)
  const ledger = src('pages/LedgerPage.tsx')
  assert.match(ledger, /useIsAdmin\(\)/)
  assert.match(ledger, /if \(!admin\)/)
  assert.match(ledger, /admin only/i)
  assert.match(src('hooks/useIsAdmin.ts'), /config\.admin\.equals\(publicKey\)/)
})
