import { useEffect, useRef, useState } from 'react'
import { Alert, Box, IconButton, Stack, TextField, Tooltip, Typography } from '@mui/material'
import MemoryIcon from '@mui/icons-material/Memory'
import NfcIcon from '@mui/icons-material/Nfc'
import QrCode2Icon from '@mui/icons-material/QrCode2'
import { GlassCard, MetaList, MetaRow, PillButton } from '../components/design'
import { VirtualChipQr } from '../components/qr/VirtualChipQr'
import { useNotify } from '../hooks/useNotify'
import { useSimChips } from '../hooks/useSimChips'
import { go } from '../hooks/useRoute'
import { apiSimTap, apiStaticSign } from '../lib/api'
import { chipQuery, nfcSupported, readNfcSerial, writeNfcUrl } from '../lib/chip'
import { friendlyError } from '../lib/errors'
import { shorten } from '../lib/explorer'

export default function SimPage() {
  const { chips, enabled, mint } = useSimChips()
  const notify = useNotify()
  const [label, setLabel] = useState('')
  const [lastUrl, setLastUrl] = useState<string | null>(null)
  const [uid, setUid] = useState('')
  const [staticUrl, setStaticUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // the virtual chip shown as a QR code (a Check from another phone's camera, without a sale)
  const [qrUid, setQrUid] = useState<string | null>(null)
  const qrRef = useRef<HTMLDivElement | null>(null)
  const scan = useRef<AbortController | null>(null)
  useEffect(() => () => scan.current?.abort(), [])
  useEffect(() => {
    if (qrUid) qrRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [qrUid])

  const guard = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      notify(friendlyError(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  if (!enabled) return <Alert severity="info">The simulator is disabled on this server (HALISI_ENABLE_SIM=0).</Alert>
  const sel = uid.replace(/[^0-9a-fA-F]/g, '').toLowerCase()
  const qrChip = qrUid ? chips.find((c) => c.uid === qrUid) : undefined
  const readSticker = () =>
    guard(async () => {
      scan.current?.abort()
      const ac = new AbortController()
      scan.current = ac
      notify('Hold the sticker to the back of the phone…', 'info')
      try {
        setUid(await readNfcSerial(ac.signal))
        setStaticUrl(null)
      } finally {
        ac.abort()
      }
    })

  return (
    <Stack spacing={2.5}>
      <Box>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 30, sm: 38 }, lineHeight: 1.1 }}>Simulator</Typography>
        <Typography color="text.secondary" sx={{ mt: 0.75, maxWidth: 680 }}>
          Virtual chips behave like NTAG 424 DNA chips: every tap yields a new signed URL. For demos without hardware.
        </Typography>
      </Box>

      <GlassCard label="Virtual chips" padding="lg">
        <Stack direction="row" spacing={1} sx={{ mb: 2.5 }} component="form" onSubmit={(e) => { e.preventDefault(); void guard(async () => { await mint(label); setLabel('') }) }}>
          <TextField size="small" fullWidth label="Label (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
          <PillButton type="submit" emphasis="key" size="medium" disabled={busy} sx={{ minHeight: 40, fontSize: '1rem', flexShrink: 0 }}>Mint</PillButton>
        </Stack>
        {!chips.length && <Typography color="text.secondary">No virtual chips yet.</Typography>}
        <MetaList spacing={1.5}>
          {chips.map((c) => (
            <MetaRow
              key={c.uid}
              icon={<MemoryIcon />}
              order="value-first"
              value={c.label}
              label={<Box component="span" sx={{ fontFamily: 'monospace', fontSize: 13, whiteSpace: 'nowrap' }}>hash {shorten(c.chipHash, 4)}</Box>}
              action={
                <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0, alignItems: 'center' }}>
                  <PillButton
                    size="small"
                    startIcon={<NfcIcon />}
                    disabled={busy}
                    onClick={() => guard(async () => { const t = await apiSimTap(c.uid); setLastUrl(t.url); const q = chipQuery(t.url); if (q) go('t', q) })}
                  >
                    Tap
                  </PillButton>
                  <Tooltip title="Show as a QR code for another phone">
                    <IconButton aria-label={`Show ${c.label} as a QR code`} onClick={() => setQrUid((u) => (u === c.uid ? null : c.uid))} color={qrUid === c.uid ? 'primary' : 'default'}>
                      <QrCode2Icon />
                    </IconButton>
                  </Tooltip>
                </Stack>
              }
            />
          ))}
        </MetaList>
        {lastUrl && <Typography variant="caption" sx={{ display: 'block', mt: 1.5, wordBreak: 'break-all', fontFamily: 'monospace' }}>{lastUrl}</Typography>}
        {chips.length > 0 && !qrUid && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            QR: another phone scans the code with its camera and opens the chip page, as if it tapped the chip. Each code works once.
          </Typography>
        )}
      </GlassCard>

      {qrUid && (
        <Box ref={qrRef} sx={{ scrollMarginTop: 128 }}>
          <VirtualChipQr
            key={qrUid}
            uid={qrUid}
            title={qrChip ? qrChip.label : 'Virtual chip'}
            hint="Another phone points its camera at the code. It opens the chip page, as if it tapped the chip: a check without a sale."
            scannedText="Scanned - the chip page opened on the other phone"
            onClose={() => setQrUid(null)}
          />
        </Box>
      )}

      <GlassCard label="Write a plain NFC sticker (NTAG213/215)" padding="lg">
        <Alert severity="warning" sx={{ mb: 2 }}>Low security: a plain sticker holds a static signed URL, so it can be cloned. Use NTAG 424 DNA chips for real protection. Writing needs Android Chrome.</Alert>
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={1}>
            <TextField size="small" fullWidth label="Sticker UID (hex)" value={uid} onChange={(e) => { setUid(e.target.value.trim()); setStaticUrl(null) }} placeholder="04a1b2c3d4e580"
              helperText="The sticker's own serial number. Read it with the phone, or type it." />
            <PillButton disabled={busy || !nfcSupported()} onClick={readSticker} sx={{ alignSelf: 'flex-start', whiteSpace: 'nowrap', flexShrink: 0 }}>Read UID</PillButton>
          </Stack>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <PillButton disabled={busy || !sel} onClick={() => guard(async () => setStaticUrl((await apiStaticSign(sel)).url))}>Create URL</PillButton>
            <PillButton emphasis="key" size="medium" disabled={busy || !staticUrl || !nfcSupported()} onClick={() => guard(async () => { await writeNfcUrl(staticUrl!); notify('Written. Tap the sticker to test it.', 'success') })} sx={{ minHeight: 40, fontSize: '1rem' }}>
              Write to sticker
            </PillButton>
          </Stack>
          {!nfcSupported() && <Typography variant="body2" color="text.secondary">Web NFC is not available here.</Typography>}
          {staticUrl && <Typography variant="caption" sx={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>{staticUrl}</Typography>}
        </Stack>
      </GlassCard>
    </Stack>
  )
}
