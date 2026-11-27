import { Box, Chip, Paper, Stack, Typography } from '@mui/material'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import CancelIcon from '@mui/icons-material/Cancel'
import { fmtBps } from '../lib/format'
import type { SignedVerdict } from '../lib/verifier'

const ROLE_LABEL = { modelA: 'AI model A', modelB: 'AI model B', auditor: 'Human auditor' } as const

export function VerdictCard({ v, expectedCode }: { v: SignedVerdict; expectedCode?: string }) {
  const d = v.detail ?? {}
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
        {v.pass ? <CheckCircleIcon color="success" fontSize="small" /> : <CancelIcon color="error" fontSize="small" />}
        <Typography sx={{ fontWeight: 700 }}>{ROLE_LABEL[v.role]}</Typography>
        <Chip size="small" label={v.pass ? 'PASS' : 'FAIL'} color={v.pass ? 'success' : 'error'} />
        <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
          {v.model}
        </Typography>
      </Stack>
      <Stack direction="row" spacing={2} sx={{ mt: 1, flexWrap: 'wrap', rowGap: 0.5 }}>
        <Typography variant="body2">
          Rival share: <b>{fmtBps(v.rivalShareBps)}</b>
          {d.rivalFacings !== undefined && d.totalFacings !== undefined && ` (${d.rivalFacings}/${d.totalFacings} facings)`}
        </Typography>
        <Typography variant="body2">
          Code read: <b style={{ fontFamily: 'monospace' }}>{v.codeRead || '(none)'}</b>
          {expectedCode && v.codeRead && (v.codeRead === expectedCode ? ' ✓' : ' ✗')}
        </Typography>
        {d.confidence !== undefined && (
          <Typography variant="body2">
            Confidence: <b>{Math.round(d.confidence * 100)}%</b>
          </Typography>
        )}
      </Stack>
      {d.decks && d.decks.length > 0 && (
        <Box sx={{ mt: 1, display: 'grid', gridTemplateColumns: 'repeat(4, auto)', columnGap: 2, rowGap: 0.25, fontSize: 13, justifyContent: 'start' }}>
          <b>Deck</b>
          <b>Incumbent</b>
          <b>Rival</b>
          <b>Unknown</b>
          {d.decks.map((k) => (
            <Box key={k.index} sx={{ display: 'contents' }}>
              <span>{k.index + 1}</span>
              <span>{k.incumbent}</span>
              <span>{k.rival}</span>
              <span>{k.unknown}</span>
            </Box>
          ))}
        </Box>
      )}
      {d.notes && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          {d.notes}
        </Typography>
      )}
    </Paper>
  )
}
