/**
 * Parsing a pasted list (or CSV file) of chips to register in one session: one line per chip, "serial, product name"
 * with an optional third column for the category. Commas, semicolons or tabs separate the columns; a header line
 * (serial / name / category in any order) is recognised; double quotes protect separators inside a value.
 */
import { toHex } from '../../lib/format'
import { sha256Text } from '../../lib/sha256'
import { CATEGORY_MAX, ITEM_NAME_MAX, utf8Len } from './registration'

export const BATCH_MAX = 200

export interface BatchRow {
  /** 1-based line in the pasted text. */
  line: number
  serial: string
  name: string
  category: string
  /** Why the row cannot be registered as it is (empty: it can). */
  problems: string[]
}

/** Split one line into cells: "a, b" / a;b / a<TAB>b, with "quoted, values". */
export function splitCells(line: string): string[] {
  const sep = line.includes('\t') ? '\t' : line.includes(';') && !line.includes(',') ? ';' : ','
  const cells: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"' && cur.trim() === '') {
      quoted = true
      cur = ''
    } else if (c === sep) {
      cells.push(cur.trim())
      cur = ''
    } else cur += c
  }
  cells.push(cur.trim())
  return cells
}

type Col = 'serial' | 'name' | 'category'
const HEADER: [Col, RegExp][] = [
  ['serial', /^(serial|serial ?(no|number)|imei|sn|s\/n)$/i],
  ['name', /^(name|product|product ?name|item|item ?name|model)$/i],
  ['category', /^(category|type|kind)$/i],
]

const headerCols = (cells: string[]): Col[] | null => {
  const cols = cells.map((c) => HEADER.find(([, re]) => re.test(c.trim()))?.[0])
  return cols.every((c): c is Col => !!c) && cols.includes('name') ? cols : null
}

/** sha256 of a trimmed serial, hex: the serial_hash register_item stores (lib/ixs.ts optHash). */
export const serialHashHex = (serial: string): string => toHex(sha256Text(serial.trim()))

/**
 * Rows of a pasted list (at most BATCH_MAX; `skipped` counts the lines after that). A single column is the product name; two or more are serial, name[, category] unless a
 * header names them. `knownSerials` are serial hashes (hex) already registered by this issuer: a repeat is flagged
 * (the program does not enforce unique serials, so this is only a warning the user can act on).
 */
export function parseBatch(text: string, defaultCategory: string, knownSerials: ReadonlySet<string> = new Set()): { rows: BatchRow[]; skipped: number } {
  const lines = text.split(/\r?\n/).map((l, i) => ({ l, line: i + 1 })).filter((x) => x.l.trim() !== '' && !x.l.trim().startsWith('#'))
  if (!lines.length) return { rows: [], skipped: 0 }
  let cols: Col[] = []
  const first = splitCells(lines[0].l)
  const header = headerCols(first)
  if (header) {
    cols = header
    lines.shift()
  }
  const seen = new Map<string, number>()
  const rows: BatchRow[] = []
  for (const { l, line } of lines.slice(0, BATCH_MAX)) {
    const cells = splitCells(l)
    const by = (c: Col, fallback: number) => (cols.length ? cells[cols.indexOf(c)] ?? '' : cells[fallback] ?? '')
    const single = !cols.length && cells.length === 1
    const serial = single ? '' : by('serial', 0)
    const name = single ? cells[0] : by('name', 1)
    const category = (cols.length ? by('category', -1) : cells[2] ?? '') || defaultCategory
    const problems: string[] = []
    if (!name) problems.push('No product name')
    else if (utf8Len(name) > ITEM_NAME_MAX) problems.push(`Name longer than ${ITEM_NAME_MAX} characters`)
    if (!category.trim()) problems.push('No category')
    else if (utf8Len(category) > CATEGORY_MAX) problems.push(`Category longer than ${CATEGORY_MAX} characters`)
    if (serial) {
      const h = serialHashHex(serial)
      const dup = seen.get(h)
      if (dup !== undefined) problems.push(`Same serial as line ${dup}`)
      else seen.set(h, line)
      if (knownSerials.has(h)) problems.push('Serial already registered by you')
    }
    rows.push({ line, serial, name, category: category.trim(), problems })
  }
  return { rows, skipped: Math.max(0, lines.length - BATCH_MAX) }
}

/** Serial hashes (hex) of items already registered (all-zero = no serial), for duplicate warnings. */
export function serialSet(items: readonly { serialHash: number[] }[]): Set<string> {
  const zero = '0'.repeat(64)
  const s = new Set<string>()
  for (const it of items) {
    const h = toHex(it.serialHash)
    if (h !== zero) s.add(h)
  }
  return s
}
