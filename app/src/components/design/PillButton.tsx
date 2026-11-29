import { Button } from '@mui/material'
import type { ButtonProps, SxProps, Theme } from '@mui/material'
import { tokens } from '../../providers/theme'

/**
 * - key: the one solid action of a view (Pay, Buy, List for sale). Large, bold.
 * - normal: a frosted pill with a hairline, neutral ink (or the given colour's outline).
 * - quiet: text only, muted (or the given colour).
 */
export type PillEmphasis = 'key' | 'normal' | 'quiet'

export interface PillButtonProps extends Omit<ButtonProps, 'variant'> {
  emphasis?: PillEmphasis
  /** Anchor attributes, passed to the <a> MUI renders when `href` is set (e.g. target="_blank" rel="noopener noreferrer"). */
  target?: string
  rel?: string
  download?: string | boolean
}

const NEUTRAL_NORMAL: SxProps<Theme> = (t) => {
  const k = tokens(t.palette.mode)
  return {
    color: 'text.primary',
    borderColor: k.borderStrong,
    bgcolor: k.fill,
    '&:hover': { bgcolor: k.hover, borderColor: k.borderStrong },
  }
}
const KEY: SxProps<Theme> = { minHeight: 48, fontWeight: 700, fontSize: '1.08rem', px: 3 }

/**
 * A pill button with an emphasis level, so only the key action stands out.
 *   <PillButton emphasis="key" fullWidth onClick={pay}>Pay 12.5 USDC</PillButton>
 *   <PillButton startIcon={<WhatsAppIcon />} href={waLink}>Message the seller</PillButton>
 * Every other Button prop passes through. Without `color`, 'normal' and 'quiet' are neutral, 'key' is primary.
 */
export function PillButton({ emphasis = 'normal', color, size, sx, ...rest }: PillButtonProps) {
  const variant = emphasis === 'key' ? 'contained' : emphasis === 'normal' ? 'outlined' : 'text'
  const neutral = !color && emphasis !== 'key'
  return (
    <Button
      variant={variant}
      color={neutral ? 'inherit' : (color ?? 'primary')}
      size={size ?? (emphasis === 'key' ? 'large' : 'medium')}
      disableElevation
      sx={[
        emphasis === 'key' && KEY,
        neutral && emphasis === 'normal' && NEUTRAL_NORMAL,
        neutral && emphasis === 'quiet' && { color: 'text.secondary', '&:hover': { color: 'text.primary' } },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
      {...rest}
    />
  )
}
