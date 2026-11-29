import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Divider, Stack, TextField, Typography } from '@mui/material'
import NfcIcon from '@mui/icons-material/Nfc'
import { useEnsureFees } from '../hooks/useFeeGuard'
import { apiTap } from '../lib/api'
import type { TapAction, TapResult } from '../lib/api'
import { chipQuery, nfcSupported, readNfcUrl } from '../lib/chip'
import { actionCost } from '../lib/feeGuard'
import type { FeeAction } from '../lib/feeGuard'
import { handoffNeedsConfirm, onTapHandoff } from '../lib/handoff'
import type { TapHandoff } from '../lib/handoff'
import { friendlyError } from '../lib/errors'
import { errorNotice, errorSeverity } from './errorNotice'
import { PillButton } from './design'
import { SimChipPicker } from './SimChipPicker'

interface Props {
  open: boolean
  title: string
  hint?: string
  action: TapAction
  actor?: string
  item?: string // item PDA the chip must belong to
  /**
   * The transaction the tap is for (lib/feeGuard.ts actionCost): the connected wallet gets its SOL before the server
   * claims the tap, so a top-up that is not possible (no profile, the free one used) is told while the tap still works.
   * When it can be either, the cheaper one (a relist for a Sell tap), so the check never refuses what would succeed.
   */
  fees?: FeeAction
  onClose: () => void
  onTap: (t: TapResult) => void | Promise<void>
}

/** Collects a fresh tap (NFC / virtual chip / pasted URL), has the server verify it, and hands back the attestation. */
export function TapDialog({ open, title, hint, action, actor, item, fees, onClose, onTap }: Props) {
  const ensureFees = useEnsureFees()
  const [busy, setBusy] = useState(false)
  const [error, setErrorState] = useState<{ text: ReactNode; severity: 'warning' | 'error' } | null>(null)
  const setError = (text: string | null) => setErrorState(text === null ? null : { text, severity: 'error' })
  const [paste, setPaste] = useState('')
  const [scanning, setScanning] = useState(false)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!open) abort.current?.abort()
  }, [open])

  const busyRef = useRef(false)
  const verify = async (raw: string) => {
    setError(null)
    const q = chipQuery(raw)
    if (!q) return setError('That does not look like a TagiFi chip link.')
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      // SOL first: /api/tap spends the tap, so a refused top-up after it would cost the user a second tap
      if (fees) await ensureFees((rentPerByte) => actionCost(fees, rentPerByte))
      const t = await apiTap({ url: q, action, actor, item })
      await onTap(t)
      onClose()
    } catch (e) {
      setErrorState({ text: errorNotice(e), severity: errorSeverity(e) })
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  // The chip URL opened by the phone in another tab (iPhone, or Android without a running scan) is handed over.
  // A dialog bound to one item uses it at once (the server refuses another item's chip); one that takes any chip
  // (Register) holds it until the user confirms, since any chip link opened in this browser arrives here as well.
  const [held, setHeld] = useState<TapHandoff | null>(null)
  const verifyRef = useRef(verify)
  useEffect(() => {
    verifyRef.current = verify
  })
  const needsConfirm = handoffNeedsConfirm({ item })
  useEffect(() => {
    if (!open) return
    const off = onTapHandoff((t) => (needsConfirm ? setHeld(t) : void verifyRef.current(t.q)))
    return () => {
      off()
      setHeld(null)
    }
  }, [open, needsConfirm])
  const acceptHeld = () => {
    const t = held
    setHeld(null)
    if (t) void verify(t.q)
  }

  const scan = async () => {
    setError(null)
    abort.current?.abort()
    const ac = new AbortController()
    abort.current = ac
    setScanning(true)
    try {
      await verify(await readNfcUrl(ac.signal))
    } catch (e) {
      if (!ac.signal.aborted) setError(friendlyError(e))
    } finally {
      setScanning(false)
    }
  }

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          <Alert severity="info" icon={<NfcIcon />}>
            {hint ?? 'Hold your phone to the item’s NFC chip now. Each tap works only once, which proves you are physically with the item.'}
          </Alert>
          {error && <Alert severity={error.severity}>{error.text}</Alert>}
          {held && (
            <Alert
              severity="warning"
              action={
                <Stack spacing={0.5}>
                  <Button size="small" color="inherit" variant="outlined" onClick={acceptHeld} disabled={busy}>Use it</Button>
                  <Button size="small" color="inherit" onClick={() => setHeld(null)} disabled={busy}>Ignore</Button>
                </Stack>
              }
            >
              A chip was tapped in another tab
              {held.chipHash ? ` (chip ${held.chipHash.slice(0, 8)}${held.counter !== undefined ? `, tap #${held.counter}` : ''})` : ''}.
              Use it only if you just tapped this chip yourself: any chip link opened in this browser shows up here.
            </Alert>
          )}
          {nfcSupported() ? (
            <PillButton emphasis="key" startIcon={scanning ? <CircularProgress size={18} color="inherit" /> : <NfcIcon />} onClick={scan} disabled={busy}>
              {scanning ? 'Waiting for chip…' : 'Scan NFC chip'}
            </PillButton>
          ) : (
            <Typography variant="body2" color="text.secondary">
              iPhone: hold the phone to the chip and open the link it shows. If it opens in another tab of this
              browser, this dialog receives the tap{needsConfirm ? ' and asks you to confirm it' : ' by itself'}; otherwise copy the
              link from the check page and paste it below.
            </Typography>
          )}
          <Divider>or</Divider>
          <SimChipPicker disabled={busy} onUrl={verify} item={item} />
          <Divider>or</Divider>
          <Box component="form" onSubmit={(e) => { e.preventDefault(); void verify(paste) }}>
            <Stack direction="row" spacing={1}>
              <TextField size="small" fullWidth placeholder="Paste chip URL" value={paste} onChange={(e) => setPaste(e.target.value)} />
              <PillButton type="submit" disabled={busy || !paste.trim()}>Verify</PillButton>
            </Stack>
          </Box>
          {busy && <Box sx={{ textAlign: 'center' }}><CircularProgress size={22} /></Box>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <PillButton emphasis="quiet" onClick={onClose} disabled={busy}>Cancel</PillButton>
      </DialogActions>
    </Dialog>
  )
}
