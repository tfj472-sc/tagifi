import type { BizListResponse, BizPublicResponse, BizStatusResponse, Ok } from '../shared/api-contract.js'
import { requireUser } from './_lib/auth.js'
import { applyBusiness, bizStatus, listApplications, publicBusiness, reviewApplication } from './_lib/biz.js'
import { opRoute, queryParam, readJson } from './_lib/http.js'

/**
 * Business onboarding, one function: POST ?op=apply and GET ?op=status (Privy), GET ?op=public&wallet= (anyone: the
 * approved company behind an issuer wallet), POST ?op=list and ?op=review (admin wallet signature).
 */
export default opRoute('biz', {
  apply: {
    methods: ['POST'],
    limit: { bucket: 'biz-apply', max: 5, windowSec: 600 },
    async run(req) {
      const user = await requireUser(req)
      return { ok: true, application: await applyBusiness(user, await readJson(req)) } satisfies Ok<BizStatusResponse>
    },
  },
  status: {
    methods: ['GET'],
    limit: { bucket: 'biz-status', max: 120, windowSec: 60 },
    async run(req) {
      const user = await requireUser(req)
      return { ok: true, application: await bizStatus(user) } satisfies Ok<BizStatusResponse>
    },
  },
  public: {
    methods: ['GET'],
    limit: { bucket: 'biz-public', max: 240, windowSec: 60 },
    async run(req) {
      return { ok: true, business: await publicBusiness(queryParam(req, 'wallet')) } satisfies Ok<BizPublicResponse>
    },
  },
  list: {
    methods: ['POST'],
    limit: { bucket: 'biz-admin', max: 60, windowSec: 60 },
    async run(req) {
      return { ok: true, applications: await listApplications((await readJson(req)).admin) } satisfies Ok<BizListResponse>
    },
  },
  review: {
    methods: ['POST'],
    limit: { bucket: 'biz-admin', max: 60, windowSec: 60 },
    async run(req) {
      return { ok: true, application: await reviewApplication(await readJson(req)) } satisfies Ok<BizStatusResponse>
    },
  },
})
