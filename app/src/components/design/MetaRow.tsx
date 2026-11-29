import type { ReactNode } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import type { StackProps, SxProps, Theme } from '@mui/material'
import { RADIUS, tokens } from '../../providers/theme'

export interface IconTileProps {
  children: ReactNode
  /** Edge length in px. Default 40. */
  size?: number
  sx?: SxProps<Theme>
}

/** A small rounded square with a hairline that holds a muted icon (decorative: hidden from screen readers). */
export function IconTile({ children, size = 40, sx }: IconTileProps) {
  return (
    <Box
      aria-hidden
      sx={[
        (t) => ({
          flexShrink: 0,
          width: size,
          height: size,
          display: 'grid',
          placeItems: 'center',
          borderRadius: `${RADIUS.tile}px`,
          border: `1px solid ${tokens(t.palette.mode).border}`,
          bgcolor: tokens(t.palette.mode).fill,
          color: tokens(t.palette.mode).ink3,
          '& .MuiSvgIcon-root': { fontSize: Math.round(size * 0.5) },
        }),
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {children}
    </Box>
  )
}

export interface MetaRowProps {
  /** A MUI icon (<PlaceIcon />), shown in an IconTile. */
  icon: ReactNode
  /** The muted line ("Owner", "Listed"). */
  label?: ReactNode
  /** The main line. `children` works too. */
  value?: ReactNode
  children?: ReactNode
  /** 'label-first' (default): label above value. 'value-first': value above a muted detail (a date over its time). */
  order?: 'label-first' | 'value-first'
  /** At the right end: a copy button, a link, a chip. */
  action?: ReactNode
  sx?: SxProps<Theme>
}

/**
 * One line of calm metadata: icon tile, muted label, value.
 *   <MetaRow icon={<PersonIcon />} label="Owner" value={<AddrLink addr={owner} />} />
 * Long values (addresses) wrap instead of overflowing.
 */
export function MetaRow({ icon, label, value, children, order = 'label-first', action, sx }: MetaRowProps) {
  const main = value ?? children
  const muted = label != null && (
    <Typography component="div" variant="body2" color="text.secondary" sx={{ lineHeight: 1.35 }}>
      {label}
    </Typography>
  )
  const strong = main != null && (
    <Typography component="div" variant="body1" sx={{ fontWeight: 600, lineHeight: 1.35, overflowWrap: 'anywhere' }}>
      {main}
    </Typography>
  )
  return (
    <Box sx={[{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }, ...(Array.isArray(sx) ? sx : [sx])]}>
      <IconTile>{icon}</IconTile>
      <Box sx={{ minWidth: 0, flexGrow: 1 }}>
        {order === 'label-first' ? (
          <>
            {muted}
            {strong}
          </>
        ) : (
          <>
            {strong}
            {muted}
          </>
        )}
      </Box>
      {action}
    </Box>
  )
}

/** A vertical list of MetaRows with even spacing. */
export function MetaList({ children, spacing = 1.75, ...rest }: StackProps) {
  return (
    <Stack spacing={spacing} {...rest}>
      {children}
    </Stack>
  )
}
