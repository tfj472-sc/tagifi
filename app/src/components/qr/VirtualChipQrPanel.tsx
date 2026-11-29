import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Alert, Box, CircularProgress, IconButton, Modal, Stack, Tooltip, Typography } from '@mui/material'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import CloseIcon from '@mui/icons-material/Close'
import FullscreenIcon from '@mui/icons-material/Fullscreen'
import { GlassCard, PillButton } from '../design'
import { QrCode } from './QrCode'
import { useVirtualChipQr, useWakeLock } from './useVirtualChipQr'
import type { VirtualChipQrState } from './useVirtualChipQr'

export interface VirtualChipQrPanelProps {
  /** The virtual chip's UID (hex, starts with fe). */
  uid: string
  /** The item the chip belongs to: the API checks it. */
  item?: string
  /** Shown over the code in full screen (the item and its price). */
  title?: ReactNode
  /** The line over the code. */
  hint?: ReactNode
  /** The line after a scan. */
  scannedText?: string
  /** "Hide QR". */
  onClose: () => void
}

/** Leave browser full screen, if the page is in it (never throws). */
function leaveFullscreen(): void {
  if (!document.fullscreenElement) return
  try {
    void Promise.resolve(document.exitFullscreen()).catch(() => {})
  } catch {
    /* nothing to undo */
  }
}

const DEFAULT_SCANNED = 'Scanned - waiting for the buyer to pay'
const DEFAULT_HINT = 'The buyer points their phone camera at the code. It opens the chip page, as if they tapped the chip.'

/**
 * A virtual chip as a QR code, for demos without NFC stickers: the buyer points the phone camera at it and the chip
 * page opens, exactly as if they had tapped a chip. The code changes every 20 s and right after each scan (every URL
 * works once). Full screen uses the Fullscreen API where the browser has it (not iPhone Safari) under a white overlay
 * that works everywhere; the screen stays on while the code is shown (Screen Wake Lock, where available).
 */
