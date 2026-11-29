import { useMemo } from 'react'
import { Box } from '@mui/material'
import type { SxProps, Theme } from '@mui/material'
import { create } from 'qrcode'

/** Modules of white border around the code (the QR spec's quiet zone). */
const QUIET_ZONE = 4

/** One SVG path with a 1x1 square per dark module, offset by the quiet zone. */
function modulePath(value: string): { path: string; size: number } {
  const { modules } = create(value, { errorCorrectionLevel: 'M' })
  const n = modules.size
  let d = ''
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) if (modules.get(r, c)) d += `M${c + QUIET_ZONE} ${r + QUIET_ZONE}h1v1h-1z`
  return { path: d, size: n + QUIET_ZONE * 2 }
}

interface Props {
  /** The text to encode (a chip URL). */
  value: string
  /** What a screen reader says for the code. */
  label: string
  sx?: SxProps<Theme>
}

/**
 * A QR code as an SVG: always black on white (in dark mode too, so every phone camera reads it), error correction
 * level M, a 4-module quiet zone. It scales to its box: give it a width (and it stays square).
 */
export function QrCode({ value, label, sx }: Props) {
  const { path, size } = useMemo(() => modulePath(value), [value])
  return (
    <Box
      component="svg"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      sx={[{ display: 'block', width: '100%', height: 'auto', aspectRatio: '1 / 1', bgcolor: '#ffffff' }, ...(Array.isArray(sx) ? sx : [sx])]}
    >
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </Box>
  )
}
