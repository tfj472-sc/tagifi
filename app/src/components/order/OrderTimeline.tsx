import { Box, Stack, Typography } from '@mui/material'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked'
import RemoveCircleOutlineIcon from '@mui/icons-material/RemoveCircleOutlined'
import type { OrderView } from '../../lib/api'
import { orderSteps } from '../../lib/orderView'

const time = (ms?: number) => (ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '')

/** The order's steps from "Ordered" to "Handed over", with the time each was reached. */
export function OrderTimeline({ order }: { order: Pick<OrderView, 'state' | 'history'> }) {
  const steps = orderSteps(order)
  return (
    <Stack component="ol" spacing={0} aria-label="Order progress" sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {steps.map((s, i) => (
        <Stack component="li" key={s.state} direction="row" spacing={1.25} aria-current={s.step === 'active' ? 'step' : undefined}>
          <Stack sx={{ alignItems: 'center', width: 24, flexShrink: 0 }}>
            {s.step === 'done' ? (
              <CheckCircleIcon color="success" fontSize="small" />
            ) : s.step === 'active' ? (
              <Box sx={{ width: 18, height: 18, m: '1px', borderRadius: '50%', border: '3px solid', borderColor: 'primary.main', bgcolor: 'background.paper' }} />
            ) : s.step === 'skipped' ? (
              <RemoveCircleOutlineIcon color="disabled" fontSize="small" />
            ) : (
              <RadioButtonUncheckedIcon color="disabled" fontSize="small" />
            )}
            {i < steps.length - 1 && <Box sx={{ width: 2, flex: 1, minHeight: 14, bgcolor: s.step === 'done' ? 'success.main' : 'divider', my: 0.25 }} />}
          </Stack>
          <Box sx={{ pb: 1.25, minWidth: 0 }}>
            <Typography sx={{ fontWeight: s.step === 'active' ? 800 : 600, color: s.step === 'todo' || s.step === 'skipped' ? 'text.secondary' : 'text.primary', lineHeight: 1.3 }}>
              {s.label}
            </Typography>
            {s.at && <Typography variant="caption" color="text.secondary">{time(s.at)}</Typography>}
          </Box>
        </Stack>
      ))}
    </Stack>
  )
}
