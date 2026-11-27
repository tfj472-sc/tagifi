import { useState } from 'react'
import { Button, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material'
import { useWallet } from '@solana/wallet-adapter-react'
import { useHealth } from '../hooks/useHealth'
import { useRunner } from '../hooks/useRunner'
import { b64ToBytes, buildAttestationMessage, bytesToB64, bytesToHex, hexToBytes } from '../lib/attestation'
import { fmtBps } from '../lib/format'
import { auditStoreKey, lsSet } from '../lib/store'
import { auditSign } from '../lib/verifier'
import type { SignedVerdict } from '../lib/verifier'
import type { CampaignView, ClaimView } from '../lib/model'

/** Produces a human-auditor attestation: signed by the connected wallet (if it is the auditor key) or the demo server key. */
export function AuditSigner({
  campaign,
  claim,
  photoHashHex,
  defaultPass = true,
  defaultBps = 2500,
  onSigned,
}: {
  campaign: CampaignView
  claim: ClaimView
  photoHashHex: string
  defaultPass?: boolean
  defaultBps?: number
  onSigned: (v: SignedVerdict) => void
}) {
  const { publicKey, signMessage } = useWallet()
  const { busy, run } = useRunner()
  const { health } = useHealth()
  const demoOff = health?.auditorDemo === false
  const [pass, setPass] = useState(defaultPass)
  const [pct, setPct] = useState(String(defaultBps / 100))
  const [result, setResult] = useState<SignedVerdict | null>(null)
  const auditorKey = campaign.verifiers[2]
  const isAuditor = !!publicKey && publicKey.equals(auditorKey)

  const fields = () => {
    const bps = Math.round(Number(pct) * 100)
    if (!Number.isFinite(bps) || bps < 0 || bps > 10000) throw new Error('Rival share must be between 0 and 100')
    return { bps }
  }
  const finish = (v: SignedVerdict) => {
    setResult(v)
    lsSet(auditStoreKey(claim.address.toBase58()), JSON.stringify({ photoHash: photoHashHex, verdict: v }))
    onSigned(v)
  }

  const serverSign = () =>
    run('server', async () => {
      const { bps } = fields()
      finish(
        await auditSign({
          campaign: campaign.address.toBase58(),
          claim: claim.address.toBase58(),
          photoHash: photoHashHex,
          code: claim.code,
          captureSlot: claim.captureSlot,
          specHash: bytesToHex(campaign.specHash),
          pass,
          rivalShareBps: bps,
        }),
      )
    }, 'Auditor signature created (demo key)')

  const walletSign = () =>
    run('wallet', async () => {
      if (!signMessage || !publicKey) throw new Error('This wallet cannot sign messages')
      const { bps } = fields()
      const message = buildAttestationMessage({
        campaign: campaign.address.toBytes(),
        claim: claim.address.toBytes(),
        photoHash: hexToBytes(photoHashHex),
        code: claim.code,
        captureSlot: claim.captureSlot,
        rivalShareBps: bps,
        pass,
        specHash: campaign.specHash,
      })
      const signature = await signMessage(message)
      finish({
        role: 'auditor',
        pubkey: publicKey.toBase58(),
        model: 'human auditor (wallet)',
        pass,
        rivalShareBps: bps,
        codeRead: claim.code,
        detail: { notes: 'signed with auditor wallet' },
        message: bytesToB64(message),
        signature: bytesToB64(signature),
      })
    }, 'Signed with your wallet')

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
        <ToggleButtonGroup size="small" exclusive value={pass ? 'pass' : 'fail'} onChange={(_, v) => v && setPass(v === 'pass')}>
          <ToggleButton value="pass" color="success">
            Approve
          </ToggleButton>
          <ToggleButton value="fail" color="error">
            Reject
          </ToggleButton>
        </ToggleButtonGroup>
        <TextField size="small" label="Rival share I counted (%)" type="number" value={pct} onChange={(e) => setPct(e.target.value)} sx={{ width: 200 }} />
      </Stack>
      <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
        {isAuditor && (
          <Button variant="contained" disabled={!!busy} onClick={() => void walletSign()}>
            Sign with my wallet
          </Button>
        )}
        <Button variant={isAuditor ? 'outlined' : 'contained'} disabled={!!busy || demoOff} onClick={() => void serverSign()}>
          {isAuditor ? 'Use demo key instead' : 'Request signature (demo auditor key)'}
        </Button>
      </Stack>
      {demoOff && (
        <Typography variant="caption" color="warning.main">
          The verifier's demo auditor key is switched off (AUDITOR_DEMO=1 enables it). Sign with the auditor wallet instead.
        </Typography>
      )}
      {!isAuditor && !demoOff && (
        <Typography variant="caption" color="text.secondary">
          Your wallet is not this campaign's auditor key, so the verifier's demo auditor key signs instead.
        </Typography>
      )}
      {result && (
        <Typography variant="body2" color="success.main">
          Signed: {result.pass ? 'approve' : 'reject'} at {fmtBps(result.rivalShareBps)}. Signature stored in this browser
          {b64ToBytes(result.signature).length === 64 ? '' : ' (unexpected length)'}.
        </Typography>
      )}
    </Stack>
  )
}
