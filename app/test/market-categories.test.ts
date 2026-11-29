import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The Marketplace's category buttons (src/lib/marketCategories.ts). Loaded untyped, like the other client modules.
interface CategoryChip {
  key: string
  label: string
  n: number
}
const mod: string = '../src/lib/marketCategories.ts'
const { categoryChips } = (await import(mod)) as { categoryChips: (c: readonly string[]) => CategoryChip[] }
const catsMod: string = '../src/components/biz/categories.ts'
const { CATEGORIES } = (await import(catsMod)) as { CATEGORIES: string[] }

test('every standard category is a button, in the issuer form order, with its count (0 included)', () => {
  const chips = categoryChips(['Laptop', 'laptop ', 'phone'])
  assert.deepEqual(chips.slice(0, CATEGORIES.length).map((c) => c.key), CATEGORIES)
  assert.equal(chips.find((c) => c.key === 'laptop')?.n, 2)
  assert.equal(chips.find((c) => c.key === 'phone')?.n, 1)
  assert.equal(chips.find((c) => c.key === 'watch')?.n, 0)
  assert.equal(chips.length, CATEGORIES.length)
})

test('categories sellers typed come after the standard ones, most listed first, case-insensitive, blanks ignored', () => {
  const chips = categoryChips(['Camera', 'camera', 'Shoes', '', '  ', 'Drone', 'drone', 'DRONE'])
  const custom = chips.slice(CATEGORIES.length)
  assert.deepEqual(custom.map((c) => [c.key, c.n]), [['drone', 3], ['camera', 2], ['shoes', 1]])
  assert.equal(custom[0].label, 'Drone')
})

test('the Marketplace always shows the buttons and says which category is empty', () => {
  const src = readFileSync(new URL('../src/pages/ShopPage.tsx', import.meta.url), 'utf8')
  assert.match(src, /categoryChips\(/)
  assert.doesNotMatch(src, /categories\.length > 1 &&/)
  assert.match(src, /listings yet\./)
})
