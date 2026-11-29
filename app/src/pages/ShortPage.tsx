import { useMemo, useRef, useState } from 'react'
import { Alert, Box, Chip, CircularProgress, LinearProgress, Stack, Typography } from '@mui/material'
import { useTheme } from '@mui/material/styles'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import MovieCreationOutlinedIcon from '@mui/icons-material/MovieCreationOutlined'
import ReplayIcon from '@mui/icons-material/Replay'
import { CategoryIcon } from '../components/CategoryIcon'
import { GlassCard, PillButton, SectionHeader, useItemBackdrop } from '../components/design'
import { ShortFacts } from '../components/short/ShortFacts'
import { ShortShare } from '../components/short/ShortShare'
import { ShortVideo } from '../components/short/ShortVideo'
import { hasModel, useItem3d } from '../hooks/use3dModel'
import { useData } from '../hooks/useData'
import { itemHref } from '../hooks/useRoute'
import { useWallet } from '@solana/wallet-adapter-react'
import { issuerMaySetPhoto, photoUrl } from '../lib/photo'
import { usePhotoKnown, usePhotoVersion } from '../lib/photoState'
import { parseKey } from '../lib/pubkey'
import { issuerOf, itemAt, saleOf } from '../lib/selectors'
import { SHORT_HEIGHT, SHORT_SECONDS, SHORT_WIDTH, buildShortCaptions, shortRefusal, shortShareText } from '../lib/short/captions'
import { shortExt } from '../lib/short/media'
import { NO_RECORDER_TEXT, useShortRender, type ShortInput } from '../lib/short/useShortRender'
import { verdictOf } from '../lib/verdict'
import { RADIUS, tokens } from '../providers/theme'

const fmtMb = (bytes: number) => `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`

/**
 * #/short?a=<item PDA>: make a 15 s vertical video of a GENUINE item for WhatsApp Status, TikTok and Reels, in the
 * browser: the photo slowly panned, the 3D scan turning, then the price. Its captions are the item's on-chain facts
 * only (lib/short/captions.ts). Nothing is uploaded: the video is recorded on the device, then downloaded or shared.
 */
