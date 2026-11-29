import type { Ok, SimChip, SimQrResponse, SimQrStatusResponse, SimTapResponse, StaticSignResponse } from '../shared/api-contract.js'
import { opRoute, queryParam, rateLimit, readJson, str } from './_lib/http.js'
import { listChips, mintChip, nextTap, qrStatus, qrTap, requireSim, staticUrl } from './_lib/sim.js'
import { ApiError } from './_lib/util.js'

/**
 * The simulator, one function: GET|POST ?op=chips (list / mint virtual chips), POST ?op=tap (next SUN URL of a virtual
 * chip), POST ?op=static-sign (signed URL for a plain sticker), POST ?op=qr and GET ?op=qr-status (a virtual chip shown
 * as an auto-refreshing QR code: its next tap URL, and whether the one on screen was scanned). Old URLs /api/sim/chips,
 * /api/sim/tap and /api/static/sign are rewrites to these (_lib/routes.ts).
 */
export default opRoute('sim', {
  chips: {
    methods: ['GET', 'POST'],
    async run(req) {
      requireSim()
      if (req.method === 'GET') return { ok: true, chips: await listChips() } satisfies Ok<{ chips: SimChip[] }>
      await rateLimit(req, 'sim-mint', 20, 60)
      const b = await readJson(req)
      return { ok: true, ...(await mintChip(str(b.label))) } satisfies Ok<SimChip>
    },
  },
  tap: {
    methods: ['POST'],
    limit: { bucket: 'sim-tap', max: 60, windowSec: 60 },
    async run(req) {
      const uid = str((await readJson(req)).uid)
      if (!uid) throw new ApiError(400, 'NO_UID', 'uid required')
      return { ok: true, ...(await nextTap(uid)) } satisfies Ok<SimTapResponse>
    },
  },
  // One QR every 20 s per screen (QR_REFRESH_MS) plus one right after each scan; room for a few screens behind one IP.
  qr: {
    methods: ['POST'],
    limit: { bucket: 'sim-qr', max: 30, windowSec: 60 },
    async run(req) {
      const b = await readJson(req)
      const uid = str(b.uid)
      if (!uid) throw new ApiError(400, 'NO_UID', 'uid required')
      return { ok: true, ...(await qrTap(uid, b.item === undefined ? undefined : (str(b.item) ?? ''))) } satisfies Ok<SimQrResponse>
    },
  },
  // Polled every 2.5 s while a QR is on screen (QR_STATUS_POLL_MS).
  'qr-status': {
    methods: ['GET'],
    limit: { bucket: 'sim-qr-status', max: 120, windowSec: 60 },
    async run(req) {
      const uid = queryParam(req, 'uid')
      if (!uid) throw new ApiError(400, 'NO_UID', 'uid required')
      return { ok: true, ...(await qrStatus(uid.slice(0, 64), queryParam(req, 'counter')?.slice(0, 16))) } satisfies Ok<SimQrStatusResponse>
    },
  },
  'static-sign': {
    methods: ['POST'],
    limit: { bucket: 'static-sign', max: 10, windowSec: 60 },
    async run(req) {
      const uid = str((await readJson(req)).uid)
      if (!uid) throw new ApiError(400, 'NO_UID', 'uid required (hex)')
      return { ok: true, ...(await staticUrl(uid)) } satisfies Ok<StaticSignResponse>
    },
  },
})
