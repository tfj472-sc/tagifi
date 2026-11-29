/**
 * Simulated registry check with Smile ID's documented Kenya sandbox outcomes, so the demo works without keys and the
 * same numbers behave the same once SMILE_* sandbox keys are set:
 *   CPR/0000/000000 verified (1012), CPR/0000/000001 not found (1013), CPR/0000/000002 invalid (2413),
 *   CPR/0000/000003 registry unavailable (1015).
 * Any other well-formed number is "verified" with the name as entered, unless it contains FAIL (not found).
 * Marked simulated: never present it as a real registry check.
 */
import { simEnabled } from '../../config.js'
import { ApiError } from '../../util.js'
import type { KybProvider, KybResult } from '../types.js'

const SANDBOX: Record<string, { status: KybResult['status']; code: string }> = {
  'CPR/0000/000000': { status: 'verified', code: '1012' },
  'CPR/0000/000001': { status: 'not_found', code: '1013' },
  'CPR/0000/000002': { status: 'invalid', code: '2413' },
  'CPR/0000/000003': { status: 'unavailable', code: '1015' },
}

export const mockKyb: KybProvider = {
  kind: 'mock',
  async verify(r) {
    if (!simEnabled()) throw new ApiError(503, 'KYB_DISABLED', 'The simulated registry check needs the simulator (HALISI_ENABLE_SIM=1)')
    const base = { provider: 'mock' as const, simulated: true, jobRef: r.jobId, checkedAt: Date.now() }
    const fixed = SANDBOX[r.registrationNumber] ?? (r.registrationNumber.includes('FAIL') ? { status: 'not_found' as const, code: '1013' } : { status: 'verified' as const, code: '1012' })
    if (fixed.status !== 'verified') return { ...base, ...fixed }
    return { ...base, ...fixed, legalName: r.companyName, registryStatus: 'Registered (simulated)', nameMatch: true }
  },
}
