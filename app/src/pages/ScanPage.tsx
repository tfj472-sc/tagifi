import { useEffect, useRef, useState } from 'react'
import { Alert, Box, Collapse, Divider, Stack, TextField, Typography } from '@mui/material'
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet'
import NfcIcon from '@mui/icons-material/Nfc'
import SellIcon from '@mui/icons-material/Sell'
import StorefrontIcon from '@mui/icons-material/Storefront'
import VerifiedUserIcon from '@mui/icons-material/VerifiedUser'
import { GlassCard, MetaList, MetaRow, PillButton } from '../components/design'
import { SimChipPicker } from '../components/SimChipPicker'
import { useMpesaEnabled } from '../hooks/useHealth'
import { hrefTo, go } from '../hooks/useRoute'
import { chipQuery, nfcSupported, readNfcUrl } from '../lib/chip'
import { friendlyError } from '../lib/errors'
import { SALE_WINDOW } from '../lib/sale'

/** #/scan, the landing page: scan an item's chip to check it and buy it in person. */
export default function ScanPage() {
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [paste, setPaste] = useState('')
  const [more, setMore] = useState(false)
  const mpesaOn = useMpesaEnabled()
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])

  const steps = [
    { icon: <SellIcon />, title: '1. The seller scans the chip', sub: `That starts a ${SALE_WINDOW.adj} sale for this one item.` },
    { icon: <VerifiedUserIcon />, title: '2. You scan the chip', sub: 'You see at once whether it is genuine, who owns it, and whether it was reported stolen.' },
    {
      icon: <AccountBalanceWalletIcon />,
      title: mpesaOn ? '3. Pay with M-Pesa or USDC' : '3. Pay in USDC',
      sub: mpesaOn
        ? 'Ownership moves to you on Solana - then take the item.'
        : 'From your wallet straight to the seller. Ownership moves to you on Solana - then take the item.',
    },
  ]

  const open = (raw: string) => {
    const q = chipQuery(raw)
    if (!q) return setError('That does not look like a TagiFi chip link.')
    go('t', q)
  }
  const scan = async () => {
    setError(null)
    const ac = new AbortController()
    abort.current = ac
    setScanning(true)
    try {
      open(await readNfcUrl(ac.signal))
    } catch (e) {
      if (!ac.signal.aborted) setError(friendlyError(e))
    } finally {
      setScanning(false)
    }
  }
  const nfc = nfcSupported()

  return (
    <Stack spacing={2.5}>
      <GlassCard raised padding="lg" sx={{ textAlign: 'center', py: { xs: 4, sm: 5 } }}>
        <Box
          aria-hidden
          sx={{ width: 84, height: 84, mx: 'auto', mb: 2, borderRadius: '50%', display: 'grid', placeItems: 'center', color: '#fff', backgroundImage: 'linear-gradient(135deg, #9945FF 0%, #14F195 100%)' }}
        >
          <NfcIcon sx={{ fontSize: 46 }} />
        </Box>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 30, sm: 40 }, lineHeight: 1.1 }}>
          Scan to check. Scan to pay.
        </Typography>
        <Typography color="text.secondary" sx={{ mt: 1.25, maxWidth: 520, mx: 'auto' }}>
          Buying something in person? Hold your phone to the item’s TagiFi chip. You’ll know it’s genuine before you pay.
        </Typography>
        {error && <Alert severity="error" sx={{ mt: 2, textAlign: 'left' }}>{error}</Alert>}
        <Box sx={{ mt: 3 }}>
          {nfc ? (
            <PillButton emphasis="key" startIcon={<NfcIcon />} onClick={scan} disabled={scanning} sx={{ px: 4, width: { xs: '100%', sm: 'auto' } }}>
              {scanning ? 'Hold the phone to the chip…' : 'Scan the chip'}
            </PillButton>
          ) : (
            <Alert severity="info" icon={<NfcIcon />} sx={{ textAlign: 'left' }}>
              <b>iPhone:</b> hold the top of your phone to the chip and tap the notification: the check page opens by itself.
              <br />
              <b>Android:</b> open TagiFi in Chrome to scan here, or just hold the phone to the chip.
            </Alert>
          )}
        </Box>
      </GlassCard>

      <GlassCard label="How buying in person works" padding="lg">
        <MetaList component="ol" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {steps.map((s) => (
            <Box component="li" key={s.title}>
              <MetaRow icon={s.icon} order="value-first" value={s.title} label={s.sub} />
            </Box>
          ))}
        </MetaList>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 3 }}>
          <PillButton startIcon={<SellIcon />} href={hrefTo('sell')}>I am the seller</PillButton>
          <PillButton startIcon={<StorefrontIcon />} href={hrefTo('shop')}>Browse the Marketplace</PillButton>
        </Stack>
      </GlassCard>

      <GlassCard label="Demo: use a virtual chip">
        <Stack spacing={2}>
          <SimChipPicker onUrl={open} />
          <PillButton emphasis="quiet" size="small" onClick={() => setMore((m) => !m)} sx={{ alignSelf: 'flex-start' }}>
            {more ? 'Hide' : 'Paste a chip link instead'}
          </PillButton>
          <Collapse in={more} unmountOnExit>
            <Divider sx={{ mb: 2 }} />
            <Box component="form" onSubmit={(e) => { e.preventDefault(); open(paste) }}>
              <Stack direction="row" spacing={1}>
                <TextField size="small" fullWidth placeholder="Paste chip URL" value={paste} onChange={(e) => setPaste(e.target.value)} slotProps={{ htmlInput: { 'aria-label': 'Chip URL' } }} />
                <PillButton type="submit" disabled={!paste.trim()}>Check</PillButton>
              </Stack>
            </Box>
          </Collapse>
        </Stack>
      </GlassCard>
    </Stack>
  )
}
