import type { ContactResponse, CourierView, Ok, OrderCourierStatusResponse, OrderListResponse, OrderQuoteResponse, OrderResponse } from '../shared/api-contract.js'
import { requireUser } from './_lib/auth.js'
import { header, opRoute, queryParam, readJson, readRaw, type Req } from './_lib/http.js'
import {
  advanceOrder,
  armOrder,
  bookOrder,
  cancelOrder,
  completeOrder,
  courierHandover,
  courierLookup,
  courierStatusBySeller,
  courierStatusByToken,
  createOrder,
  deliveryWebhook,
  getOrder,
  listOrders,
  markPaid,
  orderContact,
  quoteOrder,
  returnOrder,
  viewOrder,
} from './_lib/orders.js'

const courierToken = (req: Req) => header(req, 'x-courier-token')
const ok = (order: OrderResponse['order']) => ({ ok: true, order }) satisfies Ok<OrderResponse>
const W = { bucket: 'orders-write', max: 60, windowSec: 600 }

/**
 * Marketplace orders paid on handover, one function. Buyers and sellers: Authorization: Bearer <Privy access token>.
 * The courier: header X-Courier-Token (from the seller's courierUrl) on ?op=courier, ?op=handover,
 * ?op=courier-status and ?op=contact. GET ?op=contact (buyer, seller or courier): a WhatsApp link to the other side,
 * when that person opted in. Delivery providers: POST ?op=webhook&src=uber|mock (signed raw body).
 */
export default opRoute('orders', {
  create: {
    methods: ['POST'],
    limit: { bucket: 'orders-create', max: 10, windowSec: 600 },
    async run(req) {
      const user = await requireUser(req)
      const o = await createOrder(user, await readJson(req))
      return ok(viewOrder(o, 'buyer'))
    },
  },
  get: {
    methods: ['GET'],
    limit: { bucket: 'orders-read', max: 240, windowSec: 60 },
    async run(req) {
      return ok(await getOrder(await requireUser(req), queryParam(req, 'id')))
    },
  },
  list: {
    methods: ['GET'],
    limit: { bucket: 'orders-read', max: 240, windowSec: 60 },
    async run(req) {
      return { ok: true, orders: await listOrders(await requireUser(req), queryParam(req, 'as')) } satisfies Ok<OrderListResponse>
    },
  },
  arm: {
    methods: ['POST'],
    limit: W,
    async run(req) {
      const user = await requireUser(req)
      return ok(await armOrder(user, (await readJson(req)).id))
    },
  },
  quote: {
    methods: ['POST'],
    limit: W,
    async run(req) {
      const user = await requireUser(req)
      return { ok: true, ...(await quoteOrder(user, await readJson(req))) } satisfies Ok<OrderQuoteResponse>
    },
  },
  book: {
    methods: ['POST'],
    limit: W,
    async run(req) {
      const user = await requireUser(req)
      return ok(await bookOrder(user, await readJson(req)))
    },
  },
  cancel: {
    methods: ['POST'],
    limit: W,
    async run(req) {
      const user = await requireUser(req)
      return ok(await cancelOrder(user, await readJson(req)))
    },
  },
  paid: {
    methods: ['POST'],
    limit: W,
    async run(req) {
      const user = await requireUser(req)
      return ok(await markPaid(user, await readJson(req)))
    },
  },
  complete: {
    methods: ['POST'],
    limit: W,
    async run(req) {
      const user = await requireUser(req)
      return ok(await completeOrder(user, (await readJson(req)).id))
    },
  },
  returned: {
    methods: ['POST'],
    limit: W,
    async run(req) {
      const user = await requireUser(req)
      return ok(await returnOrder(user, (await readJson(req)).id))
    },
  },
  'courier-status': {
    methods: ['POST'],
    limit: W,
    async run(req) {
      const b = await readJson(req)
      const token = courierToken(req)
      if (token) return { ok: true, courier: await courierStatusByToken(token, b) } satisfies Ok<OrderCourierStatusResponse>
      return { ok: true, order: await courierStatusBySeller(await requireUser(req), b) } satisfies Ok<OrderCourierStatusResponse>
    },
  },
  advance: {
    methods: ['POST'],
    limit: W,
    async run(req) {
      const user = await requireUser(req)
      return ok(await advanceOrder(user, (await readJson(req)).id))
    },
  },
  courier: {
    methods: ['GET'],
    limit: { bucket: 'orders-courier', max: 240, windowSec: 60 },
    async run(req) {
      return { ok: true, ...(await courierLookup(courierToken(req))) } satisfies Ok<CourierView>
    },
  },
  contact: {
    methods: ['GET'],
    limit: { bucket: 'orders-contact', max: 60, windowSec: 600 },
    async run(req) {
      const token = courierToken(req)
      const caller = token ? { courierToken: token } : { user: await requireUser(req) }
      return { ok: true, ...(await orderContact(caller, queryParam(req, 'id'), queryParam(req, 'with'))) } satisfies Ok<ContactResponse>
    },
  },
  handover: {
    methods: ['POST'],
    limit: { bucket: 'orders-handover', max: 20, windowSec: 600 },
    async run(req) {
      return { ok: true, ...(await courierHandover(courierToken(req), await readJson(req))) } satisfies Ok<CourierView>
    },
  },
  webhook: {
    methods: ['POST'],
    async run(req) {
      return { ok: true, ...(await deliveryWebhook(queryParam(req, 'src'), await readRaw(req), req.headers)) }
    },
  },
})
