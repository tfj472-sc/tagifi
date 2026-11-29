import { CATEGORIES } from '../components/biz/categories'

export interface CategoryChip {
  /** The category in lower case: what a listing's category is compared with. */
  key: string
  /** As shown, before catLabel: the standard name, or the first spelling a seller typed. */
  label: string
  /** Listings in this category. */
  n: number
}

const norm = (s: string) => s.trim().toLowerCase()

/**
 * The Marketplace's category buttons: every standard category (the issuer form's list, in its order) so a buyer can
 * always browse by kind, each with its count (0 included), then any other category sellers typed, most listed first.
 */
export function categoryChips(categories: readonly string[]): CategoryChip[] {
  const counts = new Map<string, { label: string; n: number }>()
  for (const c of categories) {
    const k = norm(c)
    if (!k) continue
    const e = counts.get(k)
    if (e) e.n++
    else counts.set(k, { label: c.trim(), n: 1 })
  }
  const standard = CATEGORIES.map((k) => ({ key: k, label: k, n: counts.get(k)?.n ?? 0 }))
  const known = new Set<string>(CATEGORIES)
  const custom = [...counts.entries()]
    .filter(([k]) => !known.has(k))
    .map(([key, { label, n }]) => ({ key, label, n }))
    .sort((a, b) => b.n - a.n || a.key.localeCompare(b.key))
  return [...standard, ...custom]
}
