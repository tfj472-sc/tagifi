import { useCallback, useEffect, useState } from 'react'
import { useConnection } from '@solana/wallet-adapter-react'
import { getAssociatedTokenAddressSync } from '@solana/spl-token'
import type { PublicKey } from '@solana/web3.js'

function usePolledBalance(address: PublicKey | null) {
  const { connection } = useConnection()
  const [amount, setAmount] = useState<bigint | null>(null)
  const [tick, setTick] = useState(0)
  const key = address?.toBase58()

  useEffect(() => {
    if (!address) return
    let alive = true
    const load = async () => {
      let v: bigint
      try {
        v = BigInt((await connection.getTokenAccountBalance(address, 'confirmed')).value.amount)
      } catch {
        v = 0n // account does not exist yet
      }
      if (alive) setAmount(v)
    }
    void load()
    const id = setInterval(() => void load(), 10_000)
    return () => {
      alive = false
      clearInterval(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, key, tick])

  const refresh = useCallback(async () => setTick((t) => t + 1), [])
  return { amount: address ? amount : null, refresh }
}

/** Raw balance of owner's ATA for mint (null = unknown, 0n if no account). */
export function useTokenBalance(mint: PublicKey | null, owner: PublicKey | null) {
  const ata = mint && owner ? getAssociatedTokenAddressSync(mint, owner, true) : null
  return usePolledBalance(ata)
}

/** Balance of a token account addressed directly (e.g. a campaign vault). */
export function useVaultBalance(vault: PublicKey | null) {
  return usePolledBalance(vault)
}
