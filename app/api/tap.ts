import type { Ok, TapResponse } from '../shared/api-contract.js'
import { readJson, route, str } from './_lib/http.js'
import { processTap } from './_lib/tap.js'

export default route(
  ['POST'],
  async (req) => {
    const b = await readJson(req)
    const r = await processTap({
      url: str(b.url),
      picc: str(b.picc),
      cmac: str(b.cmac),
      uid: str(b.uid),
      sig: str(b.sig),
      action: str(b.action),
      item: str(b.item),
      actor: str(b.actor),
    })
    return { ok: true, ...r } satisfies Ok<TapResponse>
  },
  { limit: { bucket: 'tap', max: 60, windowSec: 60 } },
)
