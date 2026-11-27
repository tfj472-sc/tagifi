import { Chip, Paper, Stack, Typography } from '@mui/material'
import Grid from '@mui/material/Grid'
import VerifiedIcon from '@mui/icons-material/Verified'
import { CardShell } from '../components/CardShell'
import { CampaignSelect } from '../components/CampaignSelect'
import { ClaimRow } from '../components/ClaimRow'
import { AddrLink } from '../components/AddrLink'
import { useData } from '../hooks/useData'
import { useVaultBalance } from '../hooks/useTokenBalance'
import { fmtBps, fmtDuration, fmtUsdc } from '../lib/format'
import { campaignEndTs } from '../lib/model'

const Stat = ({ label, value }: { label: string; value: string }) => (
  <Paper variant="outlined" sx={{ p: 1.5, height: '100%' }}>
    <Typography variant="caption" color="text.secondary">
      {label}
    </Typography>
    <Typography variant="h6" sx={{ fontWeight: 700 }}>
      {value}
    </Typography>
  </Paper>
)

export default function LedgerTab() {
  const { campaigns, outlets, claims, selected, setSelectedKey, loaded, error, loading } = useData()
  const vault = useVaultBalance(selected?.vault ?? null)

  if (!selected) {
    return (
      <CardShell title="Public ledger" icon={<VerifiedIcon color="primary" />}>
        <Typography color="text.secondary">{error ? `Could not load campaigns: ${error}` : !loaded || loading ? 'Loading…' : 'No campaigns on this cluster yet.'}</Typography>
      </CardShell>
    )
  }
  const cl = claims.filter((c) => c.campaign.equals(selected.address)).sort((a, b) => b.period - a.period || a.owner.toBase58().localeCompare(b.owner.toBase58()))
  const ol = outlets.filter((o) => o.campaign.equals(selected.address))
  const count = (s: string) => cl.filter((c) => c.state === s).length
  const good = count('passed') + count('paid')
  const decided = good + count('failed')
  const rate = decided ? `${Math.round((good / decided) * 100)}%` : 'n/a'

  return (
    <Stack spacing={2}>
      <CardShell title="Public ledger" icon={<VerifiedIcon color="primary" />}>
        <Stack spacing={1.5}>
          <Typography variant="body2" color="text.secondary">
            Open to regulators, brands and dukas alike: every verified claim, payout and failure for a campaign, read straight from the blockchain. No wallet needed.
          </Typography>
          <CampaignSelect campaigns={campaigns} value={selected} onChange={setSelectedKey} />
          <Typography variant="caption" color="text.secondary">
            Campaign <AddrLink address={selected.address.toBase58()} /> · sponsor <AddrLink address={selected.sponsor.toBase58()} /> · vault <AddrLink address={selected.vault.toBase58()} /> · {selected.numPeriods} periods x {fmtDuration(selected.periodSecs)} · min rival share {fmtBps(selected.minRivalShareBps)} · ends {new Date(campaignEndTs(selected) * 1000).toLocaleDateString()}
          </Typography>
          <Grid container spacing={1.5}>
            <Grid size={{ xs: 6, md: 3 }}><Stat label="Outlets" value={String(ol.length)} /></Grid>
            <Grid size={{ xs: 6, md: 3 }}><Stat label="Compliance rate" value={rate} /></Grid>
            <Grid size={{ xs: 6, md: 3 }}><Stat label="Total paid" value={`${fmtUsdc(selected.totalPaid)} USDC`} /></Grid>
            <Grid size={{ xs: 6, md: 3 }}><Stat label="In vault" value={vault.amount === null ? '…' : `${fmtUsdc(vault.amount)} USDC`} /></Grid>
          </Grid>
          <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
            <Chip size="small" color="success" variant="outlined" label={`${count('passed')} passed`} />
            <Chip size="small" color="primary" label={`${count('paid')} paid`} />
            <Chip size="small" color="error" variant="outlined" label={`${count('failed')} failed`} />
            <Chip size="small" color="warning" variant="outlined" label={`${count('disputed')} disputed`} />
            <Chip size="small" color="info" variant="outlined" label={`${count('captured')} awaiting photo`} />
          </Stack>
        </Stack>
      </CardShell>

      <CardShell title="Outlets">
        <Stack spacing={1}>
          {ol.length === 0 && <Typography color="text.secondary">No outlets enrolled yet.</Typography>}
          {ol.map((o) => (
            <Paper key={o.address.toBase58()} variant="outlined" sx={{ p: 1.5 }}>
              <Stack direction="row" spacing={2} sx={{ flexWrap: 'wrap', rowGap: 0.5, alignItems: 'center' }}>
                <Typography variant="body2">
                  Duka <AddrLink address={o.owner.toBase58()} />
                </Typography>
                <Typography variant="body2">paid {o.paidCount}</Typography>
                <Typography variant="body2">failed {o.failedCount}</Typography>
                <Typography variant="caption" color="text.secondary">
                  outlet account <AddrLink address={o.address.toBase58()} />
                </Typography>
              </Stack>
            </Paper>
          ))}
        </Stack>
      </CardShell>

      <CardShell title="Claims by period">
        <Stack spacing={1}>
          {cl.length === 0 && <Typography color="text.secondary">No claims yet.</Typography>}
          {cl.map((c) => (
            <ClaimRow key={c.address.toBase58()} claim={c} />
          ))}
        </Stack>
      </CardShell>
    </Stack>
  )
}
