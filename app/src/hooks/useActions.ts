import { useMemo } from 'react'
import { BN } from '@anchor-lang/core'
import { useWallet } from '@solana/wallet-adapter-react'
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { Ed25519Program, PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, SYSVAR_SLOT_HASHES_PUBKEY } from '@solana/web3.js'
import type { TransactionInstruction } from '@solana/web3.js'
import { useData } from './useData'
import { useSendTx } from './useSendTx'
import { b64ToBytes, hexToBytes } from '../lib/attestation'
import { claimPda, outletPda, photoPda, vaultPda, campaignPda } from '../lib/pdas'
import { sha256Text } from '../lib/sha256'
import { toClaim } from '../lib/model'
import type { CampaignView, ClaimView } from '../lib/model'
import type { SignedVerdict } from '../lib/verifier'

export interface CreateCampaignParams {
  name: string
  mint: PublicKey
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
}

const bn = (n: number | bigint) => new BN(n.toString())

export function useActions() {
  const { program, refresh } = useData()
  const { publicKey } = useWallet()
  const send = useSendTx()

  return useMemo(() => {
    const me = () => {
      if (!publicKey) throw new Error('Connect a wallet first')
      return publicKey
    }
    const done = async (sig: string) => {
      await refresh()
      return sig
    }

    return {
      async createCampaign(p: CreateCampaignParams) {
        const sponsor = me()
        const id = BigInt(Date.now())
        const campaign = campaignPda(sponsor, id)
        const ix = await program.methods
          .createCampaign(bn(id), p.name, Array.from(p.specHash), p.verifiers, p.threshold, bn(p.rewardPerClaim), p.minRivalShareBps, bn(p.startTs), bn(p.periodSecs), p.numPeriods, bn(p.challengeSecs), bn(p.captureTtlSlots))
          .accountsPartial({ sponsor, mint: p.mint, campaign, vault: vaultPda(campaign), tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId })
          .instruction()
        const sig = await send([ix])
        await done(sig)
        return { signature: sig, campaign }
      },

      async fund(c: CampaignView, amount: bigint) {
        const sponsor = me()
        const ix = await program.methods
          .fund(bn(amount))
          .accountsPartial({ sponsor, campaign: c.address, mint: c.mint, sponsorToken: getAssociatedTokenAddressSync(c.mint, sponsor), vault: c.vault, tokenProgram: TOKEN_PROGRAM_ID })
          .instruction()
        return done(await send([ix]))
      },

      async enrollOutlet(c: CampaignView, owner: PublicKey, coolerLabel: string) {
        const sponsor = me()
        const ix = await program.methods
          .enrollOutlet(Array.from(sha256Text(`cooler:${coolerLabel.trim()}`)))
          .accountsPartial({ sponsor, campaign: c.address, owner, outlet: outletPda(c.address, owner), systemProgram: SystemProgram.programId })
          .instruction()
        return done(await send([ix]))
      },

      /** Returns the fresh claim (with its on-chain code). */
      async startCapture(c: CampaignView, period: number): Promise<{ signature: string; claim: ClaimView }> {
        const owner = me()
        const outlet = outletPda(c.address, owner)
        const claim = claimPda(outlet, period)
        const ix = await program.methods
          .startCapture(period)
          .accountsPartial({ owner, campaign: c.address, outlet, claim, slotHashes: SYSVAR_SLOT_HASHES_PUBKEY, systemProgram: SystemProgram.programId })
          .instruction()
        const signature = await send([ix])
        const acc = await program.account.claim.fetch(claim, 'confirmed')
        await refresh()
        return { signature, claim: toClaim(claim, acc) }
      },

      async submitAttestations(c: CampaignView, claim: ClaimView, photoHashHex: string, verdicts: SignedVerdict[]) {
        const owner = me()
        const photoHash = hexToBytes(photoHashHex)
        const edIxs: TransactionInstruction[] = verdicts.map((v) =>
          // instructionIndex omitted => u16::MAX (data lives in the same instruction)
          Ed25519Program.createInstructionWithPublicKey({
            publicKey: new PublicKey(v.pubkey).toBytes(),
            message: b64ToBytes(v.message),
            signature: b64ToBytes(v.signature),
          }),
        )
        const ix = await program.methods
          .submitAttestations(Array.from(photoHash))
          .accountsPartial({ owner, campaign: c.address, outlet: claim.outlet, claim: claim.address, photoSeen: photoPda(photoHash), instructions: SYSVAR_INSTRUCTIONS_PUBKEY, systemProgram: SystemProgram.programId })
          .instruction()
        return done(await send([...edIxs, ix]))
      },

      async dispute(c: CampaignView, claim: ClaimView) {
        const sponsor = me()
        const ix = await program.methods.dispute().accountsPartial({ sponsor, campaign: c.address, claim: claim.address }).instruction()
        return done(await send([ix]))
      },

      async resolveDispute(c: CampaignView, claim: ClaimView, uphold: boolean) {
        const auditor = me()
        const ix = await program.methods
          .resolveDispute(uphold)
          .accountsPartial({ auditor, campaign: c.address, claim: claim.address, outlet: claim.outlet })
          .instruction()
        return done(await send([ix]))
      },

      async settle(c: CampaignView, claim: ClaimView) {
        const signer = me()
        const ata = getAssociatedTokenAddressSync(c.mint, claim.owner)
        const ix = await program.methods
          .settle()
          .accountsPartial({ signer, campaign: c.address, outlet: claim.outlet, claim: claim.address, mint: c.mint, vault: c.vault, ownerToken: ata, tokenProgram: TOKEN_PROGRAM_ID })
          .instruction()
        return done(await send([createAssociatedTokenAccountIdempotentInstruction(signer, ata, claim.owner, c.mint), ix]))
      },

      async withdrawRemaining(c: CampaignView, amount: bigint) {
        const sponsor = me()
        const ix = await program.methods
          .withdrawRemaining(bn(amount))
          .accountsPartial({ sponsor, campaign: c.address, mint: c.mint, vault: c.vault, sponsorToken: getAssociatedTokenAddressSync(c.mint, sponsor), tokenProgram: TOKEN_PROGRAM_ID })
          .instruction()
        return done(await send([ix]))
      },
    }
  }, [program, publicKey, send, refresh])
}
