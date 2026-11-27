import { Chip } from '@mui/material'
import type { ClaimStateName } from '../lib/model'

const MAP: Record<ClaimStateName, { label: string; color: 'default' | 'success' | 'error' | 'warning' | 'info' | 'primary' }> = {
  captured: { label: 'Awaiting photo', color: 'info' },
  passed: { label: 'Passed', color: 'success' },
  failed: { label: 'Failed', color: 'error' },
  disputed: { label: 'Disputed', color: 'warning' },
  paid: { label: 'Paid', color: 'primary' },
}

export function StateChip({ state }: { state: ClaimStateName }) {
  const m = MAP[state]
  return <Chip size="small" label={m.label} color={m.color} variant={state === 'paid' ? 'filled' : 'outlined'} />
}
