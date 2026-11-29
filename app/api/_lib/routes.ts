/**
 * Vercel Hobby allows 12 serverless functions per deployment, so each area is one function that dispatches on `?op=`
 * (opRoute in http.ts). The URLs the app and the scripts used before stay valid: each alias below is a rewrite in
 * vercel.json (test/integrations.test.ts checks they agree) and a route in server/dev.ts. The query string of the
 * original request (e.g. ?id= or ?s=) is passed on.
 */
export const API_ALIASES: Record<string, { fn: string; op: string }> = {
  '/api/sim/chips': { fn: '/api/sim', op: 'chips' },
  '/api/sim/tap': { fn: '/api/sim', op: 'tap' },
  '/api/static/sign': { fn: '/api/sim', op: 'static-sign' },
  '/api/mpesa/stk': { fn: '/api/mpesa', op: 'stk' },
  '/api/mpesa/status': { fn: '/api/mpesa', op: 'status' },
  '/api/mpesa/callback': { fn: '/api/mpesa', op: 'callback' },
  // Daraja's URL rules forbid "mpesa" in callback URLs (C2B; STK unconfirmed): MPESA_CALLBACK_URL may use this one.
  '/api/pay/stk-result': { fn: '/api/mpesa', op: 'callback' },
  '/api/mpesa/payout-result': { fn: '/api/mpesa', op: 'payout-result' },
}

/** The serverless functions (files under api/ that are not under _lib). Must stay <= 12 on Vercel Hobby. */
export const API_FUNCTIONS = ['/api/health', '/api/tap', '/api/photo', '/api/sim', '/api/mpesa', '/api/orders', '/api/biz', '/api/account'] as const