export default function ShortPage({ params }: { params: URLSearchParams }) {
  const a = params.get('a') ?? ''
  const key = parseKey(a)
  const { items, sales, issuers, loaded, error } = useData()
  const { publicKey } = useWallet()
  const mode = useTheme().palette.mode
  const item = key ? itemAt(items, key) : undefined
  const issuer = item ? issuerOf(issuers, item.issuer) : undefined
  const verdict = verdictOf(item, issuer)
  useItemBackdrop(item ? a : null, verdict === 'stolen' ? 'error' : undefined)
  const model3d = useItem3d(item ? a : null)
  const photoVersion = usePhotoVersion(a)
  const photoKnown = usePhotoKnown(a)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const iconRef = useRef<HTMLSpanElement>(null)
  const [duration, setDuration] = useState<{ url: string; seconds: number } | null>(null)

  // the facts as plain values, so the 10 s chain poll does not rebuild the script (and redraw the poster)
  const hasItem = !!item
  const name = item?.name ?? ''
  const stolen = item?.stolen ?? false
  // set once a theft was reported, also after "recovered": "No theft report" only for 0
  const stolenTs = item ? item.stolenTs : null
  const issuerName = issuer?.name ?? null
  const transferCount = item ? Math.max(1, item.transferCount) : null
  const sale = item ? saleOf(sales, item.address) : undefined
  // for sale to anyone who scans (a delivery listing is reserved for its order's buyer)
  const listed = !!sale && !sale.reservedBuyer
  const price = listed && sale && sale.priceUsdc > 0n ? sale.priceUsdc.toString() : ''
  const modelUrl = hasModel(model3d.view) ? model3d.view.modelPath : null
  // whether the item has a 3D scan is known (or could not be asked): the video's timeline depends on it
  const modelKnown = model3d.loaded || !!model3d.error
  const photoSrc = photoKnown === false ? null : photoUrl(a, photoVersion)
  const refusal = hasItem ? shortRefusal({ verdict, stolen }) : null
  // a seller's tool, like the item page's button: the owner, or the issuer while it may still set the photo
  const manager = !!item && !!publicKey && (item.owner.equals(publicKey) || (item.issuer.equals(publicKey) && issuerMaySetPhoto(item, issuer)))

  const input = useMemo<ShortInput | null>(() => {
    if (!hasItem || refusal) return null
    const captions = buildShortCaptions({ name, verdict, stolen, stolenTs, listed, issuerName, transferCount, priceUsdc: price ? BigInt(price) : null })
    return { item: a, captions, mode, photoSrc, modelUrl, name }
  }, [a, hasItem, refusal, name, verdict, stolen, stolenTs, listed, issuerName, transferCount, price, mode, photoSrc, modelUrl])

  const { phase, start, cancel, reset, supported } = useShortRender(canvasRef, iconRef, input)

  if (!key) return <Alert severity="warning">This link does not point to an item.</Alert>
  if (!loaded)
    return (
      <Stack spacing={2} sx={{ alignItems: 'center', py: 6 }}>
        {error ? <Alert severity="warning">Could not read the chain: {error}</Alert> : <CircularProgress />}
      </Stack>
    )
  if (!item) return <Alert severity="warning">This item is not registered on TagiFi (or the link is wrong).</Alert>

  const back = (
    <Box>
      <PillButton emphasis="quiet" href={itemHref(a)} startIcon={<ArrowBackIcon />} sx={{ ml: -1 }}>
        Back to the item
      </PillButton>
    </Box>
  )
  if (!manager)
    return (
      <Stack spacing={2}>
        {back}
        <Alert severity="info">Only the item’s owner can make its promo video.</Alert>
      </Stack>
    )

  const header = (
    <SectionHeader
      component="h1"
      icon={<MovieCreationOutlinedIcon />}
      title="Promo video"
      subtitle={`A ${SHORT_SECONDS}-second vertical video of this item for WhatsApp Status, TikTok and Reels, made on this device from its record on Solana.`}
    />
  )

  if (refusal || !input)
    return (
      <Stack spacing={3}>
        {back}
        {header}
        <GlassCard tone={verdict === 'stolen' ? 'error' : 'warning'} padding="lg">
          <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
            No video for this item
          </Typography>
          <Typography color="text.secondary">{refusal ?? 'This item cannot be shown as genuine.'}</Typography>
        </GlassCard>
      </Stack>
    )

  const busy = phase.kind === 'preparing' || phase.kind === 'recording'
  const video = phase.kind === 'done' ? phase.video : null
  const seconds = video && duration?.url === video.url ? duration.seconds : null
  const itemUrl = `${window.location.origin}${window.location.pathname}${itemHref(a)}`
  const opening = photoKnown === false ? 'The item’s category icon' : 'The photo'
  const plan = `${opening}${modelUrl ? ', the 3D scan turning once,' : ','} then ${price ? 'the price' : listed ? 'how to buy it' : 'how to check it'}.`

  return (
    <Stack spacing={3}>
      {back}
      {header}
      <Box sx={{ display: 'grid', gap: 3, gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 5fr) minmax(0, 7fr)' }, alignItems: 'start' }}>
        {/* the live preview while it records, then the finished video */}
        <Box sx={{ width: '100%', maxWidth: { xs: 300, sm: 340 }, mx: 'auto', position: { md: 'sticky' }, top: { md: 128 } }}>
          <Box
            sx={(t) => ({
              position: 'relative',
              aspectRatio: '9 / 16',
              borderRadius: `${RADIUS.media}px`,
              overflow: 'hidden',
              border: 1,
              borderColor: 'divider',
              boxShadow: tokens(t.palette.mode).shadowFloat,
              bgcolor: 'background.paper',
            })}
          >
            <Box
              component="canvas"
              ref={canvasRef}
              width={SHORT_WIDTH}
              height={SHORT_HEIGHT}
              role="img"
              aria-label={busy ? `Recording the video of ${name}` : `Preview of the video of ${name}`}
              sx={{ display: video ? 'none' : 'block', width: '100%', height: '100%' }}
            />
            {video && (
              <ShortVideo
                key={video.url}
                src={video.url}
                label={`Short video of ${name}`}
                onDuration={(s) => setDuration({ url: video.url, seconds: s })}
                sx={{ position: 'absolute', inset: 0, height: '100%' }}
              />
            )}
            {phase.kind === 'recording' && (
              <Chip
                size="small"
                color="error"
                label={`REC ${Math.min(SHORT_SECONDS, Math.floor(phase.progress * SHORT_SECONDS))} s`}
                sx={{ position: 'absolute', top: 10, right: 10, fontWeight: 700 }}
              />
            )}
          </Box>
        </Box>

        <Stack spacing={2}>
          <GlassCard label={video ? 'Your video is ready' : 'Make the video'} padding="lg">
            {phase.kind === 'idle' && (
              <Stack spacing={2}>
                <Typography color="text.secondary">
                  {SHORT_SECONDS} seconds, vertical 9:16, no sound. {plan}
                </Typography>
                {!supported && <Alert severity="warning">{NO_RECORDER_TEXT}</Alert>}
                <PillButton emphasis="key" fullWidth startIcon={<MovieCreationOutlinedIcon />} disabled={!supported || !modelKnown} onClick={() => void start()}>
                  {modelKnown ? 'Make the video' : 'Checking for a 3D scan…'}
                </PillButton>
                <Typography variant="body2" color="text.secondary">
                  Keep this tab open while it records: it takes about {SHORT_SECONDS} seconds. Nothing is uploaded.
                </Typography>
              </Stack>
            )}

            {busy && (
              <Stack spacing={2} aria-live="polite">
                <Typography sx={{ fontWeight: 600 }}>
                  {phase.kind === 'preparing'
                    ? `Getting the photo${modelUrl ? ' and the 3D scan' : ''} ready…`
                    : `Recording · ${Math.min(SHORT_SECONDS, Math.floor(phase.progress * SHORT_SECONDS))} s of ${SHORT_SECONDS}`}
                </Typography>
                <LinearProgress
                  variant={phase.kind === 'recording' ? 'determinate' : 'indeterminate'}
                  value={phase.kind === 'recording' ? Math.round(phase.progress * 100) : undefined}
                  sx={{ height: 8, borderRadius: 4 }}
                  aria-label="Recording progress"
                />
                <Typography variant="body2" color="text.secondary">
                  Keep this tab open. Switching away stops the recording.
                </Typography>
                <PillButton onClick={cancel} sx={{ alignSelf: 'flex-start' }}>
                  Cancel
                </PillButton>
              </Stack>
            )}

            {video && (
              <Stack spacing={2}>
                <Typography color="text.secondary">
                  {seconds !== null ? `${seconds.toFixed(1)} s` : `${SHORT_SECONDS} s`} · {fmtMb(video.blob.size)} · {shortExt(video.mime).toUpperCase()}
                </Typography>
                {video.modelNote && <Alert severity="info">{video.modelNote} The photo runs on until the price instead.</Alert>}
                <ShortShare key={video.url} file={video.file} url={video.url} text={shortShareText(input.captions)} itemUrl={itemUrl} />
                <PillButton emphasis="quiet" startIcon={<ReplayIcon />} onClick={reset} sx={{ alignSelf: 'flex-start' }}>
                  Make it again
                </PillButton>
              </Stack>
            )}

            {phase.kind === 'error' && (
              <Stack spacing={2}>
                <Alert severity="warning">{phase.message}</Alert>
                <PillButton emphasis="key" fullWidth startIcon={<ReplayIcon />} disabled={!supported || !modelKnown} onClick={() => void start()}>
                  Try again
                </PillButton>
              </Stack>
            )}
          </GlassCard>

          <GlassCard label="What the video says" padding="lg">
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Only facts from the item’s record on Solana. A fact that is not on record is left out.
            </Typography>
            <ShortFacts captions={input.captions} />
          </GlassCard>
        </Stack>
      </Box>
      {/* the category icon's shape, drawn into the video when the item has no photo */}
      <Box component="span" ref={iconRef} aria-hidden sx={{ display: 'none' }}>
        <CategoryIcon category={item.category} />
      </Box>
    </Stack>
  )
}
