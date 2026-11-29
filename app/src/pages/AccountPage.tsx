import { useState } from 'react'
import { Alert, Box, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, FormGroup, InputAdornment, Stack, Switch, TextField, Typography } from '@mui/material'
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet'
import BusinessIcon from '@mui/icons-material/Business'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import WhatsAppIcon from '@mui/icons-material/WhatsApp'
import { useWallet } from '@solana/wallet-adapter-react'
import type { Account, AccountRole } from '../../shared/api-contract'
import { setAccount, useSession } from '../auth/session'
import { InlineAuthButtons } from '../components/AuthButtons'
import { GlassCard, MetaRow, PillButton, SectionHeader } from '../components/design'
import { useMpesaEnabled } from '../hooks/useHealth'
import { useNotify } from '../hooks/useNotify'
import { go, goNext, hrefTo } from '../hooks/useRoute'
import { apiAccountDelete, apiAccountUpdate } from '../lib/api'
import { friendlyError } from '../lib/errors'
import { shorten } from '../lib/explorer'
import { isKenyanPhone, phoneAfterPrefix, saveProfile } from '../lib/profile'

const roleText = (mpesaOn: boolean): Record<AccountRole, { label: string; sub: string }> => ({
  buyer: { label: 'Buy', sub: mpesaOn ? 'Scan chips and pay with M-Pesa or USDC' : 'Scan chips and pay in USDC from your wallet' },
  seller: { label: 'Sell', sub: 'Sell your items in person or with delivery' },
  business: { label: 'Register as a business', sub: 'A shop that tags and registers items (verified first)' },
})

/** The privacy note under the WhatsApp switch. */
const WHATSAPP_NOTE = 'Your number is never shown in TagiFi. It is only inside a WhatsApp link given to the other person in your sale or order.'

/** The number the API puts in a WhatsApp link (contact.ts): a Kenyan mobile in E.164. */
const hasWhatsAppNumber = (a: Account): boolean => typeof a.phone === 'string' && /^\+254\d{9}$/.test(a.phone)

/**
 * #/account (?next=<route>): the TagiFi profile, after the first login and from the account menu: display name, Kenyan
 * phone (order messages, the WhatsApp link when the user turns WhatsApp chat on, and M-Pesa prompts when M-Pesa is on),
 * roles, consent. Saved through /api/account with the wallet that signs purchases.
 */
export default function AccountPage({ params }: { params: URLSearchParams }) {
  const session = useSession()
  const mpesaOn = useMpesaEnabled()
  const next = params.get('next')

  const head = (title: string, sub: string) => (
    <Box>
      <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 30, sm: 38 }, lineHeight: 1.1 }}>{title}</Typography>
      <Typography color="text.secondary" sx={{ maxWidth: 640, mt: 0.75 }}>{sub}</Typography>
    </Box>
  )

  if (!session.enabled) return <Alert severity="info">TagiFi accounts are not set up on this server (no Privy app id). You can still use a wallet directly.</Alert>
  if (!session.ready || (session.authenticated && session.account === undefined))
    return (
      <Stack sx={{ alignItems: 'center', py: 6 }}>
        <CircularProgress />
      </Stack>
    )
  if (!session.authenticated)
    return (
      <Stack spacing={2.5}>
        {head(
          'Your TagiFi account',
          `Sign up with Google or email: TagiFi creates your wallet, so you can ${mpesaOn ? 'buy with M-Pesa or USDC' : 'pay in USDC'} and own your items on Solana.`,
        )}
        <GlassCard padding="lg">
          <InlineAuthButtons />
        </GlassCard>
      </Stack>
    )

  const account = session.account ?? null
  return (
    <Stack spacing={2.5}>
      {account
        ? head('My profile', 'Your name and phone are shared only with the other side of an order and its courier.')
        : head('Welcome to TagiFi', 'One more step: your name and phone. Then scan a chip to buy, or sell your own items.')}
      {session.accountError && <Alert severity="warning">Could not read your profile: {session.accountError}</Alert>}
      {/* keyed by the user, not by updatedAt: turning WhatsApp chat on or off must not reset what is being typed */}
      <ProfileForm key={account?.userId ?? 'new'} existing={account} next={next} mpesaOn={mpesaOn} />
      {account && <WhatsAppCard account={account} />}
      {account && (
        <GlassCard label="More">
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <PillButton startIcon={<LocalShippingIcon />} href={hrefTo('orders')}>My orders</PillButton>
            <PillButton startIcon={<BusinessIcon />} href={hrefTo('biz')}>Business</PillButton>
            <DeleteProfile />
          </Stack>
        </GlassCard>
      )}
    </Stack>
  )
}

