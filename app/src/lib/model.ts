import type { IdlAccounts } from '@anchor-lang/core'
import type { PublicKey } from '@solana/web3.js'
import type { Coolerpact } from '../program/types/coolerpact'
import { codeToString } from './format'

type Raw = IdlAccounts<Coolerpact>

export type ClaimStateName = 'captured' | 'passed' | 'failed' | 'disputed' | 'paid'

export interface CampaignView {
  address: PublicKey
  sponsor: PublicKey
  campaignId: bigint
  mint: PublicKey
  vault: PublicKey
  name: string
  specHash: Uint8Array
  verifiers: PublicKey[]
  threshold: number
  rewardPerClaim: bigint
  minRivalShareBps: number
  startTs: number
  periodSecs: number
  numPeriods: number
  challengeSecs: number
  captureTtlSlots: number
  outlets: number
  claimsPaid: number
  totalPaid: bigint
}

export interface OutletView {
  address: PublicKey
  campaign: PublicKey
  owner: PublicKey
  coolerId: Uint8Array
  paidCount: number
  failedCount: number
}

export interface ClaimView {
  address: PublicKey
  campaign: PublicKey
  outlet: PublicKey
  owner: PublicKey
  period: number
  state: ClaimStateName
  code: string
  captureSlot: number
  captureTs: number
  photoHash: Uint8Array
  hasPhoto: boolean
  rivalShareBps: number
  approvals: number
  rejections: number
  attestedTs: number
}

export function toCampaign(address: PublicKey, a: Raw['campaign']): CampaignView {
  return {
    address,
    sponsor: a.sponsor,
    campaignId: BigInt(a.campaignId.toString()),
    mint: a.mint,
    vault: a.vault,
    name: a.name,
    specHash: Uint8Array.from(a.specHash),
    verifiers: a.verifiers,
    threshold: a.threshold,
    rewardPerClaim: BigInt(a.rewardPerClaim.toString()),
    minRivalShareBps: a.minRivalShareBps,
    startTs: Number(a.startTs.toString()),
    periodSecs: Number(a.periodSecs.toString()),
    numPeriods: a.numPeriods,
    challengeSecs: Number(a.challengeSecs.toString()),
    captureTtlSlots: Number(a.captureTtlSlots.toString()),
    outlets: a.outlets,
    claimsPaid: a.claimsPaid,
    totalPaid: BigInt(a.totalPaid.toString()),
  }
}

export function toOutlet(address: PublicKey, a: Raw['outlet']): OutletView {
  return {
    address,
    campaign: a.campaign,
    owner: a.owner,
    coolerId: Uint8Array.from(a.coolerId),
    paidCount: a.paidCount,
    failedCount: a.failedCount,
  }
}

export function toClaim(address: PublicKey, a: Raw['claim']): ClaimView {
  const photoHash = Uint8Array.from(a.photoHash)
  return {
    address,
    campaign: a.campaign,
    outlet: a.outlet,
    owner: a.owner,
    period: a.period,
    state: Object.keys(a.state)[0].toLowerCase() as ClaimStateName,
    code: codeToString(a.code),
    captureSlot: Number(a.captureSlot.toString()),
    captureTs: Number(a.captureTs.toString()),
    photoHash,
    hasPhoto: photoHash.some((b) => b !== 0),
    rivalShareBps: a.rivalShareBps,
    approvals: a.approvals,
    rejections: a.rejections,
    attestedTs: Number(a.attestedTs.toString()),
  }
}

export const currentPeriod = (c: CampaignView, now: number): number | null =>
  now < c.startTs ? null : Math.floor((now - c.startTs) / c.periodSecs)

export const campaignEndTs = (c: CampaignView) => c.startTs + c.periodSecs * c.numPeriods
export const windowEndTs = (c: CampaignView, cl: ClaimView) => cl.attestedTs + c.challengeSecs

export const ROLE_NAMES = ['Model A', 'Model B', 'Auditor'] as const
