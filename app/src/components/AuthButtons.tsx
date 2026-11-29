import { Button, Stack } from '@mui/material'
import type { ButtonProps } from '@mui/material'
import { openAuth, useAuthWaiting } from '../auth/session'
import { loginAltSx, loginSx } from './accountStyles'
import { PillButton } from './design'

/**
 * The header's "Log in" and "Sign up" (both open Privy; the sign-up wording differs). `disabled` while Privy's code
 * is still loading. After a first login the user without a profile lands on the profile page.
 */
export function HeaderAuthButtons({ disabled }: { disabled?: boolean }) {
  const waiting = useAuthWaiting()
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
      <Button variant="text" color="primary" disabled={disabled} loading={waiting === 'login'} onClick={() => openAuth('login', { onboard: true })} sx={loginAltSx}>
        Log in
      </Button>
      <Button variant="contained" disableElevation disabled={disabled} loading={waiting === 'signup'} onClick={() => openAuth('signup', { onboard: true })} sx={loginSx}>
        Sign up
      </Button>
    </Stack>
  )
}

/**
 * "Sign up" + "Log in" inside a page (buying, selling, ordering). The user stays on the page after logging in.
 */
export function InlineAuthButtons({ size = 'large', signupLabel = 'Sign up', loginLabel = 'Log in' }: { size?: ButtonProps['size']; signupLabel?: string; loginLabel?: string }) {
  const waiting = useAuthWaiting()
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
      <PillButton emphasis="key" size={size} loading={waiting === 'signup'} onClick={() => openAuth('signup')} sx={{ flex: 1 }}>
        {signupLabel}
      </PillButton>
      <PillButton size={size} loading={waiting === 'login'} onClick={() => openAuth('login')} sx={{ flex: 1, minHeight: size === 'large' ? 48 : undefined }}>
        {loginLabel}
      </PillButton>
    </Stack>
  )
}
