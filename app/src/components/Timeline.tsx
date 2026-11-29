import { Box, Chip, Stack, Typography } from '@mui/material'
import { fmtKes, fmtTs, fmtUsdc } from '../lib/format'
import { kindLabel } from '../lib/model'
import type { RecordView } from '../lib/model'
import { AddrLink } from './AddrLink'

export function Timeline({ records }: { records: RecordView[] }) {
  const sorted = [...records].sort((a, b) => b.index - a.index)
  if (!sorted.length) return <Typography color="text.secondary">No history yet.</Typography>
  return (
    <Stack spacing={1.5}>
      {sorted.map((r) => (
        <Box key={r.address.toBase58()} sx={{ borderLeft: 3, borderColor: r.kind === 'Register' ? 'secondary.main' : 'primary.main', pl: 1.5 }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
            <Typography sx={{ fontWeight: 700 }}>#{r.index} {kindLabel[r.kind]}</Typography>
            {r.kind === 'SaleUsdc' && <Chip size="small" label={`${fmtUsdc(r.priceUsdc)} USDC`} />}
            {r.kind === 'SaleMpesa' && <Chip size="small" label={fmtKes(r.priceKes)} />}
          </Stack>
          <Typography variant="body2" color="text.secondary">
            <AddrLink address={r.from.toBase58()} /> → <AddrLink address={r.to.toBase58()} /> · {fmtTs(r.ts)}
          </Typography>
        </Box>
      ))}
    </Stack>
  )
}
