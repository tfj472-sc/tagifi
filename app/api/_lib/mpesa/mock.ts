import { mpesaConfig, simEnabled } from '../config.js'
import { derivedSecret } from '../keys.js'
import { ApiError, b64url, hmac256, safeEqual } from '../util.js'
import { paidAttestation } from './oracle.js'
import type { PaymentProvider } from './provider.js'

// Mock M-Pesa (simulator): fully stateless, signed ids. The MAC key derives from the oracle secret, never a public
// default. A mock payment is "paid" MOCK_DELAY_MS after it started.

export const MOCK_DELAY_MS = 8000

const mockKey = (): Buffer => derivedSecret('paymentOracle', 'HALISI-MOCK-MPESA')

function mockId(sale: string, buyer: string, amountKes: number, t: number): string {
  const payload = b64url(Buffer.from(JSON.stringify({ s: sale, b: buyer, a: amountKes, t })))
  const mac = b64url(hmac256(mockKey(), Buffer.from(payload)).subarray(0, 16))
  return `mock.${payload}.${mac}`
}

/** Whether a checkout request id is a mock one (whether it is valid is checked by `status`). */
export const isMockId = (id: string): boolean => id.startsWith('mock.')

function parseMockId(id: string): { sale: string; buyer: string; amountKes: number; t: number } {
  const [tag, payload, mac] = id.split('.')
  if (tag !== 'mock' || !payload || !mac) throw new ApiError(400, 'BAD_ID', 'Invalid checkout request id')
  const want = hmac256(mockKey(), Buffer.from(payload)).subarray(0, 16)
  if (!safeEqual(Buffer.from(mac, 'base64url'), want)) throw new ApiError(400, 'BAD_ID', 'Invalid checkout request id')
  const j = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { s: string; b: string; a: number; t: number }
  return { sale: j.s, buyer: j.b, amountKes: j.a, t: j.t }
}

const mockReceipt = (id: string): string => 'MOCK' + hmac256(mockKey(), Buffer.from(id)).toString('hex').slice(0, 6).toUpperCase()

/** Mock payments are a simulator: refused when Daraja is configured or the simulator is off. */
function requireMockAllowed(): void {
  if (mpesaConfig().live) throw new ApiError(400, 'BAD_ID', 'Mock payments are not accepted: this server uses Daraja')
  if (!simEnabled())
    throw new ApiError(503, 'MPESA_DISABLED', 'M-Pesa is not configured on this server (mock payments need the simulator, HALISI_ENABLE_SIM)')
}

export const mockProvider: PaymentProvider = {
  async start({ sale, buyer, amountKes }) {
    requireMockAllowed()
    return { checkoutRequestId: mockId(sale, buyer, amountKes, Date.now()), mock: true }
  },
  async status(id) {
    requireMockAllowed()
    const m = parseMockId(id)
    const base = { mock: true, sale: m.sale, buyer: m.buyer, amountKes: m.amountKes, startedAt: m.t }
    if (Date.now() - m.t < MOCK_DELAY_MS) return { status: 'pending', ...base }
    const receipt = mockReceipt(id)
    return { status: 'paid', ...base, receipt, attestation: await paidAttestation(m, receipt) }
  },
}
