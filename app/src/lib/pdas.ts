import { PublicKey } from '@solana/web3.js'
import idl from '../program/idl/coolerpact.json'

export const PROGRAM_ID = new PublicKey(idl.address)

const u64le = (n: bigint) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, n, true)
  return b
}
const u32le = (n: number) => {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n, true)
  return b
}
const text = (s: string) => new TextEncoder().encode(s)
const find = (seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0]

export const campaignPda = (sponsor: PublicKey, id: bigint) => find([text('campaign'), sponsor.toBytes(), u64le(id)])
export const vaultPda = (campaign: PublicKey) => find([text('vault'), campaign.toBytes()])
export const outletPda = (campaign: PublicKey, owner: PublicKey) => find([text('outlet'), campaign.toBytes(), owner.toBytes()])
export const claimPda = (outlet: PublicKey, period: number) => find([text('claim'), outlet.toBytes(), u32le(period)])
export const photoPda = (hash: Uint8Array) => find([text('photo'), hash])
