import { useState } from 'react'
import { Alert, Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material'
import GavelIcon from '@mui/icons-material/Gavel'
import { useWallet } from '@solana/wallet-adapter-react'
import { CardShell } from '../components/CardShell'
import { CampaignSelect } from '../components/CampaignSelect'
import { ClaimRow } from '../components/ClaimRow'
import { AuditSigner } from '../components/AuditSigner'
import { VerdictCard } from '../components/VerdictCard'
import { AddrLink } from '../components/AddrLink'
import { useActions } from '../hooks/useActions'
import { useData } from '../hooks/useData'
import { useNow } from '../hooks/useNow'
import { useRunner } from '../hooks/useRunner'
import { useStoredVerdicts } from '../hooks/useStoredVerdicts'
import { bytesToHex } from '../lib/attestation'
import { fmtDuration } from '../lib/format'
import { ROLE_NAMES, windowEndTs } from '../lib/model'
import type { CampaignView, ClaimView } from '../lib/model'
import { photoUrl } from '../lib/verifier'
import type { SignedVerdict } from '../lib/verifier'

const bits = (mask: number) => [0, 1, 2].filter((i) => mask & (1 << i)).map((i) => ROLE_NAMES[i])

function ClaimReview({ campaign, claim, isAuditor }: { campaign: CampaignView; claim: ClaimView; isAuditor: boolean }) {
  const actions = useActions()
  const { busy, run } = useRunner()
  const stored = useStoredVerdicts(claim)
  const hex = bytesToHex(claim.photoHash)
  return (
    <ClaimRow claim={claim}>
      <Stack spacing={1.5} sx={{ width: '100%' }}>
        <Typography variant="body2">
          Code <b style={{ fontFamily: 'monospace' }}>{claim.code}</b> · signed pass: {bits(claim.approvals).join(', ') || 'nobody'} · signed fail: {bits(claim.rejections).join(', ') || 'nobody'}
        </Typography>
        {claim.hasPhoto ? (
          <Box component="img" src={photoUrl(hex)} alt="Cooler photo from verifier" sx={{ maxWidth: '100%', maxHeight: 360, borderRadius: 2, alignSelf: 'flex-start' }} onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')} />
        ) : null}
        {stored?.verdicts.map((v) => <VerdictCard key={v.role} v={v} expectedCode={claim.code} />)}
        {claim.state === 'disputed' && (
          <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
            <Button variant="contained" color="success" disabled={!isAuditor || !!busy} onClick={() => void run('u', () => actions.resolveDispute(campaign, claim, true), 'Upheld. The duka can settle now.')}>
              Uphold (duka was compliant)
            </Button>
            <Button variant="contained" color="error" disabled={!isAuditor || !!busy} onClick={() => void run('r', () => actions.resolveDispute(campaign, claim, false), 'Rejected. The claim is now failed.')}>
              Reject claim
            </Button>
            {!isAuditor && <Typography variant="caption" color="text.secondary">Connect the auditor wallet to resolve.</Typography>}
          </Stack>
        )}
        {claim.state === 'passed' && (
          <Typography variant="caption" color="text.secondary">
            This claim already passed. If you think it is wrong, ask the sponsor to press Dispute inside the window: it then appears here as Disputed and you can Uphold or Reject it on-chain.
          </Typography>
        )}
      </Stack>
    </ClaimRow>
  )
}

function SignatureJson({ v }: { v: SignedVerdict }) {
  const json = JSON.stringify(v)
  return (
    <Stack spacing={0.5}>
      <TextField size="small" multiline minRows={2} value={json} slotProps={{ input: { readOnly: true, sx: { fontFamily: 'monospace', fontSize: 11 } } }} />
      <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => void navigator.clipboard?.writeText(json)}>
        Copy signature JSON
      </Button>
    </Stack>
  )
}

