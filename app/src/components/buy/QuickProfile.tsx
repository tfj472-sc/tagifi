import { useState } from 'react'
import { Alert, Checkbox, FormControlLabel, Stack, TextField, Typography } from '@mui/material'
import { useWallet } from '@solana/wallet-adapter-react'
import { reloadAccount, setAccount, useSession } from '../../auth/session'
import { useMpesaEnabled } from '../../hooks/useHealth'
import { friendlyError } from '../../lib/errors'
import { isKenyanPhone, saveProfile } from '../../lib/profile'
import { PillButton } from '../design'

/**
 * The shortest profile (name, phone, consent), shown inside a purchase when the buyer's new wallet needs the free SOL
 * top-up, which the API gives only to a profile's wallet. The full form is on #/account. Saving creates a profile
 * (the API's register replaces a whole profile), so it first reads the profile again: one that exists after all (made
 * in another tab, or one the session could not read) is kept as it is, and the purchase goes on with it.
 */
export function QuickProfile({ phone: phoneIn, onSaved, onCancel }: { phone: string; onSaved: () => void; onCancel: () => void }) {
  const session = useSession()
  const { publicKey, signMessage } = useWallet()
  const [name, setName] = useState(() => (session.label ?? '').split('@')[0].slice(0, 40))
  const [phone, setPhone] = useState(phoneIn)
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const mpesa = useMpesaEnabled()

  const save = async () => {
    if (!publicKey || !session.userId) return
    setBusy(true)
    setErr(null)
    try {
      const current = await reloadAccount()
      if (current === undefined) throw new Error('TagiFi could not read your profile just now, so nothing was saved. Try again in a moment.')
      if (current === null)
        setAccount(await saveProfile({ existing: null, userId: session.userId, wallet: publicKey.toBase58(), fields: { displayName: name, phone, roles: ['buyer'] }, signMessage }))
      onSaved()
    } catch (e) {
      setErr(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Stack spacing={1.5} component="form" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <Alert severity="info">Your new wallet needs a little SOL for network fees. Save your name and phone once and TagiFi sends it for free.</Alert>
      {err && <Alert severity="error">{err}</Alert>}
      <TextField label="Your name" value={name} onChange={(e) => setName(e.target.value)} slotProps={{ htmlInput: { maxLength: 40 } }} />
      <TextField label={mpesa ? 'Phone (M-Pesa, WhatsApp)' : 'Phone (WhatsApp)'} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} error={!!phone && !isKenyanPhone(phone)} helperText={phone && !isKenyanPhone(phone) ? 'A Kenyan mobile number, e.g. 0712 345 678' : ' '} slotProps={{ htmlInput: { inputMode: 'tel' } }} />
      <FormControlLabel
        control={<Checkbox checked={consent} onChange={(e) => setConsent(e.target.checked)} />}
        label={<Typography variant="body2">TagiFi may keep my name and phone and message me about my purchases (Kenya Data Protection Act). I can delete my profile at any time.</Typography>}
      />
      <Stack direction="row" spacing={1}>
        <PillButton type="submit" emphasis="key" disabled={busy || !consent || !name.trim() || !isKenyanPhone(phone)} sx={{ flex: 1 }}>
          Save and continue
        </PillButton>
        <PillButton emphasis="quiet" onClick={onCancel} disabled={busy}>Cancel</PillButton>
      </Stack>
    </Stack>
  )
}
