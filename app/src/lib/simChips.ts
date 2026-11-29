/** The demo virtual-chip picker's first choice (components/SimChipPicker.tsx). Pure, so it is unit tested. */

export interface PickableChip {
  uid: string
  chipHash: string
  createdAt: number
}

/**
 * Which virtual chip the picker selects before the visitor picks one. The server's chip list is public and anyone can
 * mint a chip with any label, so "the newest chip" would let any visitor choose what a first-time visitor taps. In
 * order: the chip of the item a tap dialog is bound to, the newest chip minted in this browser, the newest chip whose
 * item is GENUINE on chain (registering needs an approved issuer, so a visitor cannot put one there). Otherwise none:
 * the visitor chooses from the list.
 */
export function defaultSimChip(
  chips: readonly PickableChip[],
  o: { itemChipHash?: string; mine?: readonly string[]; genuineChipHashes?: ReadonlySet<string> } = {},
): string {
  const newestFirst = [...chips].sort((a, b) => b.createdAt - a.createdAt)
  const hash = o.itemChipHash?.toLowerCase()
  if (hash) {
    const own = newestFirst.find((c) => c.chipHash.toLowerCase() === hash)
    if (own) return own.uid
  }
  const mine = new Set((o.mine ?? []).map((u) => u.toLowerCase()))
  const minted = newestFirst.find((c) => mine.has(c.uid.toLowerCase()))
  if (minted) return minted.uid
  const genuine = o.genuineChipHashes
  const registered = genuine && newestFirst.find((c) => genuine.has(c.chipHash.toLowerCase()))
  return registered ? registered.uid : ''
}
