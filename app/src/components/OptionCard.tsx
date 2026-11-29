import type { ReactNode } from 'react'
import { ButtonBase, Chip, Stack, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import { RADIUS, tokens } from '../providers/theme'

/**
 * A large selectable card (one choice of a radiogroup): payment method, kind of sale. The parent sets
 * role="radiogroup" and its aria-label.
 */
export function OptionCard({ selected, onClick, icon, title, sub, badge, disabled }: { selected: boolean; onClick: () => void; icon: ReactNode; title: ReactNode; sub?: ReactNode; badge?: string; disabled?: boolean }) {
  return (
    <ButtonBase
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onClick}
      focusRipple
      sx={(t) => ({
        flex: 1,
        minWidth: 0,
        minHeight: 72,
        p: 1.5,
        borderRadius: `${RADIUS.menu}px`,
        // a frosted tile with a hairline; the chosen one gets a primary ring (2 px without shifting the layout)
        border: `1px solid ${selected ? t.palette.primary.main : tokens(t.palette.mode).borderStrong}`,
        boxShadow: selected ? `inset 0 0 0 1px ${t.palette.primary.main}` : 'none',
        bgcolor: selected ? alpha(t.palette.primary.main, t.palette.mode === 'dark' ? 0.16 : 0.08) : tokens(t.palette.mode).fill,
        '&:hover': { bgcolor: selected ? alpha(t.palette.primary.main, t.palette.mode === 'dark' ? 0.2 : 0.1) : tokens(t.palette.mode).hover },
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        justifyContent: 'flex-start',
        textAlign: 'left',
        gap: 0.25,
        opacity: disabled ? 0.5 : 1,
        transition: 'border-color 120ms, background-color 120ms, box-shadow 120ms',
      })}
    >
      <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', color: selected ? 'primary.main' : 'text.secondary' }}>
        {icon}
        {badge && <Chip size="small" color="success" label={badge} sx={{ height: 20, fontSize: 11 }} />}
      </Stack>
      <Typography component="span" sx={{ fontWeight: 700, lineHeight: 1.25 }}>{title}</Typography>
      {sub && (
        <Typography component="span" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {sub}
        </Typography>
      )}
    </ButtonBase>
  )
}
