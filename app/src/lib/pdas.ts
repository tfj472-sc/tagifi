import { PublicKey } from '@solana/web3.js'
import idl from '../program/idl/halisi.json'

export const PROGRAM_ID = new PublicKey(idl.address)

const u32le = (n: number) => {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n, true)
  return b
}
const text = (s: string) => new TextEncoder().encode(s)
const find = (seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0]

export const configPda = () => find([text('config')])
export const issuerPda = (authority: PublicKey) => find([text('issuer'), authority.toBytes()])
export const itemPda = (chipHash: Uint8Array) => find([text('item'), chipHash])
export const xferPda = (item: PublicKey, index: number) => find([text('xfer'), item.toBytes(), u32le(index)])
export const salePda = (item: PublicKey) => find([text('sale'), item.toBytes()])
export const receiptPda = (receiptHash: Uint8Array) => find([text('receipt'), receiptHash])

/** The program's ProgramData account (upgradeable loader). init_config checks its upgrade authority. */
export const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
export const programDataPda = () => PublicKey.findProgramAddressSync([PROGRAM_ID.toBytes()], BPF_LOADER_UPGRADEABLE)[0]
