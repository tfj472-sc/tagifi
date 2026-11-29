import { Alert, Box, Card, Chip, Link, Stack, Typography } from '@mui/material'
import GppGoodIcon from '@mui/icons-material/GppGood'
import { AddrLink } from '../AddrLink'
import { ItemPhoto } from '../ItemPhoto'
import { itemHref } from '../../hooks/useRoute'
import { fmtTs, isZero } from '../../lib/format'
import { catLabel } from '../../lib/listing'
import { EmptyState } from './BizUi'
import type { BizData } from './useBizData'

/** Stolen reports on the business's items, newest first. */
export function AlertsTab({ biz, wallet }: { biz: BizData; wallet: string }) {
  const stolen = [...biz.stolen].sort((a, b) => b.stolenTs - a.stolenTs)
  if (!stolen.length)
    return <EmptyState icon={GppGoodIcon} title="No stolen reports" text="If an owner reports one of your items stolen, it shows here. It then shows red to anyone who taps it and cannot be sold or transferred." />
  return (
    <Stack spacing={1.5}>
      <Alert severity="error">
        {stolen.length === 1 ? 'One of your items is' : `${stolen.length} of your items are`} reported stolen. Stolen items show red to anyone who
        taps them and cannot be sold, listed or transferred until the owner marks them recovered. If someone offers one to you, do not buy it.
      </Alert>
      {stolen.map((it) => {
        const k = it.address.toBase58()
        return (
          <Card key={k} sx={{ borderColor: 'error.main', borderWidth: 2 }}>
            <Stack direction="row" spacing={1.5} sx={{ p: { xs: 1.25, sm: 1.5 }, alignItems: 'flex-start' }}>
              <Box component="a" href={itemHref(k)} tabIndex={-1} aria-hidden sx={{ display: 'block', width: { xs: 76, sm: 100 }, flexShrink: 0, borderRadius: 2, overflow: 'hidden' }}>
                <ItemPhoto item={k} category={it.category} name={it.name} iconSize={28} />
              </Box>
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <Link href={itemHref(k)} underline="hover" color="inherit" sx={{ fontWeight: 800, overflowWrap: 'anywhere' }}>{it.name}</Link>
                  <Chip size="small" color="error" label="STOLEN" sx={{ fontWeight: 800 }} />
                </Stack>
                <Typography variant="body2" color="text.secondary">{catLabel(it.category)} · reported {fmtTs(it.stolenTs)}</Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                  Reported by the owner {it.owner.toBase58() === wallet ? '(you)' : <AddrLink address={it.owner.toBase58()} />} ·{' '}
                  {isZero(it.reportHash) ? 'no police reference given' : 'police reference recorded (hashed)'}
                </Typography>
              </Box>
            </Stack>
          </Card>
        )
      })}
    </Stack>
  )
}
