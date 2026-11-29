import { Alert, Button, InputAdornment, Stack, TextField, Typography } from '@mui/material'
import PhoneAndroidIcon from '@mui/icons-material/PhoneAndroid'
import { fmtClock } from '../../lib/clock'
import { fmtKes } from '../../lib/format'
import type { SaleView } from '../../lib/model'
import { mpesaActive, mpesaCanStart } from '../../lib/mpesaCheckout'
import type { MpesaPaid, MpesaPhase } from '../../lib/mpesaCheckout'
import { ProgressSteps } from './ProgressSteps'
import type { ProgressStep, StepState } from './ProgressSteps'

interface Props {
  sale: SaleView
  /** The sale window is open now. */
  open: boolean
  mp: MpesaPhase
  /** The server takes mock payments (they confirm by themselves). */
  mock: boolean
  phone: string
  onPhone: (v: string) => void
  /** Another step (a tap, a wallet signature) is running. */
  working: boolean
  /** Preparing the payment: SOL for fees, the chip tap, the request to M-Pesa. */
  sending: boolean
  /** complete_mpesa_sale is on its way (started by itself once the payment is confirmed). */
  completing: boolean
  /** What the fee guard is doing (getting SOL for fees), if anything. */
  note: string | null
  /** Seconds left of the M-Pesa grace after the window (for a payment started inside it). */
  graceLeft: number
  /** Send the payment prompt to `phone`. */
  onPay: () => void
  /** Finish on-chain with the oracle's payment proof (retry after a failed automatic attempt). */
  onComplete: (paid: MpesaPaid) => void
}

/**
 * M-Pesa, the primary way to pay: the phone number (prefilled from the profile), one button, then the progress:
 * request sent -> confirm with the M-Pesa PIN -> payment received -> ownership moves on Solana (sent by itself as
 * soon as the payment is confirmed).
 */
export function MpesaPanel({ sale, open, mp, mock, phone, onPhone, working, sending, completing, note, graceLeft, onPay, onComplete }: Props) {
  const started = mpesaActive(mp)
  const paid = mp.phase === 'paid'
  const steps: ProgressStep[] = [
    {
      key: 'send',
      label: started ? `Payment request sent to ${phone.trim()}` : 'Sending the payment request',
      detail: !started && note ? note : undefined,
      state: started ? 'done' : 'active',
    },
    {
      key: 'confirm',
      label: 'Confirm on your phone: enter your M-Pesa PIN',
      detail: mp.phase === 'waiting' ? (mock ? 'Mock M-Pesa: this confirms by itself in a few seconds.' : 'Look for the M-Pesa prompt on your phone.') : undefined,
      state: paid ? 'done' : mp.phase === 'waiting' ? 'active' : 'todo',
    },
    {
      key: 'paid',
      label: paid ? `Payment received (receipt ${mp.receipt})` : 'Payment received',
      state: paid ? 'done' : 'todo',
    },
    {
      key: 'chain',
      label: 'Ownership moves to you on Solana',
      detail: completing ? note ?? 'Approve in your wallet if it asks.' : undefined,
      state: (completing ? 'active' : 'todo') as StepState,
    },
  ]

  return (
    <Stack spacing={1.5}>
      {!started && !sending && (
        <>
          <TextField
            label="M-Pesa phone number"
            placeholder="07XX XXX XXX"
            type="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => onPhone(e.target.value)}
            slotProps={{ input: { startAdornment: <InputAdornment position="start"><PhoneAndroidIcon fontSize="small" /></InputAdornment> }, htmlInput: { inputMode: 'tel' } }}
          />
          {mock && <Typography variant="body2" color="text.secondary">Demo: M-Pesa is simulated here and confirms by itself.</Typography>}
        </>
      )}
      {mpesaCanStart(mp) && open && !sending && (
        <Button variant="contained" color="success" size="large" disabled={!phone.trim() || working} onClick={onPay} sx={{ py: 1.5, fontSize: 18 }}>
          Pay {fmtKes(sale.priceKes)} with M-Pesa
        </Button>
      )}
      {mp.phase === 'failed' && !sending && <Alert severity="error">{mp.reason}. You can try again.</Alert>}
      {(started || sending) && <ProgressSteps steps={steps} label="M-Pesa payment progress" />}
      {paid && !open && (
        <Alert severity="warning">The payment window has closed, but your M-Pesa payment started in time: it must be completed within {fmtClock(graceLeft)}.</Alert>
      )}
      {paid && !completing && (
        <Button variant="contained" size="large" disabled={working || (!open && graceLeft <= 0)} onClick={() => onComplete(mp)}>
          Complete purchase
        </Button>
      )}
    </Stack>
  )
}