/**
 * WhatsApp chat on or off for a saved profile, at once (optimistic: the switch moves first and moves back if the API
 * refuses). The number is the profile's phone; the API only ever puts it inside a wa.me link for a counterpart.
 */
function WhatsAppCard({ account }: { account: Account }) {
  const notify = useNotify()
  // the value being saved; null shows the profile's own
  const [pending, setPending] = useState<boolean | null>(null)
  const on = pending ?? account.whatsappOptIn
  const numberOk = hasWhatsAppNumber(account)

  const toggle = async (next: boolean) => {
    setPending(next)
    try {
      const r = await apiAccountUpdate({ whatsappOptIn: next })
      setAccount(r.account)
      notify(next ? 'WhatsApp chat is on.' : 'WhatsApp chat is off.', 'success')
    } catch (e) {
      notify(`Could not change WhatsApp chat: ${friendlyError(e)}`, 'error')
    } finally {
      setPending(null)
    }
  }

  return (
    <GlassCard label="WhatsApp">
      <Stack spacing={1.5}>
        <FormControlLabel
          sx={{ m: 0, alignItems: 'flex-start', justifyContent: 'space-between', gap: 2 }}
          labelPlacement="start"
          control={
            <Switch
              checked={on}
              disabled={pending !== null || (!numberOk && !on)}
              onChange={(e) => void toggle(e.target.checked)}
              slotProps={{ input: { 'aria-describedby': 'whatsapp-note' } }}
            />
          }
          label={
            <Stack direction="row" spacing={1.25} sx={{ alignItems: 'flex-start' }}>
              <WhatsAppIcon sx={{ color: '#25D366', mt: 0.25 }} aria-hidden />
              <Typography sx={{ fontWeight: 600 }}>Let people I trade with message me on WhatsApp</Typography>
            </Stack>
          }
        />
        <Typography id="whatsapp-note" variant="body2" color="text.secondary">
          {WHATSAPP_NOTE}
        </Typography>
        {numberOk ? (
          on && <Typography variant="body2" color="text.secondary">WhatsApp number: the phone in your profile above.</Typography>
        ) : (
          <Alert severity="info">Add your WhatsApp number (your phone) in the profile above and save it first.</Alert>
        )}
      </Stack>
    </GlassCard>
  )
}

