import { useState } from 'react'
import { Alert, Box, Button, Chip, Stack, Typography } from '@mui/material'
import StorefrontIcon from '@mui/icons-material/Storefront'
import { useWallet } from '@solana/wallet-adapter-react'
import { CardShell } from '../components/CardShell'
import { CampaignSelect } from '../components/CampaignSelect'
import { ConnectPrompt } from '../components/ConnectPrompt'
import { StateChip } from '../components/StateChip'
import { VerifyPanel } from '../components/VerifyPanel'
import { AddrLink, TxLink } from '../components/AddrLink'
import { useActions } from '../hooks/useActions'
import { useData } from '../hooks/useData'
import { useNow } from '../hooks/useNow'
import { useRunner } from '../hooks/useRunner'
import { useSlot } from '../hooks/useSlot'
import { useStoredVerdicts } from '../hooks/useStoredVerdicts'
import { VerdictCard } from '../components/VerdictCard'
import { useTokenBalance } from '../hooks/useTokenBalance'
import { fmtBps, fmtDuration, fmtUsdc } from '../lib/format'
import { currentPeriod, windowEndTs } from '../lib/model'

const SLOT_SECS = 0.4

function FailedDetail({ claim }: { claim: import('../lib/model').ClaimView }) {
  const stored = useStoredVerdicts(claim)
  if (!stored) return null
  return (
    <Stack spacing={1}>
      <Typography variant="subtitle2">Why it did not pass</Typography>
      {stored.verdicts.map((v) => (
        <VerdictCard key={v.role} v={v} expectedCode={claim.code} />
      ))}
    </Stack>
  )
}