export default function VirtualChipQrPanel({ uid, item, title, hint = DEFAULT_HINT, scannedText = DEFAULT_SCANNED, onClose }: VirtualChipQrPanelProps) {
  const state = useVirtualChipQr({ uid, item })
  const [full, setFull] = useState(false)
  // whether this panel put the page into browser full screen (so it leaves it again, and only then)
  const wentFullscreen = useRef(false)
  const mounted = useRef(true)
  useWakeLock(true)

  const enterFull = () => {
    setFull(true)
    const el = document.documentElement
    if (typeof el.requestFullscreen !== 'function' || document.fullscreenElement) return // iPhone Safari: the overlay alone
    try {
      // Promise.resolve: an older engine may return nothing instead of a promise
      Promise.resolve(el.requestFullscreen({ navigationUI: 'hide' })).then(
        () => {
          // the page closed the panel meanwhile (the sale completed): do not stay in full screen
          if (!mounted.current) return leaveFullscreen()
          wentFullscreen.current = !!document.fullscreenElement
        },
        () => {
          /* refused (no user gesture, an embedded frame): the overlay alone fills the window */
        },
      )
    } catch {
      /* same */
    }
  }
  const exitFull = () => {
    setFull(false)
    if (wentFullscreen.current) leaveFullscreen()
    wentFullscreen.current = false
  }

  useEffect(() => {
    mounted.current = true
    // Esc (or the browser's own control) leaves browser full screen: close the overlay with it
    const onChange = () => {
      if (!document.fullscreenElement && wentFullscreen.current) {
        wentFullscreen.current = false
        setFull(false)
      }
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      // closed by the page (the sale completed, the window closed): leave browser full screen too
      mounted.current = false
      if (wentFullscreen.current) leaveFullscreen()
      wentFullscreen.current = false
    }
  }, [])

  return (
    <>
      <GlassCard
        label="QR code of the virtual chip"
        labelAction={
          <Tooltip title="Hide QR">
            <IconButton size="small" aria-label="Hide QR" onClick={onClose} sx={{ my: -0.5, mr: -0.75 }}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        }
        sx={{ width: '100%', maxWidth: 420, mx: 'auto', textAlign: 'center' }}
      >
        <Stack spacing={1.5} sx={{ alignItems: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            {hint}
          </Typography>
          <QrFrame state={state} size="min(100%, 320px)" />
          <Status state={state} scannedText={scannedText} />
          <PillButton startIcon={<FullscreenIcon />} onClick={enterFull} disabled={!state.qr || !!state.error}>
            Full screen
          </PillButton>
        </Stack>
      </GlassCard>

      <Modal open={full} onClose={exitFull} aria-labelledby="qr-full-title">
        <Box
          sx={{
            position: 'fixed',
            inset: 0,
            height: '100dvh',
            bgcolor: '#ffffff',
            color: '#000000',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 2,
            px: 2,
            pt: 'max(16px, env(safe-area-inset-top))',
            pb: 'max(16px, env(safe-area-inset-bottom))',
            outline: 'none',
            overflow: 'auto',
          }}
        >
          <IconButton
            aria-label="Close full screen"
            onClick={exitFull}
            sx={{ position: 'absolute', top: 'max(8px, env(safe-area-inset-top))', right: 'max(8px, env(safe-area-inset-right))', color: '#000000', bgcolor: 'rgba(0,0,0,0.06)', '&:hover': { bgcolor: 'rgba(0,0,0,0.12)' } }}
          >
            <CloseIcon />
          </IconButton>
          <Typography id="qr-full-title" component="h2" sx={{ fontWeight: 700, fontSize: { xs: 20, sm: 24 }, textAlign: 'center', px: 6, color: '#000000' }}>
            {title ?? 'Scan to open the chip'}
          </Typography>
          {/* as large as the screen allows, leaving room for the title and the status line */}
          <QrFrame state={state} size="min(92vw, calc(100dvh - 190px), 640px)" plain />
          <Status state={state} scannedText={scannedText} onWhite />
        </Box>
      </Modal>
    </>
  )
}

/** The code on its white tile, with a thin bar that runs down until the next code. */
function QrFrame({ state, size, plain }: { state: VirtualChipQrState; size: string; plain?: boolean }) {
  const { qr, error } = state
  return (
    <Box sx={{ width: size, minWidth: { xs: 260, sm: 280 }, maxWidth: '100%' }}>
      <Box
        sx={{
          position: 'relative',
          bgcolor: '#ffffff',
          borderRadius: plain ? 0 : '16px',
          overflow: 'hidden',
          border: plain ? 'none' : '1px solid rgba(0,0,0,0.12)',
          aspectRatio: '1 / 1',
        }}
      >
        {qr ? (
          <QrCode value={qr.url} label="QR code: scan it with the phone camera to open the chip page" sx={{ opacity: error ? 0.25 : 1, transition: 'opacity 200ms' }} />
        ) : (
          <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
            {error ? null : <CircularProgress size={32} sx={{ color: '#555' }} aria-label="Getting a QR code" />}
          </Box>
        )}
      </Box>
      {qr && !error && (
        <Box aria-hidden sx={{ mt: 1, height: 3, borderRadius: 2, bgcolor: plain ? 'rgba(0,0,0,0.08)' : 'action.hover', overflow: 'hidden' }}>
          <Box
            key={`${qr.counter}-${qr.shownAt}`}
            sx={{
              height: '100%',
              bgcolor: plain ? 'rgba(0,0,0,0.45)' : 'text.secondary',
              opacity: 0.6,
              transformOrigin: 'left center',
              animation: `qrRefresh ${qr.refreshMs}ms linear forwards`,
              animationPlayState: state.paused ? 'paused' : 'running',
              '@keyframes qrRefresh': { from: { transform: 'scaleX(1)' }, to: { transform: 'scaleX(0)' } },
            }}
          />
        </Box>
      )}
    </Box>
  )
}

/** One status line under the code: scanned, a connection problem, paused, or a hint. */
function Status({ state, scannedText, onWhite }: { state: VirtualChipQrState; scannedText: string; onWhite?: boolean }) {
  const ink2 = onWhite ? 'rgba(0,0,0,0.7)' : 'text.secondary'
  if (state.error)
    return (
      <Alert severity="warning" sx={{ textAlign: 'left', width: '100%' }}>
        Could not show the QR code: {state.error}
      </Alert>
    )
  return (
    <Box role="status" aria-live="polite" sx={{ minHeight: 24 }}>
      {state.scans > 0 ? (
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', justifyContent: 'center', color: onWhite ? '#0a7a45' : 'success.main' }}>
          <CheckCircleIcon fontSize="small" />
          <Typography sx={{ fontWeight: 700, color: 'inherit' }}>{scannedText}</Typography>
        </Stack>
      ) : state.retrying ? (
        <Typography variant="body2" sx={{ color: ink2 }}>Connection problem. Trying again…</Typography>
      ) : state.paused ? (
        <Typography variant="body2" sx={{ color: ink2 }}>Paused while this tab is in the background.</Typography>
      ) : (
        <Typography variant="body2" sx={{ color: ink2 }}>A new code every {Math.round((state.qr?.refreshMs ?? 20_000) / 1000)} seconds and after each scan.</Typography>
      )}
      {state.scans > 0 && state.retrying && (
        <Typography variant="body2" sx={{ color: ink2, mt: 0.5 }}>Connection problem. Trying again…</Typography>
      )}
    </Box>
  )
}
