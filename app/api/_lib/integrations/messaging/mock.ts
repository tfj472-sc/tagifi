import { randomBytes } from 'node:crypto'
import type { OutboxMessage } from '../../../../shared/api-contract.js'
import { simEnabled } from '../../config.js'
import { getStore } from '../../store.js'
import { ApiError } from '../../util.js'
import type { MessagingProvider } from '../types.js'
import { maskPhone } from './templates.js'

/** The simulated outbox: newest 200 messages for 24 h (phones masked), plus each recipient's in-app inbox. */
export const OUTBOX_KEY = 'outbox'
export const inboxKey = (userId: string) => `inbox:${userId}`
export const OUTBOX_MAX = 200
export const INBOX_MAX = 50
export const OUTBOX_TTL = 24 * 3600

/** Messages are not sent anywhere: they land in the outbox (admin / dev) and the recipient's inbox (the app). */
export const mockMessaging: MessagingProvider = {
  kind: 'mock',
  async send(m) {
    if (!simEnabled()) throw new ApiError(503, 'MISCONFIGURED', 'Simulated messages need the simulator (HALISI_ENABLE_SIM=1)')
    const id = `msg_mock_${randomBytes(8).toString('hex')}`
    const at = Date.now()
    const entry: OutboxMessage = { id, at, event: m.event, text: m.text, orderId: m.orderId, to: maskPhone(m.to), provider: 'mock', status: 'simulated' }
    await getStore().lpush(OUTBOX_KEY, entry, OUTBOX_MAX, OUTBOX_TTL)
    return { id, provider: 'mock', status: 'simulated' }
  },
}