function PreReview({ campaign, claims }: { campaign: CampaignView; claims: ClaimView[] }) {
  const candidates = claims.filter((c) => c.state === 'captured' || c.state === 'failed')
  const [claimKey, setClaimKey] = useState('')
  const [hash, setHash] = useState('')
  const [signed, setSigned] = useState<SignedVerdict | null>(null)
  const claim = candidates.find((c) => c.address.toBase58() === claimKey)
  const hashOk = /^[0-9a-fA-F]{64}$/.test(hash.trim())
  return (
    <Stack spacing={1.5}>
      <Typography variant="body2" color="text.secondary">
        Review a photo before the duka submits it: pick the open claim and paste the photo hash the duka's verification returned. You get a signature the duka can add to their submission.
      </Typography>
      <TextField select size="small" label="Open claim" value={claimKey} onChange={(e) => setClaimKey(e.target.value)}>
        {candidates.length === 0 && <MenuItem disabled value="">No open claims</MenuItem>}
        {candidates.map((c) => (
          <MenuItem key={c.address.toBase58()} value={c.address.toBase58()}>
            Period {c.period + 1} · code {c.code} · {c.state}
          </MenuItem>
        ))}
      </TextField>
      <TextField size="small" label="Photo hash (hex)" value={hash} onChange={(e) => setHash(e.target.value)} slotProps={{ htmlInput: { style: { fontFamily: 'monospace', fontSize: 12 } } }} />
      {hashOk && <Box component="img" src={photoUrl(hash.trim())} alt="Photo" sx={{ maxWidth: '100%', maxHeight: 320, borderRadius: 2, alignSelf: 'flex-start' }} onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')} />}
      {claim && hashOk && <AuditSigner key={claim.address.toBase58() + hash} campaign={campaign} claim={claim} photoHashHex={hash.trim().toLowerCase()} onSigned={setSigned} />}
      {signed && <SignatureJson v={signed} />}
    </Stack>
  )
}

export default function AuditorTab() {
  const { publicKey } = useWallet()
  const { campaigns, claims, selected, setSelectedKey, loaded, error } = useData()
  const now = useNow()
  if (!selected) {
    return (
      <CardShell title="Auditor" icon={<GavelIcon color="primary" />}>
        <Typography color="text.secondary">{error ? `Could not load campaigns: ${error}` : !loaded ? 'Loading…' : 'No campaigns yet.'}</Typography>
      </CardShell>
    )
  }
  const isAuditor = !!publicKey && publicKey.equals(selected.verifiers[2])
  const mine = claims.filter((c) => c.campaign.equals(selected.address))
  const needing = mine.filter((c) => c.state === 'disputed' || (c.state === 'passed' && now < windowEndTs(selected, c)))
  return (
    <Stack spacing={2}>
      <CardShell title="Auditor" icon={<GavelIcon color="primary" />}>
        <Stack spacing={1.5}>
          <CampaignSelect campaigns={campaigns} value={selected} onChange={setSelectedKey} />
          <Typography variant="body2" color="text.secondary">
            The human auditor is the third verifier: <AddrLink address={selected.verifiers[2].toBase58()} />
          </Typography>
          {publicKey ? (
            isAuditor ? <Alert severity="success">Your wallet is this campaign's auditor. You can sign with it and resolve disputes.</Alert> : <Alert severity="info">Your wallet is not this campaign's auditor. You can review, and sign with the demo auditor key.</Alert>
          ) : (
            <Alert severity="info">Connect the auditor wallet to resolve disputes. Reviewing with the demo key works without it.</Alert>
          )}
        </Stack>
      </CardShell>
      <CardShell title="Needs a human">
        <Stack spacing={1.5}>
          {needing.length === 0 && <Typography color="text.secondary">Nothing to review: no disputed claims and none still inside the challenge window.</Typography>}
          {needing.map((c) => (
            <Box key={c.address.toBase58()}>
              {c.state === 'passed' && <Typography variant="caption" color="text.secondary">Challenge window closes in {fmtDuration(windowEndTs(selected, c) - now)}</Typography>}
              <ClaimReview campaign={selected} claim={c} isAuditor={isAuditor} />
            </Box>
          ))}
        </Stack>
      </CardShell>
      <CardShell title="Review before submission">
        <PreReview campaign={selected} claims={mine} />
      </CardShell>
    </Stack>
  )
}
