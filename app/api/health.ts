import type { HealthResponse, Ok } from '../shared/api-contract.js'
import { route } from './_lib/http.js'
import { configProblems, isDeployed, mpesaConfig, mpesaEnabled, offlineMode, rpcSetting, simEnabled, usingDevKeys } from './_lib/config.js'
import { pubkeyBase58, type Role } from './_lib/keys.js'
import { storeKind } from './_lib/store.js'
import { programId } from './_lib/chain.js'
import { integrationModes, integrationProblems } from './_lib/integrations/config.js'
import { dbHealth } from './_lib/db/health.js'
import { rpcHealth, rpcProblem } from './_lib/rpc-health.js'

const keyOrNull = (role: Role): string | null => {
  try {
    return pubkeyBase58(role)
  } catch {
    return null
  }
}

export default route(['GET'], async () => {
  const warnings: string[] = []
  if (usingDevKeys() && !isDeployed()) warnings.push('Using default all-zero NTAG 424 keys (dev only)')
  if (offlineMode()) warnings.push('HALISI_OFFLINE=1: no RPC, synthetic slots')
  if (storeKind() === 'memory') warnings.push('In-memory store: replay protection is not shared across instances (local dev only)')
  const mpesa = mpesaEnabled()
  if (simEnabled()) warnings.push(`Simulator on: virtual chips${mpesa ? ', plain stickers and mock M-Pesa' : ' and plain stickers'} are accepted (demo only)`)
  if (!mpesa && mpesaConfig().live) warnings.push('MPESA_* keys are set but PAYMENTS_MPESA is off: payments are wallet to wallet (USDC) only')
  const rpcWarning = rpcSetting().warning
  if (rpcWarning) warnings.push(rpcWarning)
  const [db, rpc] = await Promise.all([dbHealth(), rpcHealth()])
  if (db.kind === 'kv' && isDeployed()) warnings.push('POSTGRES_URL is not set: profiles, orders and business applications are kept in the Redis store')
  const dbProblems = db.kind === 'postgres' && !db.ok ? [`Postgres (POSTGRES_URL) is set but not usable (${db.code ?? 'DB_ERROR'})`] : []
  const rpcProblems = [rpcProblem(rpc)].filter((x): x is string => !!x)
  return {
    ok: true,
    // M-Pesa is off unless PAYMENTS_MPESA=1: payments are then wallet to wallet only (USDC, buy_with_usdc)
    mode: { mpesa: !mpesa ? 'off' : mpesaConfig().live ? 'sandbox' : 'mock', store: storeKind(), ...integrationModes() },
    tapVerifier: keyOrNull('tapVerifier'),
    paymentOracle: keyOrNull('paymentOracle'),
    program: programId().toBase58(),
    sim: simEnabled(),
    deployed: isDeployed(),
    db,
    rpc,
    // Names of missing settings only. While this is non-empty the API refuses the affected requests.
    problems: [...configProblems(), ...integrationProblems(), ...dbProblems, ...rpcProblems],
    warnings,
  } satisfies Ok<HealthResponse>
})
