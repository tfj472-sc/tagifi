import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Alert, Box, Button, Checkbox, Chip, CircularProgress, Collapse, FormControlLabel, Link, Stack, TextField, Typography } from '@mui/material'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import { useWallet } from '@solana/wallet-adapter-react'
import type { Account, BizApplication } from '../../../shared/api-contract'
import { useNotify } from '../../hooks/useNotify'
import { apiAccountMe, apiBizApply, signWalletProof } from '../../lib/api'
import { apiProblem } from './problems'
import { MOCK_KYB_NUMBERS, REG_FORMATS, emailOk, kenyanPhone, kraPinOk, normalizeKraPin, normalizeRegistration, registrationFormat } from './registration'

interface Props {
  wallet: string
  /** The caller's account (prefills the contact), when known. */
  account: Account | null | undefined
  /** An earlier application to edit. */
  previous?: BizApplication | null
  /** /api/health mode.kyb: 'mock' shows the simulator's test numbers. */
  kybMode?: string
  onDone: (app: BizApplication) => void
  onCancel?: () => void
}

/**
 * The business application: company, registration number (Kenyan formats), optional KRA PIN, contact, the issuer
 * wallet (the connected one) and consent. Submits to POST /api/biz?op=apply, which runs the registry (KYB) check.
 * When the account's wallet is not this wallet, the wallet signs the link message first (WalletProof).
 */
