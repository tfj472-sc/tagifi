import type { SxProps, Theme } from '@mui/material/styles'
import { tokens } from '../providers/theme'

// same look as the wallet-adapter header button (src/theme.css), so the header does not change between modes: a flat
// purple pill with no glow (the event-page look keeps shadows near zero)
export const loginSx: SxProps<Theme> = {
  height: 40,
  px: { xs: 1.75, sm: 2.25 },
  minWidth: 0,
  borderRadius: '999px',
  fontWeight: 700,
  textTransform: 'none',
  whiteSpace: 'nowrap',
  color: '#fff',
  bgcolor: '#7236dc',
  backgroundImage: 'none',
  boxShadow: 'none',
  transition: 'filter 150ms ease',
  '&:hover': { bgcolor: '#7236dc', filter: 'brightness(1.1)', boxShadow: 'none' },
  '&:active': { boxShadow: 'none' },
  '&.Mui-focusVisible': { boxShadow: 'none', outline: '2px solid var(--halisi-focus, #7236dc)', outlineOffset: 2 },
  '&.Mui-disabled': { color: 'rgba(255, 255, 255, 0.8)', bgcolor: '#7236dc', opacity: 0.6 },
  '@media (pointer: coarse), (max-width: 599.95px)': { height: 44 },
}

/** The quieter "Log in" next to the "Sign up" button (same height, so the header row stays even). */
export const loginAltSx: SxProps<Theme> = {
  height: 40,
  borderRadius: '999px',
  px: { xs: 1, sm: 2 },
  fontWeight: 700,
  textTransform: 'none',
  whiteSpace: 'nowrap',
  minWidth: 0,
  '@media (pointer: coarse), (max-width: 599.95px)': { height: 44 },
}

/**
 * The header's wallet and account button (Privy mode, logged in): a frosted pill with the avatar, the account's name
 * and the wallet's short address on two lines. 44 px high everywhere, so the header row does not jump.
 */
export const accountButtonSx: SxProps<Theme> = (t) => {
  const k = tokens(t.palette.mode)
  return {
    height: 44,
    minWidth: 0,
    maxWidth: { xs: 172, sm: 264 },
    pl: 0.5,
    pr: { xs: 1.25, sm: 1 },
    gap: 1,
    justifyContent: 'flex-start',
    borderRadius: '999px',
    border: `1px solid ${k.borderStrong}`,
    bgcolor: k.fill,
    color: 'text.primary',
    fontFamily: 'inherit',
    transition: 'background-color 150ms ease',
    '&:hover': { bgcolor: k.hover },
    '&.Mui-focusVisible': { outline: '2px solid var(--halisi-focus, #7236dc)', outlineOffset: 2 },
  }
}
