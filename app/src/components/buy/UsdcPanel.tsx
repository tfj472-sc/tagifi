import { Box, CircularProgress, IconButton, Link, Stack, Tooltip, Typography } from '@mui/material'
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import LocalGasStationIcon from '@mui/icons-material/LocalGasStation'
import OpenInNewIcon from '@mui/icons-material/OpenInNew'
import RefreshIcon from '@mui/icons-material/Refresh'
import { useWallet } from '@solana/wallet-adapter-react'
import { LAMPORTS_PER_SOL } from '@solana/web3.js'
import { useData } from '../../hooks/useData'
import { useRentPerByte } from '../../hooks/useFeeGuard'
import { useNotify } from '../../hooks/useNotify'
import { USDC_FAUCET_URL } from '../../lib/errors'
import { cluster, shorten } from '../../lib/explorer'
import { actionCost } from '../../lib/feeGuard'
import { fmtUsdc } from '../../lib/format'
import type { SaleView } from '../../lib/model'
import { GlassCard, MetaList, MetaRow, PillButton } from '../design'
import type { WalletFunds } from './useUsdcBalance'
import { NEW_TAB } from './links'

/** Circle's devnet USDC: the mint faucet.circle.com sends (Solana Devnet). Another configured mint is a local test token. */
const CIRCLE_DEVNET_USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'

interface Props {
  sale: SaleView
  /** The buyer's USDC and SOL (useWalletFunds, read by the buy flow, which also needs to know when USDC is short). */
  funds: WalletFunds
  /** Another step (a tap, a signature) is running. */
  working: boolean
  /** The chip tap is done (or the Check tap is usable): paying is the next step, so it is the key action. */
  ready?: boolean
  /** Whether the server tops up SOL for fees (health mode.sponsor). */
  sponsor?: boolean
  onPay: () => void
}

/**
 * USDC, wallet to wallet: one atomic transaction pays the seller and moves ownership. The shown price is exactly what
 * it moves. Shows the buyer's USDC (for the configured mint) and SOL for fees; when the USDC is short, the way to
 * get devnet USDC (Circle's faucet, the wallet address to paste) becomes the key action.
 */
export function UsdcPanel({ sale, funds, working, ready = true, sponsor, onPay }: Props) {
  const { publicKey } = useWallet()
  const { config } = useData()
  const notify = useNotify()
  const mint = config?.usdcMint ?? null
  const short = funds.usdc !== null && funds.usdc < sale.priceUsdc
  const missing = short && funds.usdc !== null ? sale.priceUsdc - funds.usdc : 0n
  const rentPerByte = useRentPerByte()
  // a purchase's need at the cluster's rent rate (the seller's USDC account counted, in case it is missing)
  const solNeed = actionCost('usdc', rentPerByte).lamports
  const lowSol = funds.lamports !== null && funds.lamports < solNeed
  const testMint = !!mint && mint.toBase58() !== CIRCLE_DEVNET_USDC
  const address = publicKey?.toBase58() ?? ''

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address)
      notify('Wallet address copied', 'success')
    } catch {
      notify(`Copy failed. Your address: ${address}`, 'warning')
    }
  }

  const solNote =
    funds.lamports === null
      ? '…'
      : !lowSol
        ? 'Ready'
        : cluster === 'localnet'
          ? 'Test SOL is added when you pay'
          : sponsor
            ? 'TagiFi sends 0.02 SOL once when you pay'
            : `Needs about ${(solNeed / LAMPORTS_PER_SOL).toFixed(3)} SOL`

  return (
    <Stack spacing={2}>
      <MetaList spacing={1.25}>
        <MetaRow
          icon={<AccountBalanceWalletIcon />}
          label={address ? `Your USDC · ${shorten(address)}` : 'Your USDC'}
          value={
            funds.usdc === null ? (
              funds.failed ? 'Could not read your balance' : <CircularProgress size={14} aria-label="Reading your USDC balance" />
            ) : (
              <Box component="span" sx={{ color: short ? 'warning.main' : undefined }}>
                {fmtUsdc(funds.usdc)} USDC{short ? ` · ${fmtUsdc(missing)} short` : ''}
              </Box>
            )
          }
          action={
            <Tooltip title="Check again">
              <span>
                <IconButton size="small" aria-label="Check your USDC balance again" onClick={funds.refresh} disabled={!publicKey || !mint}>
                  <RefreshIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          }
        />
        <MetaRow icon={<LocalGasStationIcon />} label="SOL for network fees" value={solNote} />
      </MetaList>

      {short && (
        <GlassCard tone="warning" padding="sm" role="status">
          <Stack spacing={1.25}>
            <Typography sx={{ fontWeight: 600 }}>You need {fmtUsdc(missing)} more USDC to pay.</Typography>
            <PillButton emphasis="key" href={USDC_FAUCET_URL} {...NEW_TAB} endIcon={<OpenInNewIcon />} fullWidth>
              Get devnet USDC
            </PillButton>
            <Typography variant="body2" color="text.secondary">
              Pick Solana Devnet and paste your wallet address. Your balance updates here when you come back.
            </Typography>
            <PillButton startIcon={<ContentCopyIcon />} onClick={() => void copy()} disabled={!address} sx={{ alignSelf: 'flex-start' }}>
              Copy my address
            </PillButton>
            {testMint && (
              <Typography variant="caption" color="text.secondary">
                This network uses its own test USDC (mint {shorten(mint!.toBase58())}), which the Circle faucet does not send.
              </Typography>
            )}
          </Stack>
        </GlassCard>
      )}

      {/* a short balance from a failed (stale) read does not block paying: the program refuses an underfunded payment */}
      <PillButton emphasis={short || !ready ? 'normal' : 'key'} fullWidth disabled={working || (short && !funds.failed)} onClick={onPay}>
        Pay {fmtUsdc(sale.priceUsdc)} USDC
      </PillButton>
      <Typography variant="body2" color="text.secondary">
        USDC goes straight to the seller and ownership moves to you in the same transaction.
        {lowSol && cluster !== 'localnet' && !sponsor && (
          <>
            {' '}Get devnet SOL for fees at{' '}
            <Link href="https://faucet.solana.com" target="_blank" rel="noopener noreferrer">faucet.solana.com</Link>.
          </>
        )}
      </Typography>
    </Stack>
  )
}
