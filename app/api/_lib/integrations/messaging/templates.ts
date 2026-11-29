/**
 * Plain-text notification templates (TagiFi brand, English). Strictly transactional (a WhatsApp UTILITY template
 * stays utility only without promotional wording). No template ever carries a dropoff PIN or an M-Pesa receipt:
 * the PIN is shown in the app only after payment, and the receipt only to the parties in the app.
 */
import { cleanText } from '../../util.js'
import type { NotifyEvent } from '../types.js'

export interface TemplateVars {
  item?: string
  price?: string
  link?: string
  status?: string
  note?: string
  /** How the buyer pays ("USDC from your wallet"; "M-Pesa or USDC" while M-Pesa is on, the default). */
  pay?: string
  /** Who receives it: changes the wording of a few events. */
  to?: 'buyer' | 'seller' | 'business'
}

/**
 * One line of at most `n` characters: control and invisible formatting characters (bidi overrides, zero-width) dropped,
 * whitespace runs (newlines too) collapsed. WhatsApp template parameters refuse newlines, and a value from one party
 * must not be able to fake extra lines of a TagiFi message.
 */
const clip = (s: string | undefined, n: number) => cleanText(s ?? '').slice(0, n)

export function renderTemplate(event: NotifyEvent, v: TemplateVars): string {
  const item = clip(v.item, 40) || 'your item'
  const url = clip(v.link, 300)
  const link = url ? ` ${url}` : ''
  switch (event) {
    case 'order_created':
      return `TagiFi: new order for ${item}${v.price ? ` (${v.price})` : ''}. Scan the chip with a Sell tap in TagiFi to arm the sale for this buyer.${link}`
    case 'order_armed':
      return `TagiFi: the seller armed your order for ${item}. You pay when the courier is at your door: scan the chip, then pay with ${clip(v.pay, 40) || 'M-Pesa or USDC'}.${link}`
    case 'courier_booked':
      return v.to === 'seller' ? `TagiFi: courier booked for ${item}. Hand the item to the courier.${link}` : `TagiFi: a courier is booked for ${item}. Track it here:${link || ' in the TagiFi app'}`
    case 'picked_up':
      return `TagiFi: the courier picked up ${item} and is on the way.${link}`
    case 'at_door':
      return v.to === 'seller'
        ? `TagiFi: the courier is at the buyer's door with ${item}. Waiting for the buyer to pay.${link}`
        : `TagiFi: the courier is at your door with ${item}. Scan the chip and pay in TagiFi before you take it.${link}`
    case 'paid':
      return v.to === 'seller'
        ? `TagiFi: ${item} is paid${v.price ? ` (${v.price})` : ''}. The courier hands it over now.${link}`
        : `TagiFi: payment received for ${item}. Finish the purchase in TagiFi to move ownership to you.${link}`
    case 'completed':
      return `TagiFi: ownership of ${item} moved to the buyer on-chain.${link}`
    case 'delivered':
      return `TagiFi: ${item} was delivered.${link}`
    case 'cancelled':
      return `TagiFi: the order for ${item} was cancelled${v.note ? ` (${clip(v.note, 80)})` : ''}.${link}`
    case 'returned':
      return `TagiFi: ${item} was not paid and is going back to the seller. It stays the seller's on-chain.${link}`
    case 'kyb_result':
      return `TagiFi: we checked your business registration (${clip(v.status, 40)}). An admin reviews your application next.`
    case 'biz_review':
      return `TagiFi: your business application was ${clip(v.status, 20)}${v.note ? `: ${clip(v.note, 120)}` : ''}.`
  }
}

/** +2547•••••123 */
export const maskPhone = (p: string): string => (p.length > 7 ? `${p.slice(0, 5)}${'•'.repeat(Math.max(0, p.length - 8))}${p.slice(-3)}` : '•••')
