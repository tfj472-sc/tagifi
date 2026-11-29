import { useCallback, useEffect, useState } from 'react'
import { useConnection } from '@solana/wallet-adapter-react'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import type { Connection, PublicKey } from '@solana/web3.js'
import { cachedFound, serialRunner } from './readers'

export interface WalletFunds {
  /** USDC base units in the wallet's associated token account for the configured mint (0n without one); null: unknown yet. */
  usdc: bigint | null
  /** Lamports; null: unknown yet. */
  lamports: number | null
  /** The last read failed (the RPC is down): the amounts are the last good ones, or null. */
  failed: boolean
  loading: boolean
  refresh: () => void
}

// the token program that owns each mint (classic SPL Token or Token-2022), read once per mint once it is found
// (a mint the RPC did not return, e.g. a local validator just reset, is asked again on the next read)
const programOf = new Map<string, Promise<PublicKey | null>>()
const tokenProgram = (connection: Connection, mint: PublicKey) =>
  cachedFound(programOf, mint.toBase58(), () =>
    connection.getAccountInfo(mint).then((a) => (a ? (a.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID) : null)),
  )

async function readFunds(connection: Connection, owner: PublicKey, mint: PublicKey): Promise<{ usdc: bigint; lamports: number }> {
  const program = await tokenProgram(connection, mint)
  const [lamports, usdc] = await Promise.all([
    connection.getBalance(owner, 'confirmed'),
    (async () => {
      if (!program) return 0n
      // the account buy_with_usdc pays from (lib/ixs.ts): the owner's ATA for the configured mint
      const ata = getAssociatedTokenAddressSync(mint, owner, true, program)
      if (!(await connection.getAccountInfo(ata, 'confirmed'))) return 0n
      return BigInt((await connection.getTokenAccountBalance(ata, 'confirmed')).value.amount)
    })(),
  ])
  return { usdc, lamports }
}

/**
 * The buyer's USDC (for the configured Config.usdc_mint: Circle's devnet USDC on devnet, the sandbox's own test mint
 * on a local validator) and SOL. Read on mount, when the tab becomes visible again (back from the faucet), every
 * `pollMs` while visible if given, and on refresh().
 */
export function useWalletFunds(owner: PublicKey | null | undefined, mint: PublicKey | null | undefined, pollMs?: number): WalletFunds {
  const { connection } = useConnection()
  const ownerKey = owner?.toBase58() ?? ''
  const mintKey = mint?.toBase58() ?? ''
  const [state, setState] = useState<{ key: string; usdc: bigint | null; lamports: number | null; failed: boolean } | null>(null)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick((t) => t + 1), [])
  const key = `${ownerKey}:${mintKey}`

  useEffect(() => {
    if (!owner || !mint) return
    let alive = true
    // one read at a time per run of this effect (a refresh starts a new run, never blocked by the old one's read); a
    // read asked for during one runs right after it
    const read = serialRunner(async () => {
      try {
        const f = await readFunds(connection, owner, mint)
        if (alive) setState({ key, ...f, failed: false })
      } catch {
        if (alive) setState((s) => (s?.key === key ? { ...s, failed: true } : { key, usdc: null, lamports: null, failed: true }))
      }
    })
    const load = () => {
      if (alive && document.visibilityState !== 'hidden') read()
    }
    load()
    const onVisible = () => document.visibilityState === 'visible' && void load()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    const t = pollMs ? window.setInterval(() => void load(), pollMs) : undefined
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      if (t) window.clearInterval(t)
    }
    // owner / mint are covered by key (their base58)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, key, pollMs, tick])

  const cur = state?.key === key ? state : null
  return { usdc: cur?.usdc ?? null, lamports: cur?.lamports ?? null, failed: !!cur?.failed, loading: !!owner && !!mint && !cur, refresh }
}
