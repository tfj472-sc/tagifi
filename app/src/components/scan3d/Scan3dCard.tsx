import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, AlertTitle, Box, Button, Card, CardContent, Chip, CircularProgress, IconButton, LinearProgress, Stack, Step, StepLabel, Stepper, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import AddIcon from '@mui/icons-material/Add'
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined'
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera'
import PhotoLibraryIcon from '@mui/icons-material/PhotoLibrary'
import ReplayIcon from '@mui/icons-material/Replay'
import ThreeSixtyIcon from '@mui/icons-material/ThreeSixty'
import { useWallet } from '@solana/wallet-adapter-react'
import type { Scan3dKind } from '../../../shared/api-contract'
import { load3d, setScan3dVersion } from '../../hooks/use3dModel'
import { get3dStatus, start3dScan, type Scan3dView } from '../../lib/api'
import { useNowSec } from '../../lib/clock'
import { ApiError } from '../../lib/errors'
import type { PreparedPhoto } from '../../lib/photo'
import {
  SCAN3D_ANGLES,
  SCAN3D_EXTRA_HINT,
  SCAN3D_IMAGE_MAX_SIDE,
  SCAN3D_MAX_IMAGES,
  SCAN3D_POLL_MAX_MS,
  SCAN3D_POLL_MS,
  SCAN3D_RECOMMENDED_IMAGES,
  fitScanImages,
  fmtElapsed,
  forgetPendingScan,
  pendingScan,
  pollDelay,
  prepareScanImage,
  rememberPendingScan,
  scan3dErrorText,
  scanFinished,
  signScan3d,
} from '../../lib/scan3d'
import { SimulatedChip } from './Model3d'

interface Shot {
  key: string
  label: string
  hint: string
  extra: boolean
  file?: File
  photo?: PreparedPhoto
  busy?: boolean
  error?: string
}
type ReadyShot = Shot & { file: File; photo: PreparedPhoto }

const guidedShots = (): Shot[] => SCAN3D_ANGLES.map((a) => ({ key: a.id, label: a.label, hint: a.hint, extra: false }))

type Sending = 'prepare' | 'sign' | 'upload'
/** The card's scroll margin on phones (under the sticky header), when the computed style cannot be read. */
const REVEAL_TOP_PX = 140
const SENDING_TEXT: Record<Sending, string> = { prepare: 'Preparing photos…', sign: 'Approve in your wallet…', upload: 'Uploading photos…' }

/** The scan whose progress the card shows. startedAt: this browser's clock when it was started here (else unknown). */
interface Active {
  scanId: string
  startedAt: number | null
}

/** A scan of the item still running, according to its status (the newer `latest`, or the shown scan itself). */
function runningScan(v: Scan3dView | null | undefined): Active | null {
  if (!v) return null
  if (v.latest && !scanFinished(v.latest.status)) return { scanId: v.latest.scanId, startedAt: null }
  if (!scanFinished(v.status)) return { scanId: v.scanId, startedAt: null }
  return null
}

/** "0:42 elapsed", re-rendered every second (its own component, so the card does not re-render each second). */
function Elapsed({ since }: { since: number }) {
  const now = useNowSec()
  return <>{fmtElapsed(now * 1000 - since)}</>
}

/**
 * The owner's (or issuer's) 3D scan of an item: a guided capture of 4 to 8 photos (one prompt per angle; the camera
 * opens on phones), resized in the browser, signed with the wallet (signMessage, so the Privy account works too),
 * sent to POST /api/photo?op=3d-start, then the scan's progress until the model is ready or the scan fails.
 * A reload picks up a running scan again (this browser remembers the scans it started; others come from the item's
 * status). Each attempt is signed anew: the API accepts every signature once.
 */