function ProfileForm({ existing, next, mpesaOn }: { existing: Account | null; next: string | null; mpesaOn: boolean }) {
  const session = useSession()
  const notify = useNotify()
  const { publicKey, signMessage } = useWallet()
  const [name, setName] = useState(() => existing?.displayName ?? (session.label ?? '').split('@')[0].slice(0, 40))
  const [phone, setPhone] = useState(() => phoneAfterPrefix(existing?.phone))
  const [roles, setRoles] = useState<AccountRole[]>(() => existing?.roles ?? ['buyer', 'seller'])
  const [consent, setConsent] = useState(!!existing)
  // a new profile chooses WhatsApp chat here (sent with "Create profile"); a saved one uses the WhatsApp card
  const [optIn, setOptIn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const wallet = publicKey?.toBase58() ?? null
  const phoneOk = isKenyanPhone(phone)
  const toggle = (r: AccountRole) => setRoles((rs) => (rs.includes(r) ? rs.filter((x) => x !== r) : [...rs, r]))
  const canSave = !!wallet && !!session.userId && name.trim().length > 0 && phoneOk && roles.length > 0 && consent && !busy
  const roleTexts = roleText(mpesaOn)

  const save = async () => {
    if (!wallet || !session.userId) return
    setBusy(true)
    setErr(null)
    try {
      const a = await saveProfile({
        existing,
        userId: session.userId,
        wallet,
        fields: { displayName: name, phone, roles, ...(existing ? {} : { whatsappOptIn: optIn }) },
        signMessage,
      })
      setAccount(a)
      // show what the API stored (the trimmed name, the normalised phone)
      setName(a.displayName)
      setPhone(phoneAfterPrefix(a.phone))
      setRoles(a.roles)
      notify(existing ? 'Profile saved.' : 'Welcome to TagiFi!', 'success')
      const newBusiness = a.roles.includes('business') && !existing?.roles.includes('business')
      if (newBusiness) go('biz')
      else if (next) goNext(next)
      else if (!existing) go('scan')
    } catch (e) {
      setErr(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <GlassCard label={existing ? 'Profile' : 'Your profile'} padding="lg">
      <Stack spacing={2.25} component="form" onSubmit={(e) => { e.preventDefault(); void save() }}>
        {err && <Alert severity="error">{err}</Alert>}
        <TextField label="Display name" value={name} onChange={(e) => setName(e.target.value)} required helperText="Shown to the other side of an order" slotProps={{ htmlInput: { maxLength: 40 } }} />
        <TextField
          label={mpesaOn ? 'Phone (M-Pesa and WhatsApp)' : 'Phone (WhatsApp)'}
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value.replace(/[^\d\s+]/g, ''))}
          required
          error={!!phone && !phoneOk}
          helperText={
            phone && !phoneOk
              ? 'A Kenyan mobile number, e.g. 712 345 678'
              : mpesaOn
                ? 'M-Pesa payment prompts and order updates go here'
                : 'Order and delivery updates go here. WhatsApp chat stays off unless you turn it on.'
          }
          slotProps={{ input: { startAdornment: <InputAdornment position="start">+254</InputAdornment> }, htmlInput: { inputMode: 'tel', autoComplete: 'tel-national', 'aria-label': 'Phone number after +254' } }}
        />
        {!existing && (
          <Box>
            <FormControlLabel
              sx={{ m: 0, alignItems: 'flex-start', justifyContent: 'space-between', gap: 2, width: '100%' }}
              labelPlacement="start"
              control={<Switch checked={optIn} onChange={(e) => setOptIn(e.target.checked)} slotProps={{ input: { 'aria-describedby': 'whatsapp-note-new' } }} />}
              label={
                <Stack direction="row" spacing={1.25} sx={{ alignItems: 'flex-start' }}>
                  <WhatsAppIcon sx={{ color: '#25D366', mt: 0.25 }} aria-hidden />
                  <Typography sx={{ fontWeight: 600 }}>Let people I trade with message me on WhatsApp</Typography>
                </Stack>
              }
            />
            <Typography id="whatsapp-note-new" variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              {WHATSAPP_NOTE}
            </Typography>
          </Box>
        )}
        <Box>
          <SectionHeader variant="label" title="I want to" sx={{ mb: 0.5 }} />
          <FormGroup>
            {(Object.keys(roleTexts) as AccountRole[]).map((r) => (
              <FormControlLabel
                key={r}
                control={<Checkbox checked={roles.includes(r)} onChange={() => toggle(r)} />}
                label={
                  <Box sx={{ py: 0.5 }}>
                    <Typography sx={{ fontWeight: 600 }}>{roleTexts[r].label}</Typography>
                    <Typography variant="body2" color="text.secondary">{roleTexts[r].sub}</Typography>
                  </Box>
                }
              />
            ))}
          </FormGroup>
          {roles.includes('business') && <Typography variant="body2" color="text.secondary">After saving you continue to the business registration (company number, KYB check).</Typography>}
        </Box>
        <MetaRow
          icon={<AccountBalanceWalletIcon />}
          label="Wallet"
          value={wallet ? shorten(wallet, 6) : 'Preparing your wallet…'}
        />
        {existing && wallet && existing.wallet !== wallet && (
          <Typography variant="body2" color="text.secondary">Your profile has {shorten(existing.wallet)}; saving switches it to this one.</Typography>
        )}
        {existing ? (
          <Typography variant="body2" color="text.secondary">You agreed to TagiFi keeping this profile on {new Date(existing.consentAt).toLocaleDateString()}.</Typography>
        ) : (
          <FormControlLabel
            control={<Checkbox checked={consent} onChange={(e) => setConsent(e.target.checked)} />}
            label={
              <Typography variant="body2">
                I agree that TagiFi keeps my name and phone and sends me messages about my orders (Kenya Data Protection Act, 2019). I can delete my
                profile at any time.
              </Typography>
            }
          />
        )}
        <PillButton type="submit" emphasis="key" disabled={!canSave} startIcon={busy ? <CircularProgress size={18} color="inherit" /> : undefined}>
          {existing ? 'Save profile' : 'Create profile'}
        </PillButton>
      </Stack>
    </GlassCard>
  )
}

function DeleteProfile() {
  const notify = useNotify()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const del = async () => {
    setBusy(true)
    try {
      await apiAccountDelete()
      setAccount(null)
      setOpen(false)
      notify('Profile deleted.', 'success')
    } catch (e) {
      notify(friendlyError(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <PillButton emphasis="quiet" color="error" onClick={() => setOpen(true)}>Delete my profile</PillButton>
      <Dialog open={open} onClose={busy ? undefined : () => setOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Delete your profile?</DialogTitle>
        <DialogContent>
          <Typography>Your name and phone are removed from TagiFi. Your items stay yours on Solana, and you can create a new profile later.</Typography>
        </DialogContent>
        <DialogActions>
          <PillButton emphasis="quiet" onClick={() => setOpen(false)} disabled={busy}>Keep it</PillButton>
          <PillButton emphasis="key" color="error" onClick={() => void del()} disabled={busy}>Delete</PillButton>
        </DialogActions>
      </Dialog>
    </>
  )
}
