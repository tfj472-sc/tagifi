/** Africa's Talking SMS: POST {base}/version1/messaging, form-encoded, header apiKey (sandbox: AT's simulator only). */
import { ApiError } from '../../util.js'
import { africasTalkingConfig } from '../config.js'
import type { MessagingProvider } from '../types.js'

export const africasTalkingMessaging: MessagingProvider = {
  kind: 'africastalking',
  async send(m) {
    const c = africasTalkingConfig()
    if (!c) throw new ApiError(503, 'MISCONFIGURED', "Africa's Talking is not configured")
    const form = new URLSearchParams({ username: c.username, to: m.to, message: m.text.slice(0, 459) })
    if (c.senderId) form.set('from', c.senderId)
    const r = await fetch(`${c.base}/version1/messaging`, {
      method: 'POST',
      headers: { apiKey: c.apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(15000),
    })
    const j = (await r.json().catch(() => ({}))) as { SMSMessageData?: { Recipients?: Array<{ messageId?: string; status?: string; statusCode?: number }> } }
    const rec = j.SMSMessageData?.Recipients?.[0]
    if (!r.ok || !rec?.messageId || (rec.statusCode !== undefined && rec.statusCode >= 400))
      return { id: rec?.messageId ?? '', provider: 'africastalking', status: 'failed', error: `AT ${rec?.status ?? r.status}` }
    return { id: rec.messageId, provider: 'africastalking', status: 'accepted' }
  },
}
