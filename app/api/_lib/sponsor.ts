/**
 * Devnet SOL for a new wallet: a buyer's fresh Privy embedded wallet has 0 SOL and cannot pay the rent of
 * complete_mpesa_sale (ReceiptUsed + TransferRecord, about 0.004 SOL). Only when HALISI_SPONSOR_SECRET (base58 64-byte
 * secret key of a funded devnet wallet) is set; never on mainnet (the RPC's genesis hash is checked); at most once per
 * wallet and once per Privy user, only to the account's own wallet, only while it holds under 0.01 SOL; per-network
 * and global hourly limits on the top-ups sent (refused asks do not count, so a retry after SPONSOR_USED or several
 * new users behind one address do not use up each other's top-ups).
 */
import { Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js'
import type { Account, SponsorResponse } from '../../shared/api-contract.js'
import { rpcCall } from './chain.js'
import { e, rpcUrl } from './config.js'
import { getStore } from './store.js'
import { ApiError, base58Decode } from './util.js'

export const SPONSOR_LAMPORTS = 20_000_000 // 0.02 SOL
export const SPONSOR_BELOW_LAMPORTS = 10_000_000 // only when the wallet holds < 0.01 SOL
const GLOBAL_PER_HOUR = 30
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
const ONCE_TTL = 365 * 24 * 3600

let genesis: { url: string; hash: string } | null = null

function sponsorKey(): Keypair {
  const s = e('HALISI_SPONSOR_SECRET')
  if (!s) throw new ApiError(503, 'SPONSOR_DISABLED', 'SOL top-ups are not offered on this server')
  try {
    const sk = base58Decode(s.trim())
    if (sk.length !== 64) throw new Error('length')
    return Keypair.fromSecretKey(sk)
  } catch {
    throw new ApiError(503, 'MISCONFIGURED', 'Server is not configured: HALISI_SPONSOR_SECRET must be a base58 64-byte secret key')
  }
}

async function refuseMainnet(): Promise<void> {
  const url = rpcUrl()
  if (/mainnet/i.test(url)) throw new ApiError(403, 'SPONSOR_MAINNET', 'SOL top-ups are for devnet only')
  if (genesis?.url !== url) genesis = { url, hash: await rpcCall<string>('getGenesisHash', []) }
  if (genesis.hash === MAINNET_GENESIS) throw new ApiError(403, 'SPONSOR_MAINNET', 'SOL top-ups are for devnet only')
}

/**
 * POST /api/account?op=sponsor: send SPONSOR_LAMPORTS to the account's wallet, once. `beforeSend` runs once the top-up
 * is due (not used yet, the wallet below the threshold), before anything is counted or claimed: the caller's
 * per-network limit (it throws to refuse).
 */
export async function sponsorWallet(account: Account, opts: { beforeSend?: () => Promise<void> } = {}): Promise<SponsorResponse> {
  const payer = sponsorKey()
  await refuseMainnet()
  const wallet = new PublicKey(account.wallet)
  const store = getStore()
  const userKey = `sponsor-user:${account.userId}`
  const walletKey = `sponsor-wallet:${wallet.toBase58()}`
  if ((await store.get(userKey)) || (await store.get(walletKey))) throw new ApiError(409, 'SPONSOR_USED', 'This account already received its SOL top-up')
  const balance = (await rpcCall<{ value: number }>('getBalance', [wallet.toBase58(), { commitment: 'confirmed' }])).value
  if (balance >= SPONSOR_BELOW_LAMPORTS) throw new ApiError(409, 'SPONSOR_NOT_NEEDED', 'This wallet already has enough SOL')
  await opts.beforeSend?.()
  if ((await store.incr('sponsor-global', 3600)) > GLOBAL_PER_HOUR) throw new ApiError(429, 'RATE_LIMITED', 'Too many top-ups this hour. Try again later.')
  // claim both "once" keys before sending; release them if the transfer is not sent
  if (!(await store.setNX(userKey, wallet.toBase58(), ONCE_TTL))) throw new ApiError(409, 'SPONSOR_USED', 'This account already received its SOL top-up')
  if (!(await store.setNX(walletKey, account.userId, ONCE_TTL))) {
    await store.del(userKey)
    throw new ApiError(409, 'SPONSOR_USED', 'This wallet already received a SOL top-up')
  }
  try {
    const { value } = await rpcCall<{ value: { blockhash: string } }>('getLatestBlockhash', [{ commitment: 'confirmed' }])
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: value.blockhash }).add(
      SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: wallet, lamports: SPONSOR_LAMPORTS }),
    )
    tx.sign(payer)
    const signature = await rpcCall<string>('sendTransaction', [tx.serialize().toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed' }])
    return { wallet: wallet.toBase58(), lamports: SPONSOR_LAMPORTS, signature }
  } catch (err) {
    await store.del(userKey)
    await store.del(walletKey)
    if (err instanceof ApiError && err.code !== 'RPC_ERROR') throw err
    throw new ApiError(502, 'SPONSOR_FAILED', 'The SOL top-up could not be sent. Try again later.')
  }
}
