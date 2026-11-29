import { useState } from 'react'
import { Alert, CircularProgress, MenuItem, Stack, TextField, Typography } from '@mui/material'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import type { DeliveryKind, OrderQuoteResponse } from '../../../shared/api-contract'
import { localPhone, useSession } from '../../auth/session'
import { useHealth } from '../../hooks/useHealth'
import { apiOrderBook, apiOrderQuote } from '../../lib/api'
import type { OrderView } from '../../lib/api'
import { friendlyError } from '../../lib/errors'
import { fmtKes } from '../../lib/format'
import { PROVIDER_LABEL } from '../../lib/orderView'
import { isKenyanPhone, kenyanE164 } from '../../lib/profile'
import { PillButton } from '../design'

/**
 * The seller books the courier for an armed order: the server's delivery provider (simulated or Uber Direct, with a
 * quote first) or their own courier (manual: e.g. Bolt Send, name and phone of the rider).
 */
export function CourierBooking({ order, onBooked }: { order: OrderView; onBooked: (o: OrderView) => void }) {
  const health = useHealth()
  const session = useSession()
  const serverKind = health?.mode.delivery
  const kinds: DeliveryKind[] = [...(serverKind && serverKind !== 'off' && serverKind !== 'manual' ? [serverKind] : []), 'manual']
  const [picked, setPicked] = useState<DeliveryKind | null>(null)
  const kind = picked ?? kinds[0]
  const [address, setAddress] = useState('')
  const [phoneTyped, setPhone] = useState<string | null>(null)
  const phone = phoneTyped ?? localPhone(session.account?.phone)
  const [service, setService] = useState('Bolt Send')
  const [rider, setRider] = useState('')
  const [riderPhone, setRiderPhone] = useState('')
  const [quote, setQuote] = useState<OrderQuoteResponse | null>(null)
  const [busy, setBusy] = useState<'quote' | 'book' | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const pickup = { address: address.trim(), phone: kenyanE164(phone), name: session.account?.displayName }
  const placeOk = address.trim().length >= 3 && isKenyanPhone(phone)
  const riderOk = kind !== 'manual' || !riderPhone || isKenyanPhone(riderPhone)

  const run = async (k: 'quote' | 'book') => {
    setBusy(k)
    setErr(null)
    try {
      if (k === 'quote') setQuote(await apiOrderQuote({ id: order.id, provider: kind, pickup }))
      else
        onBooked(
          await apiOrderBook({
            id: order.id,
            provider: kind,
            pickup,
            quoteId: quote?.provider === kind ? quote.quoteId : undefined,
            courier: kind === 'manual' ? { service: service.trim() || undefined, name: rider.trim() || undefined, phone: riderPhone ? kenyanE164(riderPhone) : undefined } : undefined,
          }),
        )
    } catch (e) {
      setErr(friendlyError(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Stack spacing={1.5}>
      <Typography variant="h6" component="h2">Book the courier</Typography>
      {err && <Alert severity="error">{err}</Alert>}
      <TextField select label="Courier" value={kind} onChange={(e) => { setPicked(e.target.value as DeliveryKind); setQuote(null) }}>
        {kinds.map((k) => (
          <MenuItem key={k} value={k}>{PROVIDER_LABEL[k]}</MenuItem>
        ))}
      </TextField>
      <TextField label="Pickup address" placeholder="Where the courier collects the item" value={address} onChange={(e) => { setAddress(e.target.value); setQuote(null) }} multiline minRows={2} slotProps={{ htmlInput: { maxLength: 200 } }} />
      <TextField label="Your phone (for the courier)" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} error={!!phone && !isKenyanPhone(phone)} slotProps={{ htmlInput: { inputMode: 'tel' } }} />
      {kind === 'manual' && (
        <>
          <TextField label="Courier service" value={service} onChange={(e) => setService(e.target.value)} placeholder="e.g. Bolt Send, Sendy, a motorbike rider" />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <TextField label="Rider’s name (optional)" value={rider} onChange={(e) => setRider(e.target.value)} sx={{ flex: 1 }} />
            <TextField label="Rider’s phone (optional)" type="tel" value={riderPhone} onChange={(e) => setRiderPhone(e.target.value)} error={!riderOk} sx={{ flex: 1 }} slotProps={{ htmlInput: { inputMode: 'tel' } }} />
          </Stack>
          <Typography variant="body2" color="text.secondary">After booking you get a courier link: send it to the rider. It shows only “Waiting for payment” or “PAID - hand over”.</Typography>
        </>
      )}
      {kind !== 'manual' && quote && (
        <Alert severity="info">
          {PROVIDER_LABEL[quote.provider]}: {fmtKes(quote.feeKes)} delivery fee{quote.etaMin ? `, about ${quote.etaMin} min` : ''}.
        </Alert>
      )}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        {kind !== 'manual' && (
          <PillButton disabled={!!busy || !placeOk} onClick={() => void run('quote')} startIcon={busy === 'quote' ? <CircularProgress size={16} color="inherit" /> : undefined}>
            Get a quote
          </PillButton>
        )}
        <PillButton emphasis="key" disabled={!!busy || !placeOk || !riderOk} onClick={() => void run('book')} startIcon={busy === 'book' ? <CircularProgress size={16} color="inherit" /> : <LocalShippingIcon />}>
          Book courier
        </PillButton>
      </Stack>
    </Stack>
  )
}
