/**
 * The one trust verdict every screen shows for an item (tap result, item page, shop card badge):
 * - unknown: the chip verified but no item is registered for it
 * - stolen: reported stolen by its owner
 * - genuine: registered by an issuer the admin approved and has not revoked
 * - unapproved: registered by an issuer that is not (or no longer) approved, or whose Issuer account could not be read
 *
 * Only `genuine` may be shown in green. The chip's cryptography proves the chip is real and present; whether its item
 * is "genuine" depends on who registered it.
 */
export type Verdict = 'unknown' | 'stolen' | 'genuine' | 'unapproved'

export function verdictOf(item: { stolen: boolean } | null | undefined, issuer: { approved: boolean } | null | undefined): Verdict {
  if (!item) return 'unknown'
  if (item.stolen) return 'stolen'
  return issuer?.approved === true ? 'genuine' : 'unapproved'
}
