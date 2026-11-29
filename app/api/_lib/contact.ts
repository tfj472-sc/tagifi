/**
 * WhatsApp click-to-chat between the two sides of a sale: buyers and sellers talk to each other directly in WhatsApp
 * through wa.me links. TagiFi relays nothing (the Cloud API notifications in integrations/messaging stay separate and
 * optional).
 *
 * Opt-in and need-to-know: a link to someone is given only when they turned on `whatsappOptIn` in their profile, and
 * only to their counterpart: a signed-in TagiFi user looking at an item they listed (GET /api/account?op=contact), or a
 * party of their order: buyer, seller or the courier's link (GET /api/orders?op=contact, orders.ts orderContact).
 *
 * Privacy: the number is only inside the link (wa.me needs it), never a field of its own, and never logged. Every "no"
 * (no profile, not opted in, no phone) is the same `{ available: false }`, so a caller cannot tell whether a wallet has
 * a TagiFi profile. Lookups are rate limited per IP (the op) and per user (here), so nobody walks every listing.
 */
import { PublicKey } from '@solana/web3.js'
import type { Account, ContactResponse } from '../../shared/api-contract.js'
import { accountByWallet, requireAccount } from './account.js'
import { pubkeyBytes } from './attestation.js'
import type { AuthUser } from './auth.js'
import { fetchItemAt, readListing, salePda } from './chain.js'
import { appUrl } from './config.js'
import { getStore } from './store.js'
import { ApiError, cleanText, sha256 } from './util.js'

export type ContactAnswer = ContactResponse

/** Longest prefilled message. */
export const CONTACT_TEXT_MAX = 400
/** Item contacts per signed-in user (on top of the op's per-IP limit). */
export const CONTACT_USER_LIMIT = { max: 60, windowSec: 600 }

/** wa.me click-to-chat URL: the number as digits with the country code, and the prefilled text. */
export const waLink = (e164: string, text: string): string => `https://wa.me/${e164.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`

/** The public TagiFi page of an item (the app's hash route). */
export const itemLink = (item: string): string => `${appUrl()}/#/item?a=${encodeURIComponent(item)}`

/**
 * The link to `account` (the `role` side of the sale), or `{ available: false }` when there is none: no account, not
 * opted in, or no usable phone, all answered alike. `text` builds the prefilled message from the person's name.
 */
export function contactFor(account: Account | null, role: 'buyer' | 'seller', text: (name: string) => string): ContactAnswer {
  if (!account || account.whatsappOptIn !== true || typeof account.phone !== 'string' || !/^\+254\d{9}$/.test(account.phone)) return { available: false }
  const name = cleanText(account.displayName).slice(0, 40) || 'there'
  const t = cleanText(text(name)).slice(0, CONTACT_TEXT_MAX)
  return { available: true, url: waLink(account.phone, t), text: t, name, with: role }
}

/**
 * GET /api/account?op=contact&item=: a link to the seller of a listed item, for a signed-in user with a profile who is
 * not that seller. UNKNOWN_ITEM and NO_SALE are public chain facts; who has a profile is not.
 */
export async function sellerContact(user: AuthUser, itemArg: unknown): Promise<ContactAnswer> {
  const me = await requireAccount(user)
  const n = await getStore().incr(`rl:contact-user:${sha256(Buffer.from(user.userId)).toString('hex').slice(0, 32)}`, CONTACT_USER_LIMIT.windowSec)
  if (n > CONTACT_USER_LIMIT.max) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Wait a few minutes and try again.')
  const itemStr = typeof itemArg === 'string' ? itemArg : ''
  pubkeyBytes(itemStr, 'item')
  const item = new PublicKey(itemStr)
  const it = await fetchItemAt(item)
  if (!it) throw new ApiError(404, 'UNKNOWN_ITEM', 'This item is not registered')
  const listing = await readListing(salePda(item))
  if (!listing) throw new ApiError(503, 'RPC_UNAVAILABLE', 'Contacts need the chain (offline mode)')
  const s = listing.sale
  if (!s || s.seller !== it.owner || it.stolen) throw new ApiError(404, 'NO_SALE', 'This item is not for sale')
  if (s.seller === me.wallet) throw new ApiError(409, 'OWN_ITEM', 'You are the seller of this item')
  const what = cleanText(it.name).slice(0, 60) || 'item'
  return contactFor(await accountByWallet(s.seller), 'seller', (name) => `Hi ${name}, I'm interested in your ${what} on TagiFi: ${itemLink(item.toBase58())}`)
}
