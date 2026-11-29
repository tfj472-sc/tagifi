import { PublicKey } from '@solana/web3.js'
import type { TapResponse } from '../../shared/api-contract.js'
import { ACTIONS, buildTapMessage, pubkeyBytes, sign, ZERO_PUBKEY, type ActionName } from './attestation.js'
import { currentSlot, fetchItem, itemPda } from './chain.js'
import { assertBuyTapAllowed } from './sale-window.js'
import { verifyChip } from './chips/registry.js'
import { offlineMode, simEnabled } from './config.js'
import { counterKeys, getStore } from './store.js'
import { ApiError, bytesToHex } from './util.js'

/** POST /api/tap fields (the contract's TapRequest, with action unchecked until parseAction). */
export type TapInput = {
  url?: string
  picc?: string
  cmac?: string
  uid?: string
  sig?: string
  action?: string
  item?: string
  actor?: string
}

/** What POST /api/tap returns (besides ok): the contract's TapResponse. */
export type TapResult = TapResponse

/** How long after a Check the same tap URL may still be used for one action (the iPhone hand-off). Same value as app/src/lib/tapPolicy.ts. */
export const HANDOFF_MS = 2 * 60_000
const HANDOFF_WORDS = `${HANDOFF_MS / 60_000} minutes`

export function parseAction(a: unknown): ActionName {
  if (typeof a === 'string') {
    const k = (Object.keys(ACTIONS) as ActionName[]).find((x) => x.toLowerCase() === a.toLowerCase())
    if (k) return k
  }
  throw new ApiError(400, 'BAD_ACTION', `action must be one of ${Object.keys(ACTIONS).join(', ')}`)
}

export async function processTap(input: TapInput): Promise<TapResult> {
  const action = parseAction(input.action)
  const v = verifyChip(input) // which chip kind, and its cryptography: chips/registry.ts
  const { virtual, chipHash } = v
  const secure = v.scheme.security === 'secure'
  if (virtual && !simEnabled()) throw new ApiError(403, 'SIM_DISABLED', 'Virtual chips are disabled on this server')
  if (v.scheme.simulatorOnly && !simEnabled()) throw new ApiError(403, 'SIM_DISABLED', v.scheme.simulatorOnly.disabledMessage)

  const itemKey = itemPda(chipHash)
  if (input.item && input.item !== itemKey.toBase58())
    throw new ApiError(400, 'ITEM_MISMATCH', 'This chip does not belong to the given item')

  let actorBytes: Buffer
  if (action === 'Check') {
    actorBytes = pubkeyBytes(input.actor ?? ZERO_PUBKEY, 'actor')
  } else {
    if (!input.actor) throw new ApiError(400, 'NO_ACTOR', 'actor (wallet public key) is required')
    actorBytes = pubkeyBytes(input.actor, 'actor')
  }
  const actorKey = new PublicKey(actorBytes) // sanity

  const chainItem = await fetchItem(chipHash)
  const offline = offlineMode()
  if (!offline) {
    if (action === 'Register' && chainItem) throw new ApiError(409, 'ITEM_EXISTS', 'This chip is already registered')
    const changesHands = action === 'Transfer' || action === 'Buy' || action === 'Sell'
    if (changesHands && !chainItem) throw new ApiError(404, 'UNKNOWN_ITEM', 'This chip is not registered')
    if (changesHands && chainItem?.stolen)
      throw new ApiError(409, 'ITEM_STOLEN', 'This item is reported stolen and cannot change hands')
    // The seller's tap arms a sale (list_for_sale requires actor = owner): refuse it here, before the tap is claimed.
    if (action === 'Sell' && chainItem && chainItem.owner !== actorKey.toBase58())
      throw new ApiError(403, 'NOT_OWNER', 'Only the owner can sell this item. Connect the owner\'s wallet and tap again.')
  }
  if (action === 'Buy') await assertBuyTapAllowed(itemKey, actorKey) // the tap-to-pay window, before the claim

  const store = getStore()
  const keys = counterKeys(chipHash)
  const isAction = action !== 'Check'
  // Read first only for a clear error and for the sticker counter; the atomic claim below is what decides.
  const [actSeen, chkSeen] = await Promise.all([store.get<number>(keys.act), store.get<number>(keys.chk)])
  const act = actSeen ?? -1
  const chk = chkSeen ?? -1
  const chainLast = chainItem?.lastCounter ?? -1
  let counter: number
  if (v.counter === null) {
    // Plain NTAG: no hardware counter; the server supplies a monotonic one.
    counter = Math.max(act, chk, chainLast) + 1
  } else {
    counter = v.counter
    // A tap URL serves one Check and, after it, at most one state-changing action within HANDOFF_MS. This lets a
    // phone that opened the chip URL by itself (iPhone, Android without an active scan) hand the same fresh tap to
    // the page that asked for it; the program still requires counter > item.last_counter for every action.
    const replay = isAction ? counter <= act || counter < chk : counter <= Math.max(act, chk)
    if (replay) throw new ApiError(409, 'REPLAY', 'This tap was already used. Tap the chip again.')
    if (counter <= chainLast) throw new ApiError(409, 'STALE_COUNTER', 'Stale tap. Tap the chip again.')
  }
  const slot = await currentSlot() // before consuming the counter: an RPC failure must not burn the tap
  const claim = await store.claimTap(keys, counter, isAction, Date.now(), HANDOFF_MS)
  if (claim === 'replay') throw new ApiError(409, 'REPLAY', 'This tap was already used. Tap the chip again.')
  if (claim === 'expired')
    throw new ApiError(409, 'HANDOFF_EXPIRED', `This tap was checked more than ${HANDOFF_WORDS} ago. Tap the chip again.`)

  const message = buildTapMessage({ action, item: itemKey.toBytes(), chipHash, counter, actor: actorBytes, slot })
  return {
    chipHash: bytesToHex(chipHash),
    counter,
    secure,
    virtual,
    item: itemKey.toBase58(),
    exists: !!chainItem,
    onChainLastCounter: chainItem ? chainItem.lastCounter : null,
    attestation: sign('tapVerifier', message),
  }
}
