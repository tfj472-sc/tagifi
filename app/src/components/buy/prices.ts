import { fmtUsdc } from '../../lib/format'
import { priceLabels } from '../../lib/listing'

type Prices = { priceUsdc: bigint; priceKes: bigint }

/**
 * The price lines a buyer sees: priceLabels (KES first, then USDC) while M-Pesa is on; wallet-only (the default),
 * the USDC price alone, since that is the only way to pay. [] when the listing has no price the buyer can pay.
 */
export const payLabels = (s: Prices, mpesa: boolean): string[] => {
  if (mpesa) return priceLabels(s)
  return s.priceUsdc > 0n ? [`${fmtUsdc(s.priceUsdc)} USDC`] : []
}

/** "KES 15,000 or 120 USDC" / "120 USDC" (see payLabels); "" when there is no payable price. */
export const payText = (s: Prices, mpesa: boolean): string => payLabels(s, mpesa).join(' or ')

/** Wallet-only and the listing has no USDC price: nobody can pay for it here (orders answer 409 NO_USDC_PRICE). */
export const noUsdcPrice = (s: Prices, mpesa: boolean): boolean => !mpesa && !(s.priceUsdc > 0n)