export default function DukaTab() {
  const { publicKey } = useWallet()
  const { campaigns, outlets, claims, selectedKey, setSelectedKey, loaded, error } = useData()
  const actions = useActions()
  const { busy, run } = useRunner()
  const now = useNow()
  const slot = useSlot()
  const [lastTx, setLastTx] = useState<string | null>(null)

  const myOutlets = publicKey ? outlets.filter((o) => o.owner.equals(publicKey)) : []
  const mine = campaigns.filter((c) => myOutlets.some((o) => o.campaign.equals(c.address)))
  const campaign = mine.find((c) => c.address.toBase58() === selectedKey) ?? mine[0] ?? null
  const usdc = useTokenBalance(campaign?.mint ?? null, publicKey)

  if (!publicKey) {
    return (
      <CardShell title="My cooler" icon={<StorefrontIcon color="primary" />}>
        <ConnectPrompt />
      </CardShell>
    )
  }
  if (!campaign) {
    return (
      <CardShell title="My cooler" icon={<StorefrontIcon color="primary" />}>
        <Stack spacing={1}>
          <Typography color="text.secondary">
            {error ? `Could not load campaigns: ${error}` : !loaded ? 'Loading…' : 'This wallet is not enrolled in any campaign yet.'}
          </Typography>
          <Typography variant="body2">Give the brand your wallet address so they can enroll your cooler:</Typography>
          <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
            {publicKey.toBase58()}
          </Typography>
        </Stack>
      </CardShell>
    )
  }

  const period = currentPeriod(campaign, now)
  const ended = period !== null && period >= campaign.numPeriods
  const active = period !== null && !ended
  const claim = active ? claims.find((c) => c.campaign.equals(campaign.address) && c.owner.equals(publicKey) && c.period === period) ?? null : null
  const canCapture = active && (!claim || claim.state === 'captured' || claim.state === 'failed')
  const slotsLeft = claim && slot !== null ? claim.captureSlot + campaign.captureTtlSlots - slot : null
  const expired = slotsLeft !== null && slotsLeft < 0
  const winEnd = claim ? windowEndTs(campaign, claim) : 0

  const capture = () =>
    run('capture', async () => {
      if (period === null) return
      const r = await actions.startCapture(campaign, period)
      setLastTx(r.signature)
    }, 'Code issued. Write it on a card.')

  return (
    <Stack spacing={2}>
      <CardShell title="My cooler" icon={<StorefrontIcon color="primary" />}>
        <Stack spacing={1.5}>
          <CampaignSelect campaigns={mine} value={campaign} onChange={setSelectedKey} />
          <Typography variant="body2" color="text.secondary">
            Earn {fmtUsdc(campaign.rewardPerClaim)} USDC each period your cooler gives rival drinks at least {fmtBps(campaign.minRivalShareBps)} of the space. Your balance:{' '}
            <b>{usdc.amount === null ? '…' : fmtUsdc(usdc.amount)} USDC</b>
          </Typography>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
            {period === null && <Chip size="small" label="Campaign not started" />}
            {ended && <Chip size="small" label="Campaign ended" />}
            {active && <Chip size="small" color="primary" label={`Period ${period + 1} of ${campaign.numPeriods}`} />}
            {claim && <StateChip state={claim.state} />}
            <Typography variant="caption" color="text.secondary">
              Campaign <AddrLink address={campaign.address.toBase58()} />
            </Typography>
          </Stack>
        </Stack>
      </CardShell>

      {active && (
        <CardShell title="1. Get your code">
          <Stack spacing={1.5}>
            {!claim && <Typography color="text.secondary">Start a capture to get a fresh 5-character code from the blockchain. It proves the photo was taken now.</Typography>}
            {claim?.state === 'failed' && (
              <Alert severity="error">Last attempt did not pass ({fmtBps(claim.rivalShareBps)} rival share). You can fix the cooler and capture again this period.</Alert>
            )}
            {claim?.state === 'failed' && claim.hasPhoto && <FailedDetail claim={claim} />}
            {canCapture && (
              <Button variant="contained" onClick={() => void capture()} disabled={!!busy} sx={{ alignSelf: 'flex-start' }}>
                {busy === 'capture' ? 'Waiting for the chain…' : claim ? 'Get a new code' : 'Start capture'}
              </Button>
            )}
            {lastTx && <TxLink signature={lastTx} />}
            {claim?.state === 'captured' && (
              <>
                <Box sx={{ textAlign: 'center', py: 2, border: 2, borderStyle: 'dashed', borderColor: expired ? 'error.main' : 'secondary.main', borderRadius: 3 }}>
                  <Typography sx={{ fontFamily: 'monospace', fontWeight: 800, fontSize: { xs: 56, sm: 84 }, letterSpacing: { xs: 6, sm: 12 }, lineHeight: 1.1, textDecoration: expired ? 'line-through' : 'none' }}>
                    {claim.code}
                  </Typography>
                  <Typography variant="body2" color={expired ? 'error' : 'text.secondary'}>
                    {slotsLeft === null ? '' : expired ? 'Code expired. Get a new code.' : `Valid for about ${fmtDuration(slotsLeft * SLOT_SECS)} more`}
                  </Typography>
                </Box>
                <Alert severity="info">Write this code on a card and place it on the lower deck of the cooler, then take your photo with the card visible.</Alert>
              </>
            )}
          </Stack>
        </CardShell>
      )}

      {claim?.state === 'captured' && !expired && (
        <CardShell title="Photo and verification">
          <VerifyPanel key={`${claim.address.toBase58()}-${claim.captureSlot}`} campaign={campaign} claim={claim} />
        </CardShell>
      )}

      {claim && (claim.state === 'passed' || claim.state === 'disputed' || claim.state === 'paid') && (
        <CardShell title="Result">
          <Stack spacing={1.5}>
            {claim.state === 'passed' && (
              <>
                <Alert severity="success">Verified at {fmtBps(claim.rivalShareBps)} rival share. {now < winEnd ? 'The brand can still challenge it during the window.' : 'The challenge window is over.'}</Alert>
                {now < winEnd ? (
                  <Typography>
                    Payout unlocks in <b>{fmtDuration(winEnd - now)}</b>
                  </Typography>
                ) : (
                  <Button variant="contained" color="secondary" disabled={!!busy} onClick={() => void run('settle', async () => { setLastTx(await actions.settle(campaign, claim)); void usdc.refresh() }, 'Paid! USDC sent to your wallet.')} sx={{ alignSelf: 'flex-start' }}>
                    {busy === 'settle' ? 'Paying…' : `Settle: receive ${fmtUsdc(campaign.rewardPerClaim)} USDC`}
                  </Button>
                )}
              </>
            )}
            {claim.state === 'disputed' && <Alert severity="warning">The brand disputed this claim. The auditor will review the photo and decide.</Alert>}
            {claim.state === 'paid' && <Alert severity="success">Paid {fmtUsdc(campaign.rewardPerClaim)} USDC for this period. See you next period.</Alert>}
            {lastTx && <TxLink signature={lastTx} />}
          </Stack>
        </CardShell>
      )}
    </Stack>
  )
}
