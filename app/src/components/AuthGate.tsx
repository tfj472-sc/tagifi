import { useEffect, useId, useState } from 'react'
import { Box, CircularProgress, Stack, Typography } from '@mui/material'
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet'
import LockOutlinedIcon from '@mui/icons-material/LockOutlined'
import { useWalletModal } from '@solana/wallet-adapter-react-ui'
import { MAIN_ID, gateReason } from '../auth/gate'
import { openAuth, useAuthWaiting } from '../auth/session'
import { useData } from '../hooks/useData'
import type { Route } from '../hooks/useRoute'
import { cluster } from '../lib/explorer'
import { itemAt } from '../lib/selectors'
import { GlassCard, NetBackground, PillButton } from './design'

// the screen under the header fills the rest of the viewport (the header is about 60-64 px high)
const FILL = { minHeight: { xs: 'calc(100svh - 76px)', sm: 'calc(100svh - 80px)' } } as const
// a phone held sideways (or any short window): no icon, tighter spacing, and the intro beside the card when there
// is room, so Sign up and Log in show without scrolling
const SHORT = '@media (max-height: 500px)'
const WIDE_SHORT = '@media (max-height: 500px) and (min-width: 600px)'

/** What the wallets hold: test USDC on devnet; on a local validator, the sandbox's own test mint. */
const PAYMENT_LINE = cluster === 'devnet' ? 'Payments go wallet to wallet in devnet USDC.' : `Payments go wallet to wallet in test USDC (${cluster}).`

/**
 * The welcome / sign-up screen App shows instead of the app while accounts are on and nobody is signed in (see
 * auth/gate.ts for when). Sign up is the key action, Log in the other; both open Privy (Google, email or a Solana
 * wallet) and onboard a new user (no profile yet: #/account, then back). A quiet "use it directly" connects a Solana
 * wallet without an account, as the chip page and the account menu offer. The hash is left alone, so the visitor
 * lands on the route they asked for once signed in; the card says what that link was for. The header above keeps the
 * logo, the install button and the theme toggle.
 */
