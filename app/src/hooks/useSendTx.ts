import { useCallback } from 'react'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import { Transaction } from '@solana/web3.js'
import type { Keypair, TransactionInstruction } from '@solana/web3.js'
import { TxError, detectErrorName } from '../lib/errors'
import { txCost } from '../lib/feeGuard'
import { useEnsureFees } from './useFeeGuard'

/**
 * SOL for the fee and the rent of what it creates (a new wallet gets it first: hooks/useFeeGuard.ts) -> build ->
 * simulate (to surface program error names) -> wallet signs & sends -> confirm. Every on-chain action of the app
 * (hooks/useActions.ts) goes through here.
 */
export function useSendTx() {
  const { connection } = useConnection()
  const { publicKey, sendTransaction } = useWallet()
  const ensureFees = useEnsureFees()
  return useCallback(
    async (ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<string> => {
      if (!publicKey) throw new Error('Connect a wallet first')
      // a wallet that never held SOL does not exist on chain: the simulation would fail with AccountNotFound
      await ensureFees((rentPerByte) => txCost(ixs, signers.length, rentPerByte))
      const latest = await connection.getLatestBlockhash('confirmed')
      const tx = new Transaction({ feePayer: publicKey, ...latest }).add(...ixs)

      const sim = await connection.simulateTransaction(tx)
      if (sim.value.err) {
        const logs = sim.value.logs ?? []
        throw new TxError(`Transaction would fail: ${JSON.stringify(sim.value.err)}`, logs, detectErrorName(sim.value.err, logs))
      }

      const signature = await sendTransaction(tx, connection, { signers, skipPreflight: true })
      const res = await connection.confirmTransaction({ signature, ...latest }, 'confirmed')
      if (res.value.err) {
        const t = await connection.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 })
        const logs = t?.meta?.logMessages ?? []
        throw new TxError(`Transaction failed: ${JSON.stringify(res.value.err)}`, logs, detectErrorName(res.value.err, logs))
      }
      return signature
    },
    [connection, publicKey, sendTransaction, ensureFees],
  )
}
