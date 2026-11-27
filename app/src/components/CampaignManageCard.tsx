import { useState } from 'react'
import { Alert, Button, Divider, Stack, TextField, Typography } from '@mui/material'
import ManageAccountsIcon from '@mui/icons-material/ManageAccounts'
import { useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import { CardShell } from './CardShell'
import { CampaignSelect } from './CampaignSelect'
import { ClaimRow } from './ClaimRow'
import { AddrLink } from './AddrLink'
import { ConnectPrompt } from './ConnectPrompt'
import { useActions } from '../hooks/useActions'
import { useData } from '../hooks/useData'
import { useNow } from '../hooks/useNow'
import { useRunner } from '../hooks/useRunner'
import { useVaultBalance } from '../hooks/useTokenBalance'
import { bytesToHex } from '../lib/attestation'
import { fmtBps, fmtDuration, fmtTs, fmtUsdc, parseUsdc } from '../lib/format'
import { campaignEndTs, currentPeriod, windowEndTs } from '../lib/model'
import { lsGet } from '../lib/store'
import { explorerTxUrl } from '../lib/explorer'

export function CampaignManageCard() {
  const { publicKey } = useWallet()
  const { campaigns, claims, outlets, selected, setSelectedKey, loaded, error } = useData()
  const actions = useActions()
  const { busy, run } = useRunner()
  const now = useNow()
  const mine = campaigns.filter((c) => publicKey && c.sponsor.equals(publicKey))
  const campaign = mine.find((c) => c.address.equals(selected?.address ?? PublicKey.default)) ?? mine[0] ?? null
  const vault = useVaultBalance(campaign?.vault ?? null)
  const [fundAmt, setFundAmt] = useState('100')
  const [ownerText, setOwnerText] = useState('')
  const [cooler, setCooler] = useState('')
  const [lastTx, setLastTx] = useState<string | null>(null)

  if (!publicKey) return <CardShell title="Manage campaign" icon={<ManageAccountsIcon color="primary" />}><ConnectPrompt /></CardShell>
  if (!campaign) {
    return (
      <CardShell title="Manage campaign" icon={<ManageAccountsIcon color="primary" />}>
        <Typography color="text.secondary">
          {error ? `Could not load campaigns: ${error}` : !loaded ? 'Loading campaigns…' : 'You have no campaigns yet. Create one above.'}
        </Typography>
      </CardShell>
    )
  }

  const specKey = `cp.spec.${bytesToHex(campaign.specHash)}`
  const spec = lsGet(specKey)
  const period = currentPeriod(campaign, now)
  const ended = now >= campaignEndTs(campaign)
  const myClaims = claims.filter((c) => c.campaign.equals(campaign.address)).sort((a, b) => b.period - a.period)
  const myOutlets = outlets.filter((o) => o.campaign.equals(campaign.address))
  const tx = <T,>(key: string, fn: () => Promise<T>, ok: string) =>
    run(key, async () => {
      const r = await fn()
      if (typeof r === 'string') setLastTx(r)
      void vault.refresh()
      return r
    }, ok)

  return (
    <CardShell title="Manage campaign" icon={<ManageAccountsIcon color="primary" />}>
      <Stack spacing={2}>
        <CampaignSelect campaigns={mine} value={campaign} onChange={setSelectedKey} />
        <Stack spacing={0.5}>
          <Typography variant="h6">{campaign.name}</Typography>
          <Typography variant="body2" color="text.secondary">
            Vault balance: <b>{vault.amount === null ? '…' : fmtUsdc(vault.amount)} USDC</b> · reward {fmtUsdc(campaign.rewardPerClaim)} USDC / period · min rival share {fmtBps(campaign.minRivalShareBps)}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {campaign.numPeriods} periods x {fmtDuration(campaign.periodSecs)} · {campaign.threshold}-of-3 signatures · challenge window {fmtDuration(campaign.challengeSecs)} · code lifetime {campaign.captureTtlSlots} slots
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {ended ? 'Campaign ended' : period === null ? 'Not started yet' : `Now in period ${period + 1} of ${campaign.numPeriods}`} · outlets {campaign.outlets} · paid claims {campaign.claimsPaid} · total paid {fmtUsdc(campaign.totalPaid)} USDC
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Campaign <AddrLink address={campaign.address.toBase58()} /> · Vault <AddrLink address={campaign.vault.toBase58()} /> · Ends {fmtTs(campaignEndTs(campaign))}
          </Typography>
          {!spec && <Alert severity="info">The spec JSON for this campaign is not stored in this browser. Dukas will need to paste it to verify photos.</Alert>}
          {spec && (
            <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => void navigator.clipboard?.writeText(spec)}>
              Copy spec JSON (share with dukas on other devices)
            </Button>
          )}
        </Stack>

        <Divider />
        <Typography variant="subtitle2">Fund the vault</Typography>
        <Stack direction="row" spacing={1}>
          <TextField size="small" fullWidth label="Amount (USDC)" value={fundAmt} onChange={(e) => setFundAmt(e.target.value)} />
          <Button variant="contained" disabled={!!busy} onClick={() => void tx('fund', () => actions.fund(campaign, parseUsdc(fundAmt)), 'Vault funded')}>
            {busy === 'fund' ? '…' : 'Fund'}
          </Button>
        </Stack>

        <Typography variant="subtitle2">Enroll an outlet ({myOutlets.length} enrolled)</Typography>
        <Stack spacing={1}>
          <TextField size="small" label="Duka owner wallet address" value={ownerText} onChange={(e) => setOwnerText(e.target.value)} slotProps={{ htmlInput: { style: { fontFamily: 'monospace', fontSize: 12 } } }} />
          <Stack direction="row" spacing={1}>
            <TextField size="small" fullWidth label="Cooler ID / label (hashed)" value={cooler} onChange={(e) => setCooler(e.target.value)} />
            <Button
              variant="contained"
              disabled={!!busy || !ownerText.trim() || !cooler.trim()}
              onClick={() =>
                void tx('enroll', async () => {
                  let owner: PublicKey
                  try {
                    owner = new PublicKey(ownerText.trim())
                  } catch {
                    throw new Error('That is not a valid wallet address')
                  }
                  if (myOutlets.some((o) => o.owner.equals(owner))) throw new Error('This wallet is already enrolled in this campaign')
                  const r = await actions.enrollOutlet(campaign, owner, cooler)
                  setOwnerText('')
                  setCooler('')
                  return r
                }, 'Outlet enrolled')
              }
            >
              {busy === 'enroll' ? '…' : 'Enroll'}
            </Button>
          </Stack>
        </Stack>

        {ended && (
          <>
            <Typography variant="subtitle2">Withdraw leftover funds</Typography>
            <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={!!busy || !vault.amount} onClick={() => void tx('withdraw', () => actions.withdrawRemaining(campaign, vault.amount ?? 0n), 'Withdrawn to your wallet')}>
              Withdraw {vault.amount === null ? '' : fmtUsdc(vault.amount)} USDC
            </Button>
          </>
        )}
        {lastTx && (
          <Typography variant="caption">
            Last transaction:{' '}
            <a href={explorerTxUrl(lastTx)} target="_blank" rel="noreferrer">
              view on Explorer
            </a>
          </Typography>
        )}

        <Divider />
        <Typography variant="subtitle2">Claims</Typography>
        {myClaims.length === 0 && <Typography color="text.secondary">No claims yet. They appear when enrolled dukas start a capture.</Typography>}
        {myClaims.map((cl) => {
          const winEnd = windowEndTs(campaign, cl)
          const inWindow = cl.state === 'passed' && now < winEnd
          return (
            <ClaimRow key={cl.address.toBase58()} claim={cl}>
              {inWindow && (
                <>
                  <Button size="small" color="warning" variant="outlined" disabled={!!busy} onClick={() => void tx(`d${cl.period}`, () => actions.dispute(campaign, cl), 'Claim disputed. The auditor will decide.')}>
                    Dispute
                  </Button>
                  <Typography variant="caption">window closes in {fmtDuration(winEnd - now)}</Typography>
                </>
              )}
              {cl.state === 'passed' && !inWindow && (
                <Button size="small" variant="contained" disabled={!!busy} onClick={() => void tx(`s${cl.period}`, () => actions.settle(campaign, cl), 'Paid out to the duka')}>
                  Settle payout
                </Button>
              )}
            </ClaimRow>
          )
        })}
      </Stack>
    </CardShell>
  )
}
