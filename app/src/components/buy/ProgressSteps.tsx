import type { ReactNode } from 'react'
import { Box, CircularProgress, Stack, Typography } from '@mui/material'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import ErrorIcon from '@mui/icons-material/Error'
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked'

export type StepState = 'done' | 'active' | 'todo' | 'error'
export interface ProgressStep {
  key: string
  label: ReactNode
  detail?: ReactNode
  state: StepState
}

const ICON: Record<StepState, ReactNode> = {
  done: <CheckCircleIcon color="success" />,
  active: <CircularProgress size={20} thickness={5} />,
  todo: <RadioButtonUncheckedIcon color="disabled" />,
  error: <ErrorIcon color="error" />,
}

/** A short vertical list of what is happening: done (check), now (spinner), next (circle), failed (red). */
export function ProgressSteps({ steps, label }: { steps: ProgressStep[]; label: string }) {
  return (
    <Stack component="ol" spacing={1.25} aria-label={label} aria-live="polite" sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {steps.map((s) => (
        <Stack component="li" key={s.key} direction="row" spacing={1.25} sx={{ alignItems: 'flex-start' }} aria-current={s.state === 'active' ? 'step' : undefined}>
          <Box sx={{ width: 24, height: 24, display: 'grid', placeItems: 'center', flexShrink: 0, mt: '1px' }}>{ICON[s.state]}</Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography sx={{ fontWeight: s.state === 'active' ? 800 : 600, color: s.state === 'todo' ? 'text.secondary' : 'text.primary', lineHeight: 1.35 }}>
              {s.label}
            </Typography>
            {s.detail && (
              <Typography variant="body2" color={s.state === 'error' ? 'error' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
                {s.detail}
              </Typography>
            )}
          </Box>
        </Stack>
      ))}
    </Stack>
  )
}
