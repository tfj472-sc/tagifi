import { Chip } from '@mui/material'
import type { ChipProps } from '@mui/material'
import TimerIcon from '@mui/icons-material/Timer'
import TimerOffIcon from '@mui/icons-material/TimerOff'
import { fmtClock, useSaleClock } from '../lib/clock'

/** "Scan to pay · 07:42 left", ticking every second, or "Window closed" (nothing with `hideClosed`). */
export function SaleCountdown({ createdTs, windowSecs, size = 'small', sx, hideClosed, label = 'Scan to pay' }: { createdTs: number; windowSecs?: number; size?: ChipProps['size']; sx?: ChipProps['sx']; hideClosed?: boolean; label?: string }) {
  const { open, left } = useSaleClock({ createdTs, windowSecs })
  if (!open) return hideClosed ? null : <Chip size={size} variant="outlined" icon={<TimerOffIcon />} label="Window closed" sx={sx} />
  return (
    <Chip
      size={size}
      color={left <= 60 ? 'warning' : 'secondary'}
      icon={<TimerIcon />}
      label={`${label} · ${fmtClock(left)} left`}
      role="timer"
      sx={[{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }, ...(Array.isArray(sx) ? sx : [sx])]}
    />
  )
}
