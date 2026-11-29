import { useState } from 'react'
import { Alert, CircularProgress, Stack, TextField, Typography } from '@mui/material'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import { localPhone, useSession } from '../../auth/session'
import { useMpesaEnabled } from '../../hooks/useHealth'
import { go, orderHref } from '../../hooks/useRoute'
import { apiOrderCreate } from '../../lib/api'
import { friendlyError } from '../../lib/errors'
import type { ItemView, SaleView } from '../../lib/model'
import { isKenyanPhone, kenyanE164 } from '../../lib/profile'
import { InlineAuthButtons } from '../AuthButtons'
import { payText } from '../buy/prices'
import { PillButton } from '../design'

/**
 * "Order with delivery" on an item page: the dropoff address and phone (from the profile), then POST /api/orders
 * op=create. Nothing is paid here: the buyer pays at the door, after scanning the chip.
 */
export function OrderForm({ item, sale }: { item: ItemView; sale: SaleView }) {
  const session = useSession()
  const account = session.account
  const [address, setAddress] = useState('')
  const [phoneTyped, setPhone] = useState<string | null>(null)
  const phone = phoneTyped ?? localPhone(account?.phone)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const next = `item?a=${encodeURIComponent(item.address.toBase58())}`
  const mpesa = useMpesaEnabled()

  if (!session.enabled) return <Alert severity="info">Delivery orders need TagiFi accounts, which are not set up on this server.</Alert>
  if (!session.authenticated)
    return (
      <Stack spacing={1.5}>
        <Typography color="text.secondary">Sign up or log in to order. Nothing is paid until the courier is at your door.</Typography>
        <InlineAuthButtons signupLabel="Sign up to order" />
      </Stack>
    )
  if (account === undefined)
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <CircularProgress size={16} />
        <Typography color="text.secondary">Loading your profile…</Typography>
      </Stack>
    )
  if (account === null)
    return (
      <Alert severity="info" action={<PillButton emphasis="quiet" size="small" onClick={() => go('account', `next=${encodeURIComponent(next)}`)}>Profile</PillButton>}>
        {session.accountError ? `Could not read your profile: ${session.accountError}` : 'Add your name and phone first: the courier and the seller need them.'}
      </Alert>
    )

  const submit = async () => {
    setBusy(true)
    setErr(null)
    try {
      const o = await apiOrderCreate({
        item: item.address.toBase58(),
        dropoff: { address: address.trim(), phone: kenyanE164(phone), name: account.displayName, notes: notes.trim() || undefined },
      })
      window.location.hash = orderHref(o.id)
    } catch (e) {
      setErr(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Stack spacing={1.5} component="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
      {err && <Alert severity="error">{err}</Alert>}
      <TextField label="Delivery address" placeholder="Street, building, area (e.g. Ngong Rd, Prestige Plaza, 3rd floor)" value={address} onChange={(e) => setAddress(e.target.value)} multiline minRows={2} required slotProps={{ htmlInput: { maxLength: 200 } }} />
      <TextField
        label="Your phone (for the courier)"
        type="tel"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        error={!!phone && !isKenyanPhone(phone)}
        helperText={phone && !isKenyanPhone(phone) ? 'A Kenyan mobile number, e.g. 0712 345 678' : ' '}
        slotProps={{ htmlInput: { inputMode: 'tel' } }}
      />
      <TextField label="Note for the courier (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} slotProps={{ htmlInput: { maxLength: 200 } }} />
      <Alert severity="info">
        You pay {payText(sale, mpesa)} only when the courier is at your door: you scan the chip, {mpesa ? 'pay with M-Pesa' : 'pay in USDC from your wallet'},
        and the courier hands it over once the app shows “PAID”. Until then the item stays the seller’s.
      </Alert>
      <PillButton type="submit" emphasis="key" startIcon={busy ? <CircularProgress size={18} color="inherit" /> : <LocalShippingIcon />} disabled={busy || address.trim().length < 3 || !isKenyanPhone(phone)}>
        Place order (pay on handover)
      </PillButton>
    </Stack>
  )
}
