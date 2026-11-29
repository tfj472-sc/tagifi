import { Box, LinearProgress, Stack, Typography } from '@mui/material'
import TimerIcon from '@mui/icons-material/Timer'
import TimerOffIcon from '@mui/icons-material/TimerOff'
import { fmtClock } from '../../lib/clock'
import { SALE_WINDOW_SECS } from '../../lib/sale'

interface Props {
  /** The window is open now, and the seconds left in it. */
  open: boolean
  left: number
  /** The listing's window (Sale.window_secs), for the progress bar; default the in-person window. */
  windowSecs?: number
  /** What the header says once the window has closed. */
  closedTitle: string
  /** The price lines (components/buy/prices.ts payLabels): the first one large, the second as "or ..." (none: the page shows the price). */
  prices: string[]
}

/** Top of the buy box: "Pay now · 07:42 left" with a progress bar (or "Payment window closed") and the price. */
export function SaleTimerHeader({ open, left, windowSecs = SALE_WINDOW_SECS, closedTitle, prices }: Props) {
  return (
    <Stack spacing={1}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        {open ? <TimerIcon color={left <= 60 ? 'warning' : 'secondary'} /> : <TimerOffIcon color="warning" />}
        {open ? (
          <Typography variant="h5" component="h2" role="timer" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
            Pay now · {fmtClock(left)} left
          </Typography>
        ) : (
          <Typography variant="h6" component="h2" sx={{ fontWeight: 700, lineHeight: 1.3 }}>{closedTitle}</Typography>
        )}
      </Stack>
      {open && (
        <LinearProgress
          variant="determinate"
          color={left <= 60 ? 'warning' : 'secondary'}
          value={Math.min(100, (left / windowSecs) * 100)}
          aria-label="Time left to pay"
          sx={{ height: 4, borderRadius: 999 }}
        />
      )}
      {prices.length > 0 && (
        <Box>
          <Typography variant="h4" component="p" sx={{ fontWeight: 700, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>{prices[0]}</Typography>
          {prices[1] && <Typography color="text.secondary">or {prices[1]}</Typography>}
        </Box>
      )}
    </Stack>
  )
}