export function BizApplyForm({ wallet, account, previous, kybMode, onDone, onCancel }: Props) {
  const { signMessage } = useWallet()
  const notify = useNotify()
  const [companyName, setCompanyName] = useState(previous?.companyName ?? '')
  const [reg, setReg] = useState(previous?.registrationNumber ?? '')
  const [kra, setKra] = useState(previous?.kraPin ?? '')
  const [contactName, setContactName] = useState(previous?.contact.name ?? account?.displayName ?? '')
  const [phone, setPhone] = useState(previous?.contact.phone ?? account?.phone ?? '')
  const [email, setEmail] = useState(previous?.contact.email ?? '')
  const [postalOpen, setPostalOpen] = useState(false)
  const [postalAddress, setPostalAddress] = useState('')
  const [postalCode, setPostalCode] = useState('')
  const [consent, setConsent] = useState(false)
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)

  const fmt = registrationFormat(reg)
  const phoneE164 = kenyanPhone(phone)
  const problems = {
    companyName: !companyName.trim() ? 'Enter the company name' : companyName.trim().length > 120 ? 'At most 120 characters' : null,
    reg: !reg.trim() ? 'Enter the registration number' : !fmt ? 'Not a Kenyan registration number format (see the examples)' : null,
    kra: kraPinOk(kra) ? null : 'A KRA PIN is a letter, nine digits and a letter, e.g. P051234567X',
    contactName: !contactName.trim() ? 'Enter a contact name' : contactName.trim().length > 80 ? 'At most 80 characters' : null,
    phone: phoneE164 ? null : 'Enter a Kenyan mobile number like 0712345678',
    email: emailOk(email) ? null : 'Enter a valid email address or leave it empty',
    postalCode: !postalCode.trim() || /^\d{5}$/.test(postalCode.trim()) ? null : 'Five digits, e.g. 00100',
  }
  const invalid = Object.values(problems).some(Boolean)
  const show = (k: keyof typeof problems) => (touched ? problems[k] : null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    setError(null)
    if (invalid || !consent) {
      // show the first problem: the submit button sits far below the fields on a phone
      requestAnimationFrame(() => {
        const bad = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? formRef.current?.querySelector<HTMLElement>('input[type="checkbox"]')
        bad?.focus()
        bad?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      })
      return
    }
    try {
      setBusy('Checking your account…')
      const me = await apiAccountMe()
      let walletProof: { ts: number; signature: string } | undefined
      if (me.account?.wallet !== wallet) {
        if (!signMessage) throw new Error('This wallet cannot sign messages. Use your TagiFi account wallet or Phantom / Solflare.')
        setBusy('Approve the wallet link in your wallet…')
        walletProof = await signWalletProof(signMessage, me.userId, wallet)
      }
      setBusy('Checking the business registry…')
      const app = await apiBizApply({
        companyName: companyName.trim(),
        registrationNumber: normalizeRegistration(reg),
        kraPin: kra.trim() ? normalizeKraPin(kra) : undefined,
        postalAddress: postalAddress.trim() || undefined,
        postalCode: postalCode.trim() || undefined,
        contact: { name: contactName.trim(), phone: phoneE164!, email: email.trim() || undefined },
        issuerWallet: wallet,
        walletProof,
        consent: true,
      })
      if (!app) throw new Error('The server did not return the application. Reload the page to see its status.')
      notify(app.kyb.status === 'verified' ? 'Application sent. The registry found your business.' : 'Application sent for review.', 'success')
      onDone(app)
    } catch (err) {
      setError(apiProblem(err, 'business onboarding').text)
    } finally {
      setBusy(null)
    }
  }

  return (
    <Box component="form" ref={formRef} noValidate onSubmit={(e) => void submit(e)}>
      <Stack spacing={2}>
        <TextField
          label="Company name"
          required
          value={companyName}
          onChange={(e) => setCompanyName(e.target.value)}
          error={!!show('companyName')}
          helperText={show('companyName') ?? 'As on the certificate of incorporation or registration'}
          slotProps={{ htmlInput: { maxLength: 120, autoComplete: 'organization' } }}
        />
        <Box>
          <TextField
            label="Business registration number"
            required
            fullWidth
            value={reg}
            onChange={(e) => setReg(e.target.value.toUpperCase())}
            error={!!show('reg')}
            helperText={show('reg') ?? 'From the Business Registration Service (BRS) certificate'}
            placeholder="PVT-AB1234CD"
            slotProps={{ htmlInput: { maxLength: 30, autoCapitalize: 'characters', spellCheck: false } }}
          />
          <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.5 }} aria-label="Accepted formats">
            {REG_FORMATS.map((f) => (
              <Chip
                key={f.type}
                size="small"
                variant={fmt?.type === f.type ? 'filled' : 'outlined'}
                color={fmt?.type === f.type ? 'success' : 'default'}
                label={`${f.label}: ${f.example}`}
                sx={{ maxWidth: '100%' }}
              />
            ))}
          </Stack>
          {kybMode === 'mock' && (
            <Alert severity="info" sx={{ mt: 1 }}>
              Simulated registry. Test numbers:{' '}
              {MOCK_KYB_NUMBERS.map((m, i) => (
                <span key={m.number}>
                  {i > 0 && ', '}
                  <Link component="button" type="button" onClick={() => setReg(m.number)} sx={{ fontFamily: 'monospace', verticalAlign: 'baseline' }}>{m.number}</Link> {m.result}
                </span>
              ))}
              .
            </Alert>
          )}
        </Box>
        <TextField
          label="Company KRA PIN (optional)"
          value={kra}
          onChange={(e) => setKra(e.target.value.toUpperCase())}
          error={!!show('kra')}
          helperText={show('kra') ?? 'e.g. P051234567X'}
          slotProps={{ htmlInput: { maxLength: 14, autoCapitalize: 'characters', spellCheck: false } }}
        />
        <Box>
          <Button size="small" onClick={() => setPostalOpen((o) => !o)} endIcon={<ExpandMoreIcon sx={{ transform: postalOpen ? 'rotate(180deg)' : 'none', transition: 'transform 150ms' }} />} aria-expanded={postalOpen}>
            Postal address (optional)
          </Button>
          <Collapse in={postalOpen}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ pt: 1 }}>
              <TextField label="P.O. Box" fullWidth value={postalAddress} onChange={(e) => setPostalAddress(e.target.value)} placeholder="P.O. Box 12345" slotProps={{ htmlInput: { maxLength: 60 } }} />
              <TextField label="Postal code" value={postalCode} onChange={(e) => setPostalCode(e.target.value.replace(/\D/g, ''))} error={!!show('postalCode')} helperText={show('postalCode') ?? ' '} placeholder="00100" slotProps={{ htmlInput: { maxLength: 5, inputMode: 'numeric' } }} sx={{ minWidth: { sm: 160 } }} />
            </Stack>
          </Collapse>
        </Box>

        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 800, pt: 1 }}>Contact person</Typography>
        <TextField label="Name" required value={contactName} onChange={(e) => setContactName(e.target.value)} error={!!show('contactName')} helperText={show('contactName') ?? ' '} slotProps={{ htmlInput: { maxLength: 80, autoComplete: 'name' } }} />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField
            label="Phone (WhatsApp)"
            required
            fullWidth
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            error={!!show('phone')}
            helperText={show('phone') ?? 'Order and review updates go here'}
            placeholder="0712 345 678"
            slotProps={{ htmlInput: { inputMode: 'tel', autoComplete: 'tel' } }}
          />
          <TextField label="Email (optional)" fullWidth type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={!!show('email')} helperText={show('email') ?? ' '} slotProps={{ htmlInput: { maxLength: 120, autoComplete: 'email' } }} />
        </Stack>

        <TextField
          label="Issuer wallet (signs chip registrations)"
          value={wallet}
          helperText="The wallet connected now. Items you register will name it as their issuer."
          slotProps={{ input: { readOnly: true }, htmlInput: { style: { fontFamily: 'monospace', fontSize: 14 } } }}
        />

        <FormControlLabel
          sx={{ alignItems: 'flex-start', mr: 0 }}
          control={<Checkbox checked={consent} onChange={(e) => setConsent(e.target.checked)} sx={{ mt: -0.75 }} />}
          label={
            <Typography variant="body2">
              I am authorised to act for this business. I agree that TagiFi keeps these business details, checks the registration number with
              the business registry through its verification provider, and sends review and order updates to the contact phone (Kenya Data
              Protection Act, 2019). No director or ID data is stored.
            </Typography>
          }
        />
        {touched && !consent && <Alert severity="warning">Tick the box to agree before you submit.</Alert>}
        {error && <Alert severity="error">{error}</Alert>}
        <Stack direction={{ xs: 'column-reverse', sm: 'row' }} spacing={1} sx={{ justifyContent: 'flex-end' }}>
          {onCancel && <Button onClick={onCancel} disabled={!!busy}>Cancel</Button>}
          <Button type="submit" variant="contained" size="large" disabled={!!busy} startIcon={busy ? <CircularProgress size={18} color="inherit" /> : undefined}>
            {busy ?? (previous ? 'Submit again' : 'Submit for verification')}
          </Button>
        </Stack>
      </Stack>
    </Box>
  )
}