export function Scan3dCard({
  item,
  model,
  mode,
  startOpen,
  onFinished,
  onView,
}: {
  item: string
  /** The item's 3D status (useItem3d): undefined while loading, null without any scan. */
  model: Scan3dView | null | undefined
  /** /api/health mode.scan3d; undefined while unknown. */
  mode: Scan3dKind | 'off' | undefined
  /** Open the capture at once and scroll to it (links from My items and the business dashboard). */
  startOpen?: boolean
  /** A scan shown here finished: reload the item's model, with this scan id as the cache buster. */
  onFinished: (scanId: string) => void
  /** "View in 3D": show the item's model on the page. */
  onView: () => void
}) {
  const { publicKey, signMessage } = useWallet()
  const rootRef = useRef<HTMLDivElement>(null)
  const camRef = useRef<HTMLInputElement>(null)
  const libRef = useRef<HTMLInputElement>(null)
  const target = useRef<string | null>(null)
  const extraSeq = useRef(0)
  const onFinishedRef = useRef(onFinished)
  useEffect(() => {
    onFinishedRef.current = onFinished
  })

  const [shots, setShots] = useState<Shot[]>(guidedShots)
  const [capturing, setCapturing] = useState(!!startOpen)
  const [sending, setSending] = useState<Sending | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // the scan to follow: started (or picked up) here, else one this browser started before a reload, else one the
  // item's status says is running
  const [started, setStarted] = useState<Active | null>(null)
  const [resumed] = useState<Active | null>(() => {
    const p = pendingScan(item)
    return p ? { scanId: p.scanId, startedAt: p.at } : null
  })
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [status, setStatus] = useState<Scan3dView | null>(null)
  const [pollTrouble, setPollTrouble] = useState<string | null>(null)
  const [lost, setLost] = useState<string | null>(null)

  // the first of them not closed by the user (a closed scan must not hide one started later on another device)
  const active = [started, resumed, runningScan(model)].find((c) => c && c.scanId !== dismissed) ?? null
  const activeId = active?.scanId ?? null
  const st = status && status.scanId === activeId ? status : null

  useEffect(() => {
    if (!startOpen) return
    const t = window.setTimeout(() => rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 200)
    return () => window.clearTimeout(t)
  }, [startOpen])

  // "Build" turns the tall capture grid into the short progress view. On a phone the page keeps its place below the
  // card, so the card's top (title, steps, "Queued") would end up under the sticky header: bring it back into view,
  // once the short view is laid out. Only when its top is hidden, so the page does not jump on a desktop.
  const [reveal, setReveal] = useState(0)
  useEffect(() => {
    if (!reveal) return
    const id = requestAnimationFrame(() => {
      const el = rootRef.current
      if (!el) return
      const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || REVEAL_TOP_PX
      if (el.getBoundingClientRect().top < margin) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
    return () => cancelAnimationFrame(id)
  }, [reveal])

  // follow the active scan: every 3 s, slowing to 5 s; backing off while the API cannot be reached
  useEffect(() => {
    if (!activeId) return
    let alive = true
    let timer: number | undefined
    let due = 0
    let last = 0
    let polls = 0
    let failures = 0
    const tick = async () => {
      timer = undefined
      last = Date.now()
      try {
        const s = await get3dStatus({ scan: activeId })
        if (!alive) return
        failures = 0
        setPollTrouble(null)
        setStatus(s)
        if (scanFinished(s.status)) {
          forgetPendingScan(item, activeId)
          setScan3dVersion(item, activeId)
          // keep showing the result even once the item's status no longer lists this scan as running
          setStarted((cur) => cur ?? { scanId: activeId, startedAt: null })
          onFinishedRef.current(activeId)
          return
        }
      } catch (e) {
        if (!alive) return
        if (e instanceof ApiError && (e.code === 'NO_SCAN' || e.code === 'BAD_SCAN')) {
          forgetPendingScan(item, activeId)
          setLost(activeId)
          return
        }
        failures++
        setPollTrouble(scan3dErrorText(e))
      }
      polls++
      const wait = pollDelay(polls, failures, document.hidden)
      due = Date.now() + wait
      timer = window.setTimeout(() => void tick(), wait)
    }
    // back on the page during the slow hidden-page wait: ask now rather than up to 15 s later (never sooner than
    // the normal interval after the last poll)
    const onVisible = () => {
      const now = Date.now()
      if (document.hidden || timer === undefined || due - now <= SCAN3D_POLL_MAX_MS || now - last < SCAN3D_POLL_MS) return
      window.clearTimeout(timer)
      void tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    void tick()
    return () => {
      alive = false
      if (timer !== undefined) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [activeId, item])

  if (mode === 'off' && !active) return null

  // ---- capture ----

  const update = (key: string, patch: Partial<Shot>) => setShots((ss) => ss.map((s) => (s.key === key ? { ...s, ...patch } : s)))

  const addPhoto = async (key: string, file: File) => {
    update(key, { busy: true, error: undefined })
    try {
      const photo = await prepareScanImage(file)
      setShots((ss) => {
        const me = ss.findIndex((o) => o.key === key)
        const di = ss.findIndex((o) => o.key !== key && o.photo?.sha256Hex === photo.sha256Hex)
        if (me < 0) return ss // the slot was removed meanwhile
        const sameAs = (label: string) => `Same photo as "${label}". Take this one from another side.`
        if (di < 0) return ss.map((s, i) => (i === me ? { ...s, busy: false, photo, file, error: undefined } : s))
        // the same picture twice: it stays in the earlier angle, the later angle is asked again
        if (di > me)
          return ss.map((s, i) =>
            i === me ? { ...s, busy: false, photo, file, error: undefined } : i === di ? { ...s, photo: undefined, file: undefined, error: sameAs(ss[me].label) } : s,
          )
        return ss.map((s, i) => (i === me ? { ...s, busy: false, photo: undefined, file: undefined, error: sameAs(ss[di].label) } : s))
      })
    } catch (e) {
      update(key, { busy: false, error: e instanceof Error ? e.message : 'This photo could not be read.' })
    }
  }

  const newExtra = (): Shot => {
    extraSeq.current += 1
    return { key: `extra-${extraSeq.current}`, label: 'Extra angle', hint: SCAN3D_EXTRA_HINT, extra: true }
  }

  const take = (key: string) => {
    target.current = key
    camRef.current?.click()
  }
  const onCamera = (input: HTMLInputElement) => {
    const file = input.files?.[0]
    input.value = '' // the same file again must fire change again
    const key = target.current
    target.current = null
    if (file && key) void addPhoto(key, file)
  }
  /** Photos from the library fill the empty angles in order, then extra angles up to the limit. */
  const onLibrary = (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (!files.length) return
    const next = [...shots]
    const plan: Array<[string, File]> = []
    for (const f of files) {
      let slot = next.find((s) => !s.photo && !s.busy && !plan.some(([k]) => k === s.key))
      if (!slot && next.length < SCAN3D_MAX_IMAGES) {
        slot = newExtra()
        next.push(slot)
      }
      if (!slot) break
      plan.push([slot.key, f])
    }
    setNotice(files.length > plan.length ? `Only ${SCAN3D_MAX_IMAGES} photos can be used; ${files.length - plan.length} were left out.` : null)
    setShots(next)
    for (const [k, f] of plan) void addPhoto(k, f)
  }
  const remove = (s: Shot) =>
    setShots((ss) => (s.extra ? ss.filter((o) => o.key !== s.key) : ss.map((o) => (o.key === s.key ? { ...o, photo: undefined, file: undefined, error: undefined } : o))))
  const addExtra = () => {
    const s = newExtra()
    setShots((ss) => (ss.length < SCAN3D_MAX_IMAGES ? [...ss, s] : ss))
    take(s.key)
  }

  const ready = shots.filter((s): s is ReadyShot => !!s.photo && !!s.file)
  const preparing = shots.some((s) => s.busy)
  const nextShot = shots.find((s) => !s.photo && !s.busy)
  const nextIndex = nextShot ? shots.indexOf(nextShot) : -1
  const enough = ready.length >= SCAN3D_RECOMMENDED_IMAGES.min

  const send = async () => {
    setStartError(null)
    setNotice(null)
    if (!publicKey) return setStartError('Connect the wallet that owns this item first.')
    if (!signMessage) return setStartError('This wallet cannot sign messages, so it cannot start a 3D scan. Try Phantom or Solflare, or log in with a TagiFi account.')
    try {
      setSending('prepare')
      const photos = await fitScanImages(ready)
      setSending('sign')
      const body = await signScan3d(item, photos, {
        publicKey,
        signMessage: async (m) => {
          const sig = await signMessage(m)
          setSending('upload')
          return sig
        },
      })
      const r = await start3dScan(body)
      const at = Date.now()
      rememberPendingScan(item, r.scanId, at)
      setScan3dVersion(item, r.scanId)
      setLost(null)
      setStarted({ scanId: r.scanId, startedAt: at })
      setCapturing(false)
      setReveal((n) => n + 1)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SCAN3D_IN_PROGRESS') {
        // a scan of this item started elsewhere (another device, the issuer) is still running: follow it
        const v = await load3d(item, { force: true, bust: `${Date.now()}` }).catch(() => null)
        const run = runningScan(v)
        if (run) {
          setStarted(run)
          setCapturing(false)
          setReveal((n) => n + 1)
          setNotice('A 3D scan of this item was already running, so this page now shows its progress. Your photos are kept for the next scan.')
          return
        }
      }
      setStartError(scan3dErrorText(e))
    } finally {
      setSending(null)
    }
  }

  const closeResult = () => {
    if (activeId) setDismissed(activeId)
    setStarted(null)
    setStatus(null)
    setLost(null)
    setNotice(null)
  }
  const newScan = () => {
    closeResult()
    setShots(guidedShots())
    setStartError(null)
    setCapturing(true)
  }
  const retake = () => {
    closeResult()
    setStartError(null)
    setCapturing(true)
  }

  const title = (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      <ThreeSixtyIcon color="primary" />
      <Typography variant="h6" component="h2" sx={{ fontWeight: 800 }}>3D scan</Typography>
      {mode === 'mock' && <SimulatedChip />}
    </Stack>
  )

  let body: ReactNode
  if (active && lost === activeId) {
    body = (
      <Stack spacing={1.5}>
        <Alert severity="warning">This scan is no longer on the server (it may have restarted). Start a new scan.</Alert>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button variant="contained" onClick={ready.length ? retake : newScan}>Start a new scan</Button>
          <Button onClick={closeResult}>Close</Button>
        </Stack>
      </Stack>
    )
  } else if (active && st?.status === 'done') {
    body = (
      <Stack spacing={1.5}>
        <Alert severity="success">
          <AlertTitle sx={{ fontWeight: 800 }}>3D model ready</AlertTitle>
          Built from {st.images} photo{st.images === 1 ? '' : 's'}
          {st.points ? ` · ${st.points.toLocaleString()} points` : ''}. Everyone who opens this item can now turn it around in 3D.
        </Alert>
        {notice && <Alert severity="info">{notice}</Alert>}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button variant="contained" startIcon={<ThreeSixtyIcon />} onClick={onView}>View in 3D</Button>
          <Button variant="outlined" onClick={newScan}>New scan</Button>
          <Button onClick={closeResult}>Close</Button>
        </Stack>
      </Stack>
    )
  } else if (active && st?.status === 'error') {
    body = (
      <Stack spacing={1.5}>
        <Alert severity="error">
          <AlertTitle sx={{ fontWeight: 800 }}>The 3D scan failed</AlertTitle>
          {st.error ?? 'The 3D reconstruction failed.'} Sharp photos from all around the item, in good light on a plain background, work best.
        </Alert>
        {startError && <Alert severity="error">{startError}</Alert>}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          {enough && (
            <Button variant="contained" disabled={!!sending || preparing} startIcon={sending ? <CircularProgress size={16} color="inherit" /> : <ReplayIcon />} onClick={() => void send()}>
              {sending ? SENDING_TEXT[sending] : 'Try again'}
            </Button>
          )}
          <Button variant={enough ? 'outlined' : 'contained'} disabled={!!sending} onClick={enough ? retake : newScan}>
            {enough ? 'Retake photos' : 'Take new photos'}
          </Button>
          <Button disabled={!!sending} onClick={closeResult}>Close</Button>
        </Stack>
      </Stack>
    )
  } else if (active) {
    const queued = !st || st.status === 'queued'
    const since = active.startedAt ?? st?.createdAt ?? null
    body = (
      <Stack spacing={1.5} aria-live="polite">
        <Stepper activeStep={queued ? 1 : 2} alternativeLabel sx={{ '& .MuiStepLabel-label': { mt: 0.5 } }}>
          {['Uploaded', 'Queued', 'Building', 'Ready'].map((l) => (
            <Step key={l}>
              <StepLabel>{l}</StepLabel>
            </Step>
          ))}
        </Stepper>
        <Box>
          <Typography sx={{ fontWeight: 800 }}>{queued ? 'Queued' : 'Building the 3D model - usually 1-2 minutes'}</Typography>
          <Typography variant="body2" color="text.secondary">
            {since !== null && (
              <>
                <Elapsed since={since} /> elapsed ·{' '}
              </>
            )}
            {queued ? 'Waiting for the 3D service (the first scan in a while takes about a minute longer).' : 'You can leave this page: the scan keeps running and shows here again when you come back.'}
          </Typography>
        </Box>
        <LinearProgress sx={{ borderRadius: 2 }} />
        {st?.simulated && (
          <Typography variant="caption" color="text.secondary">Simulator: the model will be a sample shape, not your item.</Typography>
        )}
        {pollTrouble && <Alert severity="warning">Checking again shortly. {pollTrouble}</Alert>}
        {notice && <Alert severity="info">{notice}</Alert>}
      </Stack>
    )
  } else if (capturing) {
    body = (
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          Walk around the item and take 6 photos (front, back, both sides, top, a corner); good light, plain background.
        </Typography>

        {nextShot ? (
          <Box sx={(t) => ({ p: 1.5, borderRadius: 2, border: 1, borderColor: 'divider', bgcolor: alpha(t.palette.primary.main, 0.06) })}>
            <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6 }}>
              Photo {nextIndex + 1} of {shots.length}
            </Typography>
            <Typography sx={{ fontWeight: 800, fontSize: 18 }}>{nextShot.label}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>{nextShot.hint}</Typography>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <Button variant="contained" size="large" startIcon={<PhotoCameraIcon />} disabled={!!sending} onClick={() => take(nextShot.key)}>
                Take photo
              </Button>
              <Button variant="outlined" startIcon={<PhotoLibraryIcon />} disabled={!!sending} onClick={() => libRef.current?.click()}>
                Choose from library
              </Button>
            </Stack>
          </Box>
        ) : (
          !preparing && (
            <Alert severity="success" variant="outlined">
              All {shots.length} angles taken. Check the photos below, then build the model.
            </Alert>
          )
        )}

        <Box component="ol" aria-label="Scan photos" sx={{ listStyle: 'none', p: 0, m: 0, display: 'grid', gap: 1, gridTemplateColumns: { xs: 'repeat(3, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' } }}>
          {shots.map((s, i) => (
            <ShotTile key={s.key} shot={s} n={i + 1} current={s === nextShot} disabled={!!sending} onTake={() => take(s.key)} onRemove={() => remove(s)} />
          ))}
          {shots.length < SCAN3D_MAX_IMAGES && (
            <Box component="li">
              <Box
                component="button"
                type="button"
                disabled={!!sending}
                onClick={addExtra}
                aria-label="Add an extra angle"
                sx={(t) => ({
                  width: '100%',
                  aspectRatio: '1',
                  borderRadius: 2,
                  border: `1.5px dashed ${t.palette.divider}`,
                  background: 'transparent',
                  color: 'text.secondary',
                  display: 'grid',
                  placeItems: 'center',
                  alignContent: 'center',
                  gap: 0.5,
                  cursor: 'pointer',
                  font: 'inherit',
                  '&:hover': { borderColor: t.palette.primary.main, color: t.palette.primary.main },
                })}
              >
                <AddIcon />
                <Typography variant="caption" sx={{ fontWeight: 700 }}>Extra angle</Typography>
              </Box>
            </Box>
          )}
        </Box>

        <Typography variant="body2" color="text.secondary">
          {ready.length} of {shots.length} photo{shots.length === 1 ? '' : 's'}
          {preparing ? ' (preparing…)' : ''} · at least {SCAN3D_RECOMMENDED_IMAGES.min}, up to {SCAN3D_MAX_IMAGES}
        </Typography>
        {notice && <Alert severity="info">{notice}</Alert>}
        {startError && <Alert severity="error">{startError}</Alert>}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button
            variant="contained"
            color="secondary"
            size="large"
            disabled={!enough || preparing || !!sending}
            startIcon={sending ? <CircularProgress size={16} color="inherit" /> : <ThreeSixtyIcon />}
            onClick={() => void send()}
          >
            {sending ? SENDING_TEXT[sending] : enough ? `Build 3D model from ${ready.length} photos` : `Take at least ${SCAN3D_RECOMMENDED_IMAGES.min} photos`}
          </Button>
          <Button disabled={!!sending} onClick={() => { setCapturing(false); setStartError(null); setNotice(null) }}>Cancel</Button>
        </Stack>
        <Typography variant="caption" color="text.secondary">
          Photos are resized to {SCAN3D_IMAGE_MAX_SIDE} px and stripped of location data in your browser. Your wallet signs their fingerprints, so
          only the owner (or the issuer, until the first sale) can scan this item.
        </Typography>
      </Stack>
    )
  } else {
    const has = model?.status === 'done'
    body = (
      <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
        <Typography variant="body2" color="text.secondary">
          Let buyers turn the item around before they meet you. Walk around the item and take 6 photos (front, back, both sides, top, a corner);
          good light, plain background. TagiFi builds a 3D preview in about 1-2 minutes.
        </Typography>
        {has && <Typography variant="body2">This item has a 3D model. A new scan replaces it once it is ready.</Typography>}
        {notice && <Alert severity="info" sx={{ alignSelf: 'stretch' }}>{notice}</Alert>}
        <Button variant={has ? 'outlined' : 'contained'} startIcon={<PhotoCameraIcon />} onClick={() => { setNotice(null); setCapturing(true) }}>
          {has ? 'Scan again' : 'Start a 3D scan'}
        </Button>
      </Stack>
    )
  }

  return (
    <Card ref={rootRef} id="scan3d" sx={{ scrollMarginTop: { xs: REVEAL_TOP_PX, sm: 128 } }}>
      <CardContent>
        <Stack spacing={1.5}>
          {title}
          {body}
        </Stack>
      </CardContent>
      <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => onCamera(e.currentTarget)} />
      <input ref={libRef} type="file" accept="image/*" multiple hidden onChange={(e) => onLibrary(e.currentTarget)} />
    </Card>
  )
}

function ShotTile({ shot, n, current, disabled, onTake, onRemove }: { shot: Shot; n: number; current: boolean; disabled: boolean; onTake: () => void; onRemove: () => void }) {
  const has = !!shot.photo
  return (
    <Box component="li" sx={{ minWidth: 0 }}>
      <Box
        component={has ? 'div' : 'button'}
        type={has ? undefined : 'button'}
        disabled={has ? undefined : disabled || shot.busy}
        onClick={has ? undefined : onTake}
        aria-label={has ? undefined : `Take photo ${n}: ${shot.label}`}
        sx={(t) => ({
          position: 'relative',
          width: '100%',
          aspectRatio: '1',
          borderRadius: 2,
          overflow: 'hidden',
          p: 0,
          font: 'inherit',
          border: has ? `1px solid ${t.palette.divider}` : `1.5px dashed ${current ? t.palette.primary.main : t.palette.divider}`,
          background: has ? 'transparent' : alpha(t.palette.primary.main, current ? 0.08 : 0.03),
          color: 'text.secondary',
          cursor: has ? 'default' : 'pointer',
          display: 'grid',
          placeItems: 'center',
        })}
      >
        {has ? (
          <Box component="img" src={shot.photo!.dataUrl} alt={`${shot.label} photo`} sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : shot.busy ? (
          <CircularProgress size={24} aria-label="Preparing photo" />
        ) : (
          <PhotoCameraIcon sx={{ opacity: current ? 0.9 : 0.5, color: current ? 'primary.main' : undefined }} />
        )}
        <Chip
          size="small"
          label={`${n}. ${shot.label}`}
          sx={(t) => ({
            position: 'absolute',
            left: 4,
            top: 4,
            maxWidth: 'calc(100% - 8px)',
            height: 20,
            fontSize: 11,
            fontWeight: 700,
            bgcolor: alpha(t.palette.background.paper, 0.85),
            '& .MuiChip-label': { px: 0.75 },
          })}
        />
      </Box>
      {shot.error && (
        <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5, lineHeight: 1.3 }}>{shot.error}</Typography>
      )}
      {(has || (shot.extra && !shot.busy)) && (
        <Stack direction="row" spacing={0.5} sx={{ justifyContent: 'center', mt: 0.25 }}>
          {has && (
            <IconButton size="small" aria-label={`Retake ${shot.label}`} disabled={disabled} onClick={onTake}>
              <ReplayIcon fontSize="small" />
            </IconButton>
          )}
          <IconButton size="small" aria-label={`Remove ${shot.label}`} disabled={disabled} onClick={onRemove}>
            <DeleteOutlineIcon fontSize="small" />
          </IconButton>
        </Stack>
      )}
    </Box>
  )
}
