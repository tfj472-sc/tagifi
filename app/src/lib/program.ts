import { AnchorProvider, Program } from '@anchor-lang/core'
import { Keypair } from '@solana/web3.js'
import type { Connection, Transaction, VersionedTransaction } from '@solana/web3.js'
import idl from '../program/idl/halisi.json'
import type { Halisi } from '../program/types/halisi'

export type HalisiProgram = Program<Halisi>
type ProviderWallet = ConstructorParameters<typeof AnchorProvider>[1]

const readOnlyWallet = (): ProviderWallet => {
  const kp = Keypair.generate()
  const no = async (): Promise<never> => {
    throw new Error('Read-only: connect a wallet to sign')
  }
  return {
    publicKey: kp.publicKey,
    signTransaction: no as unknown as <T extends Transaction | VersionedTransaction>(t: T) => Promise<T>,
    signAllTransactions: no as unknown as <T extends Transaction | VersionedTransaction>(t: T[]) => Promise<T[]>,
  }
}

export function makeProgram(connection: Connection, wallet?: ProviderWallet): HalisiProgram {
  const provider = new AnchorProvider(connection, wallet ?? readOnlyWallet(), { commitment: 'confirmed' })
  return new Program<Halisi>(idl as unknown as Halisi, provider)
}
