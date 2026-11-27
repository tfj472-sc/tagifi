import { AnchorProvider, Program } from '@anchor-lang/core'
import { Keypair } from '@solana/web3.js'
import type { Connection, Transaction, VersionedTransaction } from '@solana/web3.js'
import idl from '../program/idl/coolerpact.json'
import type { Coolerpact } from '../program/types/coolerpact'

export type CoolerProgram = Program<Coolerpact>
type ProviderWallet = ConstructorParameters<typeof AnchorProvider>[1]

const readOnlyWallet = (): ProviderWallet => {
  const kp = Keypair.generate()
  const no = async <T extends Transaction | VersionedTransaction>(): Promise<T> => {
    throw new Error('Read-only: connect a wallet to sign')
  }
  return { publicKey: kp.publicKey, signTransaction: no, signAllTransactions: async <T extends Transaction | VersionedTransaction>(): Promise<T[]> => {
      throw new Error('Read-only: connect a wallet to sign')
    },
  }
}

export function makeProgram(connection: Connection, wallet?: ProviderWallet): CoolerProgram {
  const provider = new AnchorProvider(connection, wallet ?? readOnlyWallet(), { commitment: 'confirmed' })
  return new Program<Coolerpact>(idl as unknown as Coolerpact, provider)
}
