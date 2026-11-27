import type { ReactNode } from 'react'
import { Paper, Stack, Typography } from '@mui/material'
import { StateChip } from './StateChip'
import { AddrLink } from './AddrLink'
import { fmtBps } from '../lib/format'
import type { ClaimView } from '../lib/model'

export function ClaimRow({ claim, children }: { claim: ClaimView; children?: ReactNode }) {
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
        <Typography sx={{ fontWeight: 700 }}>Period {claim.period + 1}</Typography>
        <StateChip state={claim.state} />
        {claim.hasPhoto && <Typography variant="body2">share {fmtBps(claim.rivalShareBps)}</Typography>}
      </Stack>
      <Stack direction="row" spacing={2} sx={{ mt: 0.5, flexWrap: 'wrap', rowGap: 0.25 }}>
        <Typography variant="caption" color="text.secondary">
          duka <AddrLink address={claim.owner.toBase58()} />
        </Typography>
        <Typography variant="caption" color="text.secondary">
          claim <AddrLink address={claim.address.toBase58()} />
        </Typography>
      </Stack>
      {children && <Stack direction="row" spacing={1} sx={{ mt: 1, flexWrap: 'wrap', rowGap: 1, alignItems: 'center' }}>{children}</Stack>}
    </Paper>
  )
}
