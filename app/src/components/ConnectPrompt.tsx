import { Button, Stack, Typography } from '@mui/material'
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet'
import { useWalletModal } from '@solana/wallet-adapter-react-ui'
import { privyEnabled } from '../auth/privyConfig'
import { useSession } from '../auth/session'
import { InlineAuthButtons } from './AuthButtons'
import { GlassCard, PillButton } from './design'

/**
 * Shown where a page needs a signed-in wallet. With accounts: "Sign up" / "Log in" (Privy creates a wallet for users
 * without one), plus a plain wallet link. Without: "Connect a wallet".
 */
export function ConnectPrompt({ what = 'use this feature' }: { what?: string }) {
  const { setVisible } = useWalletModal()
  const session = useSession()
  if (!privyEnabled)
    return (
      <GlassCard padding="lg">
        <Stack spacing={2}>
          <Typography>Connect a wallet to {what}.</Typography>
          <PillButton emphasis="key" startIcon={<AccountBalanceWalletIcon />} onClick={() => setVisible(true)} sx={{ alignSelf: { sm: 'flex-start' } }}>
            Connect a wallet
          </PillButton>
        </Stack>
      </GlassCard>
    )
  return (
    <GlassCard padding="lg">
      <Stack spacing={2}>
        <Typography>
          {session.authenticated ? `Preparing your wallet to ${what}…` : `Sign up or log in to ${what}. New users get a wallet automatically.`}
        </Typography>
        {!session.authenticated && (
          <>
            <InlineAuthButtons />
            <Typography variant="body2" color="text.secondary">
              Have a Solana wallet?{' '}
              <Button size="small" startIcon={<AccountBalanceWalletIcon />} onClick={() => setVisible(true)} sx={{ verticalAlign: 'baseline' }}>
                Use it directly
              </Button>
            </Typography>
          </>
        )}
      </Stack>
    </GlassCard>
  )
}
