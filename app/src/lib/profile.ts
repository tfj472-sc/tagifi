import type { Account, AccountRole } from '../../shared/api-contract'
import { apiAccountRegister, apiAccountUpdate, signWalletProof } from './api'
import { ApiError } from './errors'

/** What the profile form edits. */
export interface ProfileFields {
  displayName: string
  /** As typed: 07XX XXX XXX, 7XX XXX XXX, 2547.., +2547.. (the API normalises Kenyan numbers). */
  phone: string
  roles: AccountRole[]
  /**
   * WhatsApp chat with the people this user trades with (Account.whatsappOptIn). Sent when the profile is created;
   * an existing profile changes it on its own (apiAccountUpdate({ whatsappOptIn })), so saving the form leaves it.
   */
  whatsappOptIn?: boolean
}

/** "712 345 678" / "0712345678" / "+254 712 345 678" -> "+254712345678" (or the input, trimmed, when it is not Kenyan). */
export function kenyanE164(input: string): string {
  const d = input.replace(/[^\d+]/g, '')
  if (/^\+254[17]\d{8}$/.test(d)) return d
  if (/^254[17]\d{8}$/.test(d)) return `+${d}`
  if (/^0[17]\d{8}$/.test(d)) return `+254${d.slice(1)}`
  if (/^[17]\d{8}$/.test(d)) return `+254${d}`
  return input.trim()
}

/**
 * Whether `input` is a Kenyan mobile number the API accepts (07.. / 01.., with or without +254): the same rule as
 * normalizePhone in app/api/_lib/mpesa/phone.ts. That number is also the one in the WhatsApp link (contact.ts).
 */
export const isKenyanPhone = (input: string): boolean => /^\+254[17]\d{8}$/.test(kenyanE164(input))

/** The number without the +254 prefix, for an input that shows "+254" as a fixed adornment: "+254712345678" -> "712345678". */
export const phoneAfterPrefix = (e164: string | undefined | null): string => (e164 ? e164.replace(/^\+254/, '') : '')

/**
 * Create or update the caller's TagiFi profile with `wallet` (the wallet that signs purchases and owns items). The API
 * accepts a wallet linked to the Privy user (identity token); for any other wallet it asks for a signed link message,
 * which this signs with `signMessage` and retries once.
 */
export async function saveProfile(o: {
  existing: Account | null | undefined
  userId: string
  wallet: string
  fields: ProfileFields
  signMessage?: (m: Uint8Array) => Promise<Uint8Array>
}): Promise<Account> {
  const phone = kenyanE164(o.fields.phone)
  const send = async (walletProof?: { ts: number; signature: string }) => {
    if (o.existing)
      return apiAccountUpdate({
        displayName: o.fields.displayName.trim(),
        phone,
        roles: o.fields.roles,
        ...(o.existing.wallet !== o.wallet ? { wallet: o.wallet, walletProof } : {}),
      })
    return apiAccountRegister({
      displayName: o.fields.displayName.trim(),
      phone,
      roles: o.fields.roles,
      wallet: o.wallet,
      walletProof,
      consent: true,
      ...(o.fields.whatsappOptIn !== undefined ? { whatsappOptIn: o.fields.whatsappOptIn } : {}),
    })
  }
  try {
    return (await send()).account as Account
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== 'BAD_WALLET_PROOF' || !o.signMessage) throw e
    const proof = await signWalletProof(o.signMessage, o.userId, o.wallet)
    return (await send(proof)).account as Account
  }
}
