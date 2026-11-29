import type { ReactNode } from 'react'
import { Box, Typography } from '@mui/material'
import type { BoxProps } from '@mui/material'
import { alpha } from '@mui/material/styles'
import { glassSx, tokens } from '../../providers/theme'

export type GlassPadding = 'none' | 'sm' | 'md' | 'lg'
export type GlassTone = 'primary' | 'secondary' | 'success' | 'error' | 'warning' | 'info'

type Space = number | { xs?: number; sm?: number; md?: number }
const PAD: Record<GlassPadding, Space> = {
  none: 0,
  sm: { xs: 1.5, sm: 2 },
  md: { xs: 2, sm: 2.5 },
  lg: { xs: 2.5, sm: 3.5 },
}

export interface GlassCardProps extends Omit<BoxProps, 'title'> {
  /** More opaque, with a soft floating shadow: for things over other content (a sticky pay bar). */
  raised?: boolean
  /** Inner padding. Default 'md'. */
  padding?: GlassPadding
  /** A small muted caption across the top, on a faint strip above a hairline ("Pay", "Seller"). */
  label?: ReactNode
  /** At the right end of the label strip: a link, a chip, an icon button. */
  labelAction?: ReactNode
  /** A status colour for the hairline (e.g. 'success' on the pay card after the purchase). */
  tone?: GlassTone
}

/**
 * A frosted card: translucent, blurred, 1 px hairline, 18 px radius, almost no shadow. A Box, so every Box prop
 * (component, sx, id, role...) passes through.
 *   <GlassCard label="Pay with USDC" padding="lg">...</GlassCard>
 */
export function GlassCard({ raised, padding = 'md', label, labelAction, tone, children, sx, ...rest }: GlassCardProps) {
  const p = PAD[padding]
  return (
    <Box
      {...rest}
      sx={[
        (t) => ({
          ...glassSx(t.palette.mode, { raised }),
          ...(tone && { borderColor: alpha(t.palette[tone].main, t.palette.mode === 'dark' ? 0.75 : 0.55) }),
          ...(label ? { overflow: 'hidden' } : {}),
        }),
        !label && { p },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {label ? (
        <>
          <Box
            sx={(t) => ({
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              minHeight: 40,
              px: padding === 'none' ? 2 : p,
              py: 0.75,
              bgcolor: tokens(t.palette.mode).fill,
              borderBottom: 1,
              borderColor: 'divider',
            })}
          >
            <Typography component="div" variant="body2" color="text.secondary" sx={{ fontWeight: 600, flexGrow: 1, minWidth: 0 }}>
              {label}
            </Typography>
            {labelAction}
          </Box>
          <Box sx={{ p }}>{children}</Box>
        </>
      ) : (
        children
      )}
    </Box>
  )
}
