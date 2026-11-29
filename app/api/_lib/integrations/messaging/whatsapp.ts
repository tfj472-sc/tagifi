/**
 * Meta WhatsApp Cloud API: POST https://graph.facebook.com/{WHATSAPP_GRAPH_VERSION}/{WHATSAPP_PHONE_NUMBER_ID}/messages
 * with a Bearer system-user token. Business-initiated messages need an approved template outside the 24-hour customer
 * service window: inside it (the recipient messaged us, seen by the webhook) a text message is sent; outside it the
 * WHATSAPP_TEMPLATE_NAME template (one body parameter) when set, else a text message (which Meta refuses with 131047,
 * recorded as failed). A 200 only means "accepted": delivery failures arrive later as status webhooks.
 *
 * Webhook (GET|POST /api/account?op=whatsapp-webhook): the GET handshake echoes hub.challenge when hub.verify_token
 * equals WHATSAPP_VERIFY_TOKEN; each POST must carry X-Hub-Signature-256 = sha256=<HMAC-SHA256(raw, WHATSAPP_APP_SECRET)>.
 */
import { getStore } from '../../store.js'
import { ApiError, sha256 } from '../../util.js'
import { whatsappConfig } from '../config.js'
import type { MessagingProvider } from '../types.js'
import { firstDelivery, headerValue, secretMatches, verifyHmacHex } from '../webhook.js'

const WINDOW_SECS = 24 * 3600
/** When the user last messaged us (opens the 24 h window), by a hash of the number. */
export const lastInboundKey = (digits: string) => `wa-in:${sha256(Buffer.from(digits)).toString('hex').slice(0, 32)}`
export const statusKey = (wamid: string) => `wa-status:${sha256(Buffer.from(wamid)).toString('hex').slice(0, 32)}`

/** E.164 +2547XXXXXXXX -> 2547XXXXXXXX (Meta wants digits with the country code). */
const digits = (to: string) => to.replace(/\D/g, '')

export function whatsappBody(to: string, text: string, opts: { inWindow: boolean; templateName?: string; templateLang: string }) {
  if (!opts.inWindow && opts.templateName)
    return {
      messaging_product: 'whatsapp',
      to: digits(to),
      type: 'template',
      template: { name: opts.templateName, language: { code: opts.templateLang }, components: [{ type: 'body', parameters: [{ type: 'text', text: text.slice(0, 1000) }] }] },
    }
  return { messaging_product: 'whatsapp', to: digits(to), type: 'text', text: { preview_url: true, body: text.slice(0, 4096) } }
}

export const whatsappMessaging: MessagingProvider = {
  kind: 'whatsapp',
  async send(m) {
    const c = whatsappConfig()
    if (!c) throw new ApiError(503, 'MISCONFIGURED', 'WhatsApp is not configured')
    const inWindow = !!(await getStore().get<number>(lastInboundKey(digits(m.to))))
    const r = await fetch(`https://graph.facebook.com/${c.graphVersion}/${encodeURIComponent(c.phoneNumberId)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(whatsappBody(m.to, m.text, { inWindow, templateName: c.templateName, templateLang: c.templateLang })),
      signal: AbortSignal.timeout(15000),
    })
    const j = (await r.json().catch(() => ({}))) as { messages?: Array<{ id?: string }>; error?: { code?: number; message?: string } }
    const id = j.messages?.[0]?.id
    if (!r.ok || !id) return { id: '', provider: 'whatsapp', status: 'failed', error: `WhatsApp ${j.error?.code ?? r.status}` }
    return { id, provider: 'whatsapp', status: 'accepted' }
  },
}

/** GET handshake: the challenge to echo, or null (wrong token / not configured). */
export function whatsappChallenge(q: { mode?: string; token?: string; challenge?: string }): string | null {
  const c = whatsappConfig()
  if (!c?.verifyToken || q.mode !== 'subscribe' || !q.challenge) return null
  return secretMatches(q.token, c.verifyToken) ? q.challenge.slice(0, 200) : null
}

export const verifyWhatsappSignature = (raw: Buffer, headers: Record<string, string | string[] | undefined>): boolean =>
  verifyHmacHex(raw, headerValue(headers, 'x-hub-signature-256'), whatsappConfig()?.appSecret)

type Json = Record<string, unknown>
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Json[]) : [])

/**
 * A verified webhook body: remember when each sender last wrote (opens the 24 h window for free-form messages) and
 * each message status (sent / delivered / read / failed). Deduplicated on the message id. Returns what was recorded.
 */
export async function handleWhatsappEvents(body: unknown): Promise<{ inbound: number; statuses: number }> {
  const store = getStore()
  let inbound = 0
  let statuses = 0
  for (const entry of arr((body as Json)?.entry))
    for (const change of arr(entry.changes)) {
      const value = (change.value ?? {}) as Json
      for (const msg of arr(value.messages)) {
        const from = typeof msg.from === 'string' ? msg.from.replace(/\D/g, '') : ''
        const id = typeof msg.id === 'string' ? msg.id : ''
        if (!from || !id || !(await firstDelivery('wa-msg', id))) continue
        await store.set(lastInboundKey(from), Date.now(), WINDOW_SECS)
        inbound++
      }
      for (const st of arr(value.statuses)) {
        const id = typeof st.id === 'string' ? st.id : ''
        const status = typeof st.status === 'string' ? st.status.slice(0, 20) : ''
        if (!id || !status || !(await firstDelivery('wa-st', `${id}:${status}`))) continue
        const code = arr(st.errors)[0]?.code
        await store.set(statusKey(id), { status, at: Date.now(), error: typeof code === 'number' ? code : undefined }, 7 * 24 * 3600)
        statuses++
      }
    }
  return { inbound, statuses }
}
