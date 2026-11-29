import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Box, CircularProgress, Stack, Typography } from '@mui/material'
import BlockIcon from '@mui/icons-material/Block'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import DoorFrontIcon from '@mui/icons-material/DoorFront'
import HourglassTopIcon from '@mui/icons-material/HourglassTop'
import TwoWheelerIcon from '@mui/icons-material/TwoWheeler'
import { WhatsAppButton } from '../components/buy/WhatsAppButton'
import { PillButton } from '../components/design'
import { useMpesaEnabled } from '../hooks/useHealth'
import { apiCourierContact, apiCourierHandover, apiCourierSetStatus, apiCourierView } from '../lib/api'
import type { CourierView } from '../lib/api'
import { friendlyError } from '../lib/errors'

const POLL_MS = 3000

/**
 * #/courier?t=<token> (the seller sends this link to the rider; `o=` is accepted and ignored). No login: the token is
 * the key, and it shows only what the courier needs: "Waiting for the buyer to scan and pay" or "PAID - hand over",
 * and the dropoff PIN only after payment. Large, for a phone held in one hand at the door. The courier can message the
 * buyer or the seller on WhatsApp (a wa.me link, for whoever turned it on; the number is never shown here).
 */
export default function CourierPage({ params }: { params: URLSearchParams }) {
  const token = params.get('t') ?? ''
  const [view, setView] = useState<CourierView | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const running = useRef(false)
  const mpesa = useMpesaEnabled()

  const load = useCallback(async () => {
    if (!token || running.current || document.visibilityState === 'hidden') return
    running.current = true
    try {
      setView(await apiCourierView(token))
      setErr(null)
    } catch (e) {
      setErr(friendlyError(e))
    } finally {
      running.current = false
    }
  }, [token])

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0)
    const t = window.setInterval(() => void load(), POLL_MS)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(t)
    }
  }, [load])

  const act = async (key: string, fn: () => Promise<CourierView | undefined>) => {
    setBusy(key)
    try {
      const v = await fn()
      if (v) setView(v)
      setErr(null)
    } catch (e) {
      setErr(friendlyError(e))
    } finally {
      setBusy(null)
    }
  }

  if (!token) return <Alert severity="warning">This courier link is incomplete. Ask the seller to send it again.</Alert>
  if (!view)
    return err ? (
      <Alert severity="error">{err}</Alert>
    ) : (
      <Stack sx={{ alignItems: 'center', py: 8 }} spacing={2}>
        <CircularProgress />
        <Typography color="text.secondary">Loading the delivery…</Typography>
      </Stack>
    )

  const paid = view.label === 'PAID - hand over'
  const stop = view.label === 'Cancelled' || view.label === 'Returned'
  const done = view.label === 'Delivered'
  const tone = paid || done ? 'success' : stop ? 'error' : 'warning'
  const manualSteps = view.delivery && view.delivery.provider !== 'uber' && !view.paid && !stop
  const deliveryStatus = view.delivery?.status

  return (
    <Stack spacing={2.5}>
      <Typography variant="overline" color="text.secondary" sx={{ textAlign: 'center' }}>TagiFi delivery · {view.itemName}</Typography>
      <Box
        role="status"
        aria-live="assertive"
        sx={(t) => ({
          borderRadius: '24px',
          p: { xs: 3, sm: 5 },
          textAlign: 'center',
          color: '#fff',
          bgcolor: t.palette[tone].main,
          boxShadow: 'none',
        })}
      >
        {paid || done ? <CheckCircleIcon sx={{ fontSize: 96 }} /> : stop ? <BlockIcon sx={{ fontSize: 88 }} /> : <HourglassTopIcon sx={{ fontSize: 88 }} />}
        <Typography component="h1" sx={{ fontWeight: 900, fontSize: { xs: 34, sm: 48 }, lineHeight: 1.1, mt: 1 }}>
          {paid ? 'PAID - hand over' : done ? 'Delivered' : stop ? 'Do not hand over' : 'Waiting for the buyer to scan and pay'}
        </Typography>
        <Typography sx={{ mt: 1.5, fontSize: 18, opacity: 0.95 }}>
          {paid
            ? 'The buyer has paid. Give them the item.'
            : done
              ? 'Thank you! This delivery is complete.'
              : stop
                ? view.label === 'Returned'
                  ? 'This order was not paid. Bring the item back to the seller.'
                  : 'This order was cancelled. Bring the item back to the seller.'
                : `Keep the item. The buyer scans its chip and pays ${mpesa ? 'with M-Pesa' : 'in USDC'} on their phone; this screen turns green when they have paid.`}
        </Typography>
        {paid && view.pin && (
          <Box sx={{ mt: 2.5 }}>
            <Typography sx={{ opacity: 0.9 }}>Dropoff PIN (the buyer’s app shows the same)</Typography>
            <Typography sx={{ fontSize: 56, fontWeight: 900, letterSpacing: 10, fontVariantNumeric: 'tabular-nums' }}>{view.pin}</Typography>
          </Box>
        )}
      </Box>

      {err && <Alert severity="error">{err}</Alert>}

      {paid && (
        <PillButton
          emphasis="key"
          color="success"
          disabled={!!busy}
          startIcon={busy === 'handover' ? <CircularProgress size={18} color="inherit" /> : <CheckCircleIcon />}
          onClick={() => void act('handover', () => apiCourierHandover(token, view.pin))}
          sx={{ py: 2, fontSize: 20 }}
        >
          I handed it over
        </PillButton>
      )}

      {manualSteps && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          {deliveryStatus !== 'picked_up' && deliveryStatus !== 'at_door' && (
            <PillButton size="large" disabled={!!busy} startIcon={<TwoWheelerIcon />} onClick={() => void act('pick', () => apiCourierSetStatus(token, 'picked_up'))} sx={{ flex: 1 }}>
              I picked it up
            </PillButton>
          )}
          {deliveryStatus !== 'at_door' && (
            <PillButton emphasis="key" disabled={!!busy} startIcon={<DoorFrontIcon />} onClick={() => void act('door', () => apiCourierSetStatus(token, 'at_door'))} sx={{ flex: 1 }}>
              I am at the buyer’s door
            </PillButton>
          )}
        </Stack>
      )}
      {!done && view.label !== 'Cancelled' && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'center' }} aria-label="Message on WhatsApp">
          <WhatsAppButton who="buyer" label="Message the buyer" load={() => apiCourierContact(token, 'buyer')} fullWidth />
          <WhatsAppButton who="seller" label="Message the seller" load={() => apiCourierContact(token, 'seller')} fullWidth />
        </Stack>
      )}

      {!paid && !stop && !done && (
        <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center' }}>
          This page refreshes by itself. Never hand the item over before it shows PAID: unpaid, the item still belongs to the seller and can
          be reported stolen.
        </Typography>
      )}
    </Stack>
  )
}
