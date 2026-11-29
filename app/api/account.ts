import type { AccountResponse, ContactResponse, InboxMessage, Ok, OutboxMessage, SponsorResponse } from '../shared/api-contract.js'
import { deleteAccount, getAccount, registerAccount, requireAccount, updateAccount } from './_lib/account.js'
import { requireAdmin, requireUser } from './_lib/auth.js'
import { isDeployed, simEnabled } from './_lib/config.js'
import { sellerContact } from './_lib/contact.js'
import { opRoute, queryParam, rateLimit, readJson, readRaw, sendJson } from './_lib/http.js'
import { inboxKey, OUTBOX_KEY, OUTBOX_MAX } from './_lib/integrations/messaging/mock.js'
import { handleWhatsappEvents, verifyWhatsappSignature, whatsappChallenge } from './_lib/integrations/messaging/whatsapp.js'
import { sponsorWallet } from './_lib/sponsor.js'
import { getStore } from './_lib/store.js'
import { ApiError } from './_lib/util.js'

/** Free SOL top-ups sent per network (an IPv4 address, an IPv6 /64) and hour; asks that are refused do not count. */
const SPONSOR_SENDS_PER_HOUR = 3
/** Asks for a top-up per network in 10 minutes, refused ones included (each reads the store and the RPC). */
const SPONSOR_ASKS_PER_10_MIN = 60

/**
 * Accounts, one function (Authorization: Bearer <Privy access token>):
 * GET ?op=me, POST ?op=register | update | delete, POST ?op=sponsor (devnet SOL top-up), GET ?op=inbox (the caller's
 * notifications), POST ?op=outbox (every message sent: admin, or anyone on a local simulator), GET ?op=contact&item=
 * (a WhatsApp link to the seller of a listed item, when the seller opted in: _lib/contact.ts), and the WhatsApp
 * webhook GET|POST ?op=whatsapp-webhook (Meta's handshake and signed events).
 */
export default opRoute('account', {
  me: {
    methods: ['GET'],
    limit: { bucket: 'account-me', max: 120, windowSec: 60 },
    async run(req) {
      const user = await requireUser(req)
      return { ok: true, userId: user.userId, account: await getAccount(user.userId) } satisfies Ok<AccountResponse>
    },
  },
  register: {
    methods: ['POST'],
    limit: { bucket: 'account-write', max: 20, windowSec: 600 },
    async run(req) {
      const user = await requireUser(req)
      return { ok: true, userId: user.userId, account: await registerAccount(user, await readJson(req)) } satisfies Ok<AccountResponse>
    },
  },
  update: {
    methods: ['POST'],
    limit: { bucket: 'account-write', max: 20, windowSec: 600 },
    async run(req) {
      const user = await requireUser(req)
      return { ok: true, userId: user.userId, account: await updateAccount(user, await readJson(req)) } satisfies Ok<AccountResponse>
    },
  },
  delete: {
    methods: ['POST'],
    limit: { bucket: 'account-write', max: 20, windowSec: 600 },
    async run(req) {
      const user = await requireUser(req)
      await deleteAccount(user)
      return { ok: true, userId: user.userId, account: null } satisfies Ok<AccountResponse>
    },
  },
  sponsor: {
    methods: ['POST'],
    // every ask (a flood guard); the top-ups themselves are limited per network below, counted only when one is sent
    limit: { bucket: 'account-sponsor-ask', max: SPONSOR_ASKS_PER_10_MIN, windowSec: 600, network: true },
    async run(req) {
      const user = await requireUser(req)
      const account = await requireAccount(user)
      const beforeSend = () => rateLimit(req, 'account-sponsor', SPONSOR_SENDS_PER_HOUR, 3600, true)
      return { ok: true, ...(await sponsorWallet(account, { beforeSend })) } satisfies Ok<SponsorResponse>
    },
  },
  inbox: {
    methods: ['GET'],
    limit: { bucket: 'account-inbox', max: 120, windowSec: 60 },
    async run(req) {
      const user = await requireUser(req)
      return { ok: true, messages: await getStore().lrange<InboxMessage>(inboxKey(user.userId), 50) } satisfies Ok<{ messages: InboxMessage[] }>
    },
  },
  outbox: {
    methods: ['POST'],
    limit: { bucket: 'account-outbox', max: 60, windowSec: 60 },
    async run(req) {
      const b = await readJson(req)
      // the whole outbox (masked phones) is for admins; a local simulator (not deployed) shows it to anyone
      if (!(simEnabled() && !isDeployed())) await requireAdmin('outbox', b.admin)
      return { ok: true, messages: await getStore().lrange<OutboxMessage>(OUTBOX_KEY, OUTBOX_MAX) } satisfies Ok<{ messages: OutboxMessage[] }>
    },
  },
  contact: {
    methods: ['GET'],
    limit: { bucket: 'account-contact', max: 60, windowSec: 600 },
    async run(req) {
      const user = await requireUser(req)
      return { ok: true, ...(await sellerContact(user, queryParam(req, 'item'))) } satisfies Ok<ContactResponse>
    },
  },
  'whatsapp-webhook': {
    methods: ['GET', 'POST'],
    async run(req, res) {
      if (req.method === 'GET') {
        const challenge = whatsappChallenge({ mode: queryParam(req, 'hub.mode'), token: queryParam(req, 'hub.verify_token'), challenge: queryParam(req, 'hub.challenge') })
        if (!challenge) throw new ApiError(403, 'FORBIDDEN', 'Verification failed')
        res.statusCode = 200
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(challenge)
        return
      }
      const raw = await readRaw(req)
      if (!verifyWhatsappSignature(raw, req.headers)) throw new ApiError(401, 'WEBHOOK_SIGNATURE', 'Bad webhook signature')
      let body: unknown
      try {
        body = JSON.parse(raw.toString('utf8'))
      } catch {
        throw new ApiError(400, 'BAD_JSON', 'Body must be JSON')
      }
      const r = await handleWhatsappEvents(body)
      return sendJson(res, 200, { ok: true, ...r })
    },
  },
})
