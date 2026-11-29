import type { InboxMessage, OutboxMessage } from '../../../../shared/api-contract.js'
import { randomBytes } from 'node:crypto'
import { getStore } from '../../store.js'
import { messagingProvider } from '../registry.js'
import type { NotifyEvent } from '../types.js'
import { INBOX_MAX, inboxKey, OUTBOX_KEY, OUTBOX_MAX, OUTBOX_TTL } from './mock.js'
import { maskPhone, renderTemplate, type TemplateVars } from './templates.js'

export interface Recipient {
  to: 'buyer' | 'seller' | 'business'
  /** E.164; no message is sent without one. */
  phone?: string
  /** Privy user id: the message also lands in their in-app inbox. */
  userId?: string
}

const INBOX_TTL = 14 * 24 * 3600

/**
 * Tell each recipient about `event`: always in their in-app inbox (when we know their account), and through the
 * messaging provider when one is on and we have their phone. Best effort: never throws, so a provider outage never
 * blocks an order. Real providers' results are also listed in the outbox (masked phone), like the mock's.
 */
export async function notify(event: NotifyEvent, recipients: Recipient[], vars: TemplateVars & { orderId?: string }): Promise<void> {
  const store = getStore()
  const provider = messagingProvider()
  await Promise.all(
    recipients.map(async (r) => {
      const text = renderTemplate(event, { ...vars, to: r.to })
      try {
        if (r.userId) {
          const m: InboxMessage = { id: `in_${randomBytes(8).toString('hex')}`, at: Date.now(), event, text, orderId: vars.orderId }
          await store.lpush(inboxKey(r.userId), m, INBOX_MAX, INBOX_TTL)
        }
        if (!provider || !r.phone) return
        const sent = await provider.send({ to: r.phone, event, text, userId: r.userId, orderId: vars.orderId })
        if (provider.kind !== 'mock') {
          const entry: OutboxMessage = { id: sent.id || `msg_${randomBytes(6).toString('hex')}`, at: Date.now(), event, text, orderId: vars.orderId, to: maskPhone(r.phone), provider: provider.kind, status: sent.status }
          await store.lpush(OUTBOX_KEY, entry, OUTBOX_MAX, OUTBOX_TTL)
        }
      } catch (err) {
        console.warn(`notify ${event}: ${(err as Error)?.message ?? 'failed'}`)
      }
    }),
  )
}
