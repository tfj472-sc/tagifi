import { Suspense, lazy } from 'react'
import { Box, CircularProgress } from '@mui/material'
import type { VirtualChipQrPanelProps } from './VirtualChipQrPanel'

// the QR encoder and the panel load only when a QR is shown
const Panel = lazy(() => import('./VirtualChipQrPanel'))

/** The virtual-chip QR panel (VirtualChipQrPanel), loaded on first use. Key it by uid + item to start over. */
export function VirtualChipQr(props: VirtualChipQrPanelProps) {
  return (
    <Suspense
      fallback={
        <Box sx={{ py: 4, display: 'grid', placeItems: 'center', width: '100%' }}>
          <CircularProgress size={28} aria-label="Loading the QR code" />
        </Box>
      }
    >
      <Panel {...props} />
    </Suspense>
  )
}
