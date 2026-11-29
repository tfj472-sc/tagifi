import type { ElementType, ReactNode } from 'react'
import { Box, Typography } from '@mui/material'
import type { SxProps, Theme } from '@mui/material'
import { tokens } from '../../providers/theme'

export interface SectionHeaderProps {
  title: ReactNode
  /** A muted line under a 'title' header. */
  subtitle?: ReactNode
  /** A small icon before the title (muted). */
  icon?: ReactNode
  /** At the right end: "See all", a filter, an icon button. */
  action?: ReactNode
  /**
   * 'title' (default): a serif heading with an optional muted subtitle.
   * 'label': a small muted caption over a hairline, like a sidebar section ("Seller", "History").
   */
  variant?: 'title' | 'label'
  /** The heading element. Default 'h2'. */
  component?: ElementType
  /** id of the heading, for aria-labelledby on the section. */
  id?: string
  sx?: SxProps<Theme>
}

/** The heading of a section of a page, with an optional action at the right. */
export function SectionHeader({ title, subtitle, icon, action, variant = 'title', component = 'h2', id, sx }: SectionHeaderProps) {
  const label = variant === 'label'
  return (
    <Box
      sx={[
        { mb: label ? 1.5 : 2, minWidth: 0 },
        label && { pb: 1, borderBottom: 1, borderColor: 'divider' },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        {icon && (
          <Box aria-hidden sx={(t) => ({ display: 'flex', color: tokens(t.palette.mode).ink3, '& .MuiSvgIcon-root': { fontSize: label ? 18 : 22 } })}>
            {icon}
          </Box>
        )}
        <Typography
          id={id}
          component={component}
          variant={label ? 'body2' : 'h6'}
          color={label ? 'text.secondary' : 'text.primary'}
          sx={[{ flexGrow: 1, minWidth: 0 }, label ? { fontWeight: 600, letterSpacing: '0.02em' } : { lineHeight: 1.25 }]}
        >
          {title}
        </Typography>
        {action && <Box sx={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>{action}</Box>}
      </Box>
      {subtitle && !label && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
          {subtitle}
        </Typography>
      )}
    </Box>
  )
}
