import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { ApiErrorBody } from '../shared/api-contract.js'
import type { Handler, Req, Res } from '../api/_lib/http.js'
import { sendJson } from '../api/_lib/http.js'
import { API_ALIASES } from '../api/_lib/routes.js'
import account from '../api/account.js'
import biz from '../api/biz.js'
import health from '../api/health.js'
import mpesa from '../api/mpesa.js'
import orders from '../api/orders.js'
import photo from '../api/photo.js'
import sim from '../api/sim.js'
import tap from '../api/tap.js'

/** The serverless functions by path, as Vercel serves them (one per file under api/). */
const routes: Record<string, Handler> = {
  '/api/health': health,
  '/api/tap': tap,
  '/api/photo': photo,
  '/api/sim': sim,
  '/api/mpesa': mpesa,
  '/api/orders': orders,
  '/api/biz': biz,
  '/api/account': account,
}

// Local dev: accounts verify Privy tokens for the app's public id (VITE_PRIVY_APP_ID in app/.env.local, the same value
// the Vite app uses), unless PRIVY_APP_ID / VITE_PRIVY_APP_ID is set. Only that one public line is read.
if (!process.env.PRIVY_APP_ID && !process.env.VITE_PRIVY_APP_ID) {
  try {
    const line = readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
      .split(/\r?\n/)
      .find((l) => l.startsWith('VITE_PRIVY_APP_ID='))
    const id = line?.slice('VITE_PRIVY_APP_ID='.length).trim().replace(/^["']|["']$/g, '')
    if (id && /^[A-Za-z0-9_-]{6,64}$/.test(id)) process.env.VITE_PRIVY_APP_ID = id
  } catch {
    /* no app/.env.local: accounts stay off */
  }
}

const port = Number(process.env.PORT ?? 8792)

createServer(async (req: Req, res: Res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  let path = url.pathname.replace(/\/+$/, '')
  // the old per-operation paths, like vercel.json's rewrites: /api/mpesa/stk -> /api/mpesa?op=stk
  const alias = API_ALIASES[path]
  if (alias) {
    path = alias.fn
    url.searchParams.set('op', alias.op)
  }
  const h = routes[path]
  if (!h) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'No such endpoint' } satisfies ApiErrorBody)
  req.query = Object.fromEntries(url.searchParams)
  await h(req, res)
}).listen(port, '127.0.0.1', () => console.log(`halisi api (dev) on http://127.0.0.1:${port}`))
