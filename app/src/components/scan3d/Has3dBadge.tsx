import { useRef } from 'react'
import { Box, Chip } from '@mui/material'
import { alpha } from '@mui/material/styles'
import ThreeSixtyIcon from '@mui/icons-material/ThreeSixty'
import { useHas3d } from '../../hooks/use3dModel'

/** A small "3D" chip over a card's photo when the item has a 3D model (asked once the card is near the screen). */
export function Has3dBadge({ item }: { item: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const has = useHas3d(item, ref)
  return (
    <Box component="span" ref={ref} sx={{ display: 'inline-flex' }}>
      {has && (
        <Chip
          size="small"
          icon={<ThreeSixtyIcon />}
          label="3D"
          aria-label="Has a 3D model"
          sx={(t) => ({ fontWeight: 800, bgcolor: alpha(t.palette.background.paper, 0.85), backdropFilter: 'blur(8px)', border: 1, borderColor: 'divider' })}
        />
      )}
    </Box>
  )
}
