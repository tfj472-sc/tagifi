import { Component, Suspense, lazy, type ReactNode } from 'react'
import { Alert, Box, Button, Chip, CircularProgress, Stack, Tooltip, Typography } from '@mui/material'
import ScienceIcon from '@mui/icons-material/Science'
import type { Scan3dView } from '../../lib/api'
import { scanFinished, shortFingerprint } from '../../lib/scan3d'

// three.js and the viewer are a separate chunk, downloaded only when a model is shown
const ModelViewer = lazy(() => import('./ModelViewer'))

/** If the viewer's chunk cannot be downloaded (offline, a new deployment), say so instead of breaking the page. */
class ViewerBoundary extends Component<{ children: ReactNode; ratio: string }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <Stack spacing={1.5} sx={{ aspectRatio: this.props.ratio, alignItems: 'center', justifyContent: 'center', px: 3, textAlign: 'center' }}>
        <Typography variant="body2" color="text.secondary">The 3D viewer could not be loaded.</Typography>
        <Button size="small" variant="outlined" onClick={() => this.setState({ failed: false })}>Try again</Button>
      </Stack>
    )
  }
}

/** The interactive 3D view of a finished scan (its modelPath on TagiFi's API), same frame as the item photo. */
export function Model3dView({ view, name, ratio = '4 / 3' }: { view: Scan3dView & { modelPath: string }; name: string; ratio?: string }) {
  return (
    <ViewerBoundary ratio={ratio}>
      <Suspense
        fallback={
          <Box sx={{ aspectRatio: ratio, display: 'grid', placeItems: 'center' }}>
            <CircularProgress size={28} />
          </Box>
        }
      >
        <ModelViewer key={view.modelPath} url={view.modelPath} label={`3D model of ${name}. Drag to rotate.`} ratio={ratio} />
      </Suspense>
    </ViewerBoundary>
  )
}

const fmtScanDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/** "Simulated" for the simulator's sample shape (not the photographed item). */
export function SimulatedChip() {
  return (
    <Tooltip title="Made by the simulator's 3D service: a sample shape, not the photographed item.">
      <Chip size="small" color="warning" variant="outlined" icon={<ScienceIcon />} label="Simulated" />
    </Tooltip>
  )
}

/**
 * Under the 3D view: when it was scanned, from how many photos, the model fingerprint (its sha256, which the API
 * checks on every download) and what the model is not. `manager`: the owner or issuer, who also sees a newer scan
 * that failed.
 */
export function Model3dMeta({ view, manager }: { view: Scan3dView; manager?: boolean }) {
  const latest = view.latest
  return (
    <Stack spacing={1}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>
          Scanned {fmtScanDate(view.finishedAt ?? view.createdAt)}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          from {view.images} photo{view.images === 1 ? '' : 's'}
          {view.points ? ` · ${view.points.toLocaleString()} points` : ''}
        </Typography>
        {view.simulated && <SimulatedChip />}
      </Stack>
      {view.sha256 && (
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          Model fingerprint:{' '}
          <Box component="code" title={view.sha256} sx={{ fontFamily: 'monospace', fontSize: '0.9em', color: 'text.primary' }}>
            {shortFingerprint(view.sha256)}
          </Box>
        </Typography>
      )}
      <Typography variant="caption" color="text.secondary">
        Preview from a few photos - not a measurement. The chip, not this model, proves the item is genuine.
      </Typography>
      {latest && !scanFinished(latest.status) && (
        <Alert severity="info" variant="outlined" icon={<CircularProgress size={18} />} sx={{ py: 0 }}>
          A newer 3D scan of this item is being built.
        </Alert>
      )}
      {latest?.status === 'error' && manager && (
        <Alert severity="warning" variant="outlined" sx={{ py: 0 }}>
          The newer scan failed, so this model is still shown.
        </Alert>
      )}
    </Stack>
  )
}
