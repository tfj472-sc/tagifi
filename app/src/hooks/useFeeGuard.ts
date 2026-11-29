import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import type { Connection } from '@solana/web3.js'
import { getSession, reloadAccount } from '../auth/session'
import { apiSponsor } from '../lib/api'
import { cluster } from '../lib/explorer'
import { DEFAULT_RENT_PER_BYTE, ensureFunds, oneAtATime, rentPerByte, topUpContextOf } from '../lib/feeGuard'
import type { TxCost } from '../lib/feeGuard'
import { loadHealth } from './useHealth'

// ---- the progress text while a wallet is being funded (one for the whole app) ----

interface NoteState {
  note: string | null
  /** Mounted views that show the note themselves (the buy flow): the global FeeNotice then stays hidden. */
  inline: number
}
let noteState: NoteState = { note: null, inline: 0 }
const subs = new Set<() => void>()
const patch = (p: Partial<NoteState>) => {
  noteState = { ...noteState, ...p }
  subs.forEach((f) => f())
}
const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => {
    subs.delete(cb)
  }
}
const read = () => noteState

/** The funding note and how many views show it inline (components/FeeNotice.tsx shows it when none does). */
export const useFeeNoteState = (): NoteState => useSyncExternalStore(subscribe, read, read)

/**
 * "TagiFi is sending your new wallet 0.02 devnet SOL…" while a transaction's SOL is being fetched, else null.
 * `inline`: this view shows the note itself while it is true (the buy flow, while it works), so the app-wide notice
 * does not repeat it.
 */
export function useFeeNote({ inline = false }: { inline?: boolean } = {}): string | null {
  const { note } = useFeeNoteState()
  useEffect(() => {
    if (!inline) return
    patch({ inline: noteState.inline + 1 })
    return () => patch({ inline: noteState.inline - 1 })
  }, [inline])
  return note
}

// ---- the cluster's rent rate ----

const rentRates = new Map<string, Promise<number>>()

/**
 * Lamports of rent exemption per byte on this connection's cluster (lib/feeGuard.ts rentPerByte), read once per RPC:
 * devnet's is lower than mainnet's and a local validator's, so a fixed rate would ask a devnet wallet for more SOL than
 * a transaction needs. The fixed rate (an upper bound) when it cannot be read; read again next time.
 */
function rentRateOf(connection: Connection): Promise<number> {
  const key = connection.rpcEndpoint
  let rate = rentRates.get(key)
  if (!rate) {
    rate = connection.getMinimumBalanceForRentExemption(0).then(rentPerByte, () => {
      rentRates.delete(key)
      return DEFAULT_RENT_PER_BYTE
    })
    rentRates.set(key, rate)
  }
  return rate
}

/** The cluster's rent rate for a render (the fixed upper bound until it is read): the USDC panel's "SOL for fees". */
export function useRentPerByte(): number {
  const { connection } = useConnection()
  const [rate, setRate] = useState(DEFAULT_RENT_PER_BYTE)
  useEffect(() => {
    let alive = true
    void rentRateOf(connection).then((r) => alive && setRate(r))
    return () => {
      alive = false
    }
  }, [connection])
  return rate
}

// ---- the check itself ----

const perWallet = oneAtATime()
/** Wallets whose one free top-up is gone, for this page's life (lib/feeGuard.ts FundingDeps.usedTopUps). */
const usedTopUps = new Set<string>()
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * `ensure(costFor)` before a transaction: the connected wallet gets the SOL it needs first (`costFor` of the cluster's
 * rent rate; lib/feeGuard.ts ensureFunds: an airdrop on a local validator, the API's free 0.02 SOL top-up on devnet
 * when the user has a profile for this wallet). Nothing happens when the wallet already holds it; one wallet is checked
 * one transaction at a time, so it is never topped up twice for the same need. useSendTx runs it for every
 * transaction; a tap-gated action also runs it before the tap is spent (TapDialog `fees`, the buy flow, which shows
 * its profile form when the top-up needs one).
 */
export function useEnsureFees(): (costFor: (rentPerByte: number) => TxCost) => Promise<void> {
  const { connection } = useConnection()
  const { publicKey } = useWallet()
  return useCallback(
    async (costFor: (rentPerByte: number) => TxCost) => {
      if (!publicKey) throw new Error('Connect a wallet first')
      const wallet = publicKey.toBase58()
      const cost = costFor(await rentRateOf(connection))
      await perWallet(wallet, () =>
        ensureFunds(
          {
            wallet,
            cluster,
            balance: () => connection.getBalance(publicKey, 'confirmed'),
            exists: async (keys) => (await connection.getMultipleAccountsInfo(keys, 'confirmed')).map((a) => a !== null),
            airdrop: async (lamports) => {
              await connection.requestAirdrop(publicKey, lamports)
            },
            sponsor: apiSponsor,
            topUpContext: async () => topUpContextOf({ health: await loadHealth(), session: getSession(), reload: reloadAccount }),
            usedTopUps,
            note: (note) => patch({ note }),
            sleep,
          },
          cost,
        ),
      )
    },
    [connection, publicKey],
  )
}
