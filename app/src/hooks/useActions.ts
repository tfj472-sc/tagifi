import { useCallback, useMemo } from 'react'
import { useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import type { TransactionInstruction } from '@solana/web3.js'
import { useData } from './useData'
import { useSendTx } from './useSendTx'
import type { Attestation, TapResult } from '../lib/api'
import { halisiIxs, type ConfigArgs, type SaleArgs } from '../lib/ixs'

/** All on-chain Halisi actions. Each returns the transaction signature and refreshes shared data. */
export function useActions() {
  const { program, config, refresh } = useData()
  const { publicKey } = useWallet()
  const sendTx = useSendTx()

  const need = useCallback((): PublicKey => {
    if (!publicKey) throw new Error('Connect a wallet first')
    return publicKey
  }, [publicKey])

  return useMemo(() => {
    const b = halisiIxs(program)
    /** Build with the connected wallet as signer, send, refresh the shared chain data. */
    const send = async (build: (me: PublicKey) => Promise<TransactionInstruction[]>) => {
      const sig = await sendTx(await build(need()))
      refresh()
      return sig
    }

    return {
      initConfig: (a: ConfigArgs) => send((me) => b.initConfig(me, a)),
      /** Rotate keys, keeping the connected wallet as admin. */
      updateConfig: (a: ConfigArgs) => send((me) => b.updateConfig(me, me, a)),
      registerIssuer: (name: string) => send((me) => b.registerIssuer(me, name)),
      approveIssuer: (authority: PublicKey, approved: boolean) => send((me) => b.approveIssuer(me, authority, approved)),
      registerItem: (a: { tap: TapResult; name: string; category: string; serial: string; owner: PublicKey }) => send((me) => b.registerItem(me, a)),
      transferItem: (itemKey: PublicKey, newOwner: PublicKey, tap: TapResult) => send((me) => b.transferItem(me, itemKey, newOwner, tap)),
      /** policeRef empty -> all-zero hash. */
      reportStolen: (itemKey: PublicKey, policeRef: string) => send((me) => b.reportStolen(me, itemKey, policeRef)),
      markRecovered: (itemKey: PublicKey) => send((me) => b.markRecovered(me, itemKey)),
      /** Arm a sale: `a.tap` is the seller's fresh Sell tap (TapDialog action="Sell", actor = this wallet). */
      listForSale: (itemKey: PublicKey, a: SaleArgs) => send((me) => b.listForSale(me, itemKey, a)),
      cancelSale: (itemKey: PublicKey) => send((me) => b.cancelSale(me, itemKey)),
      /** Reopen the sale (restarts the window): Sell tap + cancel_sale + list_for_sale in one transaction. */
      relist: (item: PublicKey, a: SaleArgs) => send((me) => b.relist(me, item, a)),
      /** expectedPriceUsdc: the price the buyer was shown. */
      buyWithUsdc: (itemKey: PublicKey, tap: TapResult, expectedPriceUsdc: bigint) =>
        send((me) => {
          if (!config) throw new Error('TagiFi is not configured on this cluster yet')
          return b.buyWithUsdc(me, itemKey, tap, config.usdcMint, expectedPriceUsdc)
        }),
      completeMpesaSale: (itemKey: PublicKey, tap: TapResult, pay: Attestation) => send((me) => b.completeMpesaSale(me, itemKey, tap, pay)),
    }
  }, [program, config, refresh, need, sendTx])
}