export function AuthGate({ route, params }: { route: Route; params: URLSearchParams }) {
  const headingId = useId()
  const waiting = useAuthWaiting()
  const { setVisible } = useWalletModal()
  const { items } = useData()
  const itemKey = route === 'item' || route === 'short' ? (params.get('a') ?? params.get('item') ?? '') : ''
  const reason = gateReason(route, itemKey ? itemAt(items, itemKey)?.name : null)

  return (
    <Box
      component="main"
      id={MAIN_ID}
      tabIndex={-1}
      aria-labelledby={headingId}
      sx={{ ...FILL, display: 'flex', alignItems: 'center', justifyContent: 'center', px: 2, py: { xs: 4, sm: 6 }, outline: 'none', [SHORT]: { py: 2 } }}
    >
      {/* the network animation behind the screen (a fixed canvas over the Backdrop; nothing in the layout here) */}
      <NetBackground />
      <Box sx={{ width: '100%', maxWidth: 440, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: { xs: 2.5, sm: 3 }, [SHORT]: { gap: 1.5 }, [WIDE_SHORT]: { maxWidth: 820, flexDirection: 'row', gap: 4 } }}>
        <Stack spacing={{ xs: 2.5, sm: 3 }} useFlexGap sx={{ alignItems: 'center', textAlign: 'center', [SHORT]: { gap: 1.5 }, [WIDE_SHORT]: { flex: 1 } }}>
          <Box
            component="img"
            src="/icons/icon.svg"
            alt=""
            sx={(t) => ({
              width: { xs: 64, sm: 76 },
              height: { xs: 64, sm: 76 },
              borderRadius: { xs: '16px', sm: '19px' },
              boxShadow: t.palette.mode === 'dark' ? '0 14px 36px -14px rgba(0, 0, 0, 0.7)' : '0 14px 32px -16px rgba(30, 16, 60, 0.4)',
              [SHORT]: { display: 'none' },
            })}
          />
          <Typography id={headingId} component="h1" variant="h2" sx={{ fontSize: { xs: '2.75rem', sm: '3.25rem' }, fontWeight: 800, [SHORT]: { fontSize: '2.25rem' } }}>
            TagiFi
          </Typography>
          <Typography sx={{ fontSize: { xs: '1.2rem', sm: '1.3rem' }, lineHeight: 1.4, maxWidth: 400, [SHORT]: { fontSize: '1.05rem' } }}>
            Tap an item’s chip to see that it is genuine, then pay the seller in front of you.
          </Typography>
        </Stack>
        <Stack spacing={{ xs: 2.5, sm: 3 }} useFlexGap sx={{ width: '100%', alignItems: 'center', textAlign: 'center', [SHORT]: { gap: 1 }, [WIDE_SHORT]: { flex: 1 } }}>
          <GlassCard padding="lg" label={reason ?? undefined} sx={{ width: '100%', textAlign: 'center' }}>
            <Stack spacing={1.25}>
              <PillButton emphasis="key" fullWidth loading={waiting === 'signup'} onClick={() => openAuth('signup', { onboard: true })}>
                Sign up
              </PillButton>
              <PillButton size="large" fullWidth loading={waiting === 'login'} onClick={() => openAuth('login', { onboard: true })} sx={{ minHeight: 48 }}>
                Log in
              </PillButton>
              <Typography variant="body2" color="text.secondary" role="status" sx={{ pt: 0.5 }}>
                {waiting ? 'Connecting to sign-in…' : 'With Google, email or a Solana wallet. New users get a wallet automatically.'}
              </Typography>
            </Stack>
          </GlassCard>
          <PillButton emphasis="quiet" startIcon={<AccountBalanceWalletIcon />} onClick={() => setVisible(true)}>
            Use a Solana wallet directly
          </PillButton>
          <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 360 }}>
            <LockOutlinedIcon aria-hidden sx={{ fontSize: 16, verticalAlign: '-3px', mr: 0.75 }} />
            {PAYMENT_LINE}
          </Typography>
        </Stack>
      </Box>
    </Box>
  )
}

/** After this long the splash says that sign-in is slow, so a long wait is not a blank screen. */
const SLOW_MS = 4000

/**
 * Shown while a session may be coming back (Privy or a remembered wallet has not answered yet), so a signed-in
 * visitor never sees the sign-up screen flash. After SLOW_MS it says that sign-in is still connecting; the app opens
 * anyway after PRIVY_READY_TIMEOUT_MS (auth/session.ts). No network background here: most visitors who see the splash
 * are signed in, and three.js (about 140 kB gzipped) would download next to Privy's own code on a slow connection;
 * the sign-up screen starts it if the session does not come back.
 */
export function AuthSplash() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const t = window.setTimeout(() => setSlow(true), SLOW_MS)
    return () => window.clearTimeout(t)
  }, [])
  return (
    <Box component="main" id={MAIN_ID} tabIndex={-1} aria-label="Loading TagiFi" sx={{ ...FILL, display: 'grid', placeItems: 'center', outline: 'none' }}>
      <Stack spacing={2} sx={{ alignItems: 'center', px: 2, textAlign: 'center' }}>
        {/* the spinner fades in only if loading takes a moment: a quick Privy start shows just the backdrop, no flicker.
            Only the spinner is busy: the status line below must still be announced. */}
        <Box
          aria-busy="true"
          sx={{
            '@keyframes tagifiSplashIn': { from: { opacity: 0 }, to: { opacity: 1 } },
            opacity: 0,
            animation: 'tagifiSplashIn 300ms ease 500ms forwards',
            '@media (prefers-reduced-motion: reduce)': { opacity: 1, animation: 'none' },
          }}
        >
          <CircularProgress aria-label="Loading TagiFi" />
        </Box>
        <Typography color="text.secondary" role="status" sx={{ minHeight: '1.5em' }}>
          {slow ? 'Still connecting to sign-in…' : ''}
        </Typography>
      </Stack>
    </Box>
  )
}
