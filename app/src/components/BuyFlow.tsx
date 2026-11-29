import { useEffect, useRef, useState } from 'react'
import { Alert, Box, CircularProgress, Stack, Typography } from '@mui/material'
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import PhoneAndroidIcon from '@mui/icons-material/PhoneAndroid'
import { useWallet } from '@solana/wallet-adapter-react'
import { useWalletModal } from '@solana/wallet-adapter-react-ui'
import { privyEnabled } from '../auth/privyConfig'
import { localPhone, useSession } from '../auth/session'
import { useActions } from '../hooks/useActions'
import { useBuyerTap } from '../hooks/useBuyerTap'
import { useData } from '../hooks/useData'
import { useEnsureFees, useFeeNote } from '../hooks/useFeeGuard'
import { mpesaEnabled, useHealth } from '../hooks/useHealth'
import { useMpesaCheckout } from '../hooks/useMpesaCheckout'
import { go, sellHref } from '../hooks/useRoute'
import { useRunner } from '../hooks/useRunner'
import type { TapResult } from '../lib/api'
import { useSaleClock } from '../lib/clock'
import { NeedProfileError } from '../lib/errors'
import { actionCost } from '../lib/feeGuard'
import { fmtKes, fmtUsdc } from '../lib/format'
import type { ItemView, SaleView } from '../lib/model'
import { freshPaymentAttestation } from '../lib/mpesaCheckout'
import type { MpesaPaid } from '../lib/mpesaCheckout'
import { SALE_WINDOW, buyerAllowed, isDeliverySale, mpesaGraceSecondsLeft, saleWindowSecs } from '../lib/sale'
import { TxLink } from './AddrLink'
import { InlineAuthButtons } from './AuthButtons'
import { PillButton, SectionHeader } from './design'
import { OptionCard } from './OptionCard'
import { MpesaPanel } from './buy/MpesaPanel'
import { payLabels } from './buy/prices'
import { QuickProfile } from './buy/QuickProfile'
import { SaleTimerHeader } from './buy/SaleTimerHeader'
import { TapStep } from './buy/TapStep'
import { UsdcPanel } from './buy/UsdcPanel'
import { useWalletFunds } from './buy/useUsdcBalance'
import { TapDialog } from './TapDialog'

export type PayMethod = 'mpesa' | 'usdc'

interface Props {
  item: ItemView
  sale: SaleView
  /** The Check tap that opened this page (#/t). Its URL is turned into the Buy tap once, shortly after the check, so the buyer does not have to tap again. */
  checkTap?: { query: string; at: number }
  /** Runs once ownership has moved to the buyer (an order page reports it to the API). */
  onPurchased?: (method: PayMethod, signature: string) => void | Promise<void>
  /** Hide the "view my items" buttons after the purchase (the page shows its own next step). */
  embedded?: boolean
  /** The page already shows the price above the buy flow. */
  hidePrice?: boolean
  /**
   * An M-Pesa checkout already started for this sale (an order knows it): waited for from the first render, so a
   * reload or a remount still sends complete_mpesa_sale once M-Pesa confirms (with a fresh Buy tap if none is held).
   */
  resumeCheckoutId?: string
}

/**
 * The whole buyer side of a listing, in person or at the door: the payment window, the chip tap (proof the item is in
 * front of the buyer), then the payment. Wallet-only (the default, /api/health mode.mpesa 'off'): USDC from the
 * buyer's wallet, one transaction, with the balance and the way to get devnet USDC. With M-Pesa on: M-Pesa first (STK
 * push, then complete_mpesa_sale sent by itself as soon as the payment is confirmed) or the wallet. A new wallet first
 * gets SOL for its fees and the purchase's records (hooks/useFeeGuard.ts), checked here before the tap so that a missing
 * profile shows the short profile form; useSendTx checks again when the purchase is sent, which then finds the SOL and
 * does not top up twice. Used by the tap page (#/t), the item page, the order page and #/buy.
 *
 * The parts: the window clock (lib/clock.ts, lib/sale.ts), the Buy tap (hooks/useBuyerTap.ts), the M-Pesa payment
 * (hooks/useMpesaCheckout.ts, lib/mpesaCheckout.ts) and the panels in components/buy/.
 */
export function BuyFlow({ item, sale, checkTap, onPurchased, embedded, hidePrice, resumeCheckoutId }: Props) {
  const { publicKey } = useWallet()
  const { setVisible } = useWalletModal()
  const session = useSession()
  const act = useActions()
  const { busy, tx, run } = useRunner()
  const { open, left, now } = useSaleClock(sale)
  const health = useHealth()
  const ensureFees = useEnsureFees()
  // shown in the M-Pesa steps and the working line below while this flow works (the app-wide notice stays hidden)
  const feeNote = useFeeNote({ inline: !!busy })
  const mpesa = useMpesaCheckout(resumeCheckoutId)
  const [phoneTyped, setPhone] = useState<string | null>(null)
  const phone = phoneTyped ?? localPhone(session.account?.phone)
  const [choice, setChoice] = useState<PayMethod | null>(null)
  const [done, setDone] = useState<{ method: PayMethod; signature: string } | null>(null)
  const [resume, setResume] = useState<null | (() => void)>(null)
  const itemKey = item.address
  const itemStr = itemKey.toBase58()
  const buyer = useBuyerTap({ wallet: publicKey?.toBase58(), item: itemStr, checkTap })

  const mp = mpesa.state
  const mpActive = mpesa.active
  const graceLeft = mpesaGraceSecondsLeft(sale, now * 1000)
  // M-Pesa only when the server has it on (a payment already under way is still followed to its end)
  const mpesaOn = mpesaEnabled(health)
  const hasKes = mpesaOn && sale.priceKes > 0n
  const hasUsdc = sale.priceUsdc > 0n
  const method: PayMethod = mpActive ? 'mpesa' : choice ?? (hasKes ? 'mpesa' : 'usdc')
  // the buyer's USDC (and SOL), read while the USDC panel can show: short of USDC, getting some is the next step
  const { config } = useData()
  const funds = useWalletFunds(hasUsdc && method === 'usdc' && open && !mpActive ? publicKey : null, config?.usdcMint ?? null, 12_000)
  const usdcShort = funds.usdc !== null && funds.usdc < sale.priceUsdc

  const purchased = (m: PayMethod, signature: string) => {
    setDone({ method: m, signature })
    void onPurchased?.(m, signature)
  }

  const wallet = publicKey?.toBase58() ?? ''
  const checkUsable = buyer.checkUsableAt(now * 1000)

  /**
   * SOL for the purchase first (a new wallet): `m` picks the transaction it pays for (buy_with_usdc, or
   * complete_mpesa_sale after an M-Pesa payment); without a profile for the free top-up, the short profile form, then
   * `next`.
   */
  const prepared = (m: PayMethod, next: () => void) =>
    void run('prep', async () => {
      try {
        await ensureFees((rentPerByte) => actionCost(m, rentPerByte))
      } catch (e) {
        if (e instanceof NeedProfileError) {
          setResume(() => () => prepared(m, next))
          return false
        }
        throw e
      }
      return true
    }).then((ok) => ok && next())

  // The price shown here is the one the program must see: a listing changed in the meantime fails with PriceMismatch.
  const payUsdc = (t: TapResult) => void tx('usdc', () => act.buyWithUsdc(itemKey, t, sale.priceUsdc), 'Purchase complete.').then((s) => s && purchased('usdc', s))
  const finishMpesa = (t: TapResult, paid: MpesaPaid) =>
    void tx('mpesa-done', async () => act.completeMpesaSale(itemKey, t, await freshPaymentAttestation(paid.id, paid.att)), 'Purchase complete.').then(
      (s) => s && purchased('mpesa', s),
    )
  // The server only sends a payment prompt for an item this wallet has just tapped.
  const stk = (t: TapResult) =>
    void run('stk', () => mpesa.start({ sale: sale.address.toBase58(), buyer: wallet, phone, amountKes: Number(sale.priceKes), tap: t.attestation }))
  const complete = (paid: MpesaPaid) => {
    if (!open && mpesaGraceSecondsLeft(sale) <= 0) return
    prepared('mpesa', () => void buyer.withTap((t) => finishMpesa(t, paid)))
  }

  // complete_mpesa_sale goes out by itself as soon as M-Pesa confirms (once per payment; a failure leaves the button),
  // once the wallet is there (a resumed payment can be confirmed before the wallet reconnects after a reload)
  const completeRef = useRef<(paid: MpesaPaid) => void>(() => {})
  useEffect(() => {
    completeRef.current = complete
  })
  const autoFor = useRef<string | null>(null)
  const hasWallet = !!publicKey
  useEffect(() => {
    if (mp.phase !== 'paid' || autoFor.current === mp.id || !hasWallet) return
    autoFor.current = mp.id
    completeRef.current(mp)
  }, [mp, hasWallet])

  const own = !!publicKey && sale.seller.equals(publicKey)
  const delivery = isDeliverySale(sale)
  const closedTitle = own || mpActive ? 'Payment window closed' : 'Payment window closed - ask the seller to reopen'
  const header = <SaleTimerHeader open={open} left={left} windowSecs={saleWindowSecs(sale)} closedTitle={closedTitle} prices={hidePrice ? [] : payLabels(sale, mpesaOn)} />

  if (done)
    return (
      <Stack spacing={2} sx={{ alignItems: 'flex-start' }} role="status">
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
          <CheckCircleIcon color="success" sx={{ fontSize: 48 }} />
          <Box>
            <Typography variant="h5" component="h2" sx={{ fontWeight: 900 }}>The item is yours</Typography>
            <Typography color="text.secondary">
              Paid {done.method === 'mpesa' ? `${fmtKes(sale.priceKes)} with M-Pesa` : `${fmtUsdc(sale.priceUsdc)} USDC`}. Ownership moved to your wallet on Solana.
            </Typography>
          </Box>
        </Stack>
        <Typography variant="body2" color="text.secondary">Transaction: <TxLink signature={done.signature} /></Typography>
        {!embedded && (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignSelf: 'stretch' }}>
            <PillButton emphasis="key" onClick={() => go('items')}>View my items</PillButton>
            <PillButton onClick={() => go('scan')}>Scan another chip</PillButton>
          </Stack>
        )}
      </Stack>
    )

  if (!publicKey)
    return (
      <Stack spacing={2}>
        {header}
        {open && (privyEnabled ? (
          session.authenticated ? (
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <CircularProgress size={18} />
              <Typography color="text.secondary">Preparing your wallet…</Typography>
            </Stack>
          ) : (
            <>
              <Typography sx={{ fontWeight: 800 }}>Sign up or log in to buy</Typography>
              <InlineAuthButtons signupLabel="Sign up to buy" />
              <Typography variant="body2" color="text.secondary">
                It takes a minute: Google or email, and TagiFi creates your wallet. The item then moves to it
                {mpesaOn ? ', also when you pay with M-Pesa' : ' when you pay in USDC'}.
              </Typography>
              <PillButton emphasis="quiet" size="small" startIcon={<AccountBalanceWalletIcon />} onClick={() => setVisible(true)} sx={{ alignSelf: 'flex-start', mt: -1 }}>
                Use a wallet instead
              </PillButton>
            </>
          )
        ) : (
          <>
            <PillButton emphasis="key" startIcon={<AccountBalanceWalletIcon />} onClick={() => setVisible(true)}>
              Connect a wallet to pay
            </PillButton>
            <Typography variant="body2" color="text.secondary">
              {mpesaOn ? 'The wallet becomes the new owner, also when you pay with M-Pesa.' : 'You pay in USDC from this wallet, and it becomes the new owner.'}
            </Typography>
          </>
        ))}
      </Stack>
    )

  if (own)
    return (
      <Stack spacing={2}>
        {header}
        <Alert severity="info">
          This is your listing. The buyer scans the chip with their phone and pays{open ? '' : ` - reopen the sale to give them another ${SALE_WINDOW.long}`}.
        </Alert>
        <PillButton emphasis="key" href={sellHref(itemStr)}>Open the sale screen</PillButton>
      </Stack>
    )

  if (!buyerAllowed(sale, publicKey))
    return (
      <Stack spacing={2}>
        {header}
        <Alert severity="warning">
          {delivery ? 'This item is on its way to the buyer of a delivery order: only that buyer can pay for it.' : 'This sale is reserved for another buyer.'}
        </Alert>
      </Stack>
    )

  const working = !!busy || buyer.converting
  const ready = !!buyer.tap || checkUsable
  const sending = busy === 'stk' || (busy === 'prep' && method === 'mpesa' && !mpActive) || (buyer.converting && method === 'mpesa' && !mpActive)
  const completing = busy === 'mpesa-done' || (mp.phase === 'paid' && (busy === 'prep' || buyer.converting))

  return (
    <Stack spacing={2}>
      {header}

      {(open || mpActive) && (
        <>
          {/* step 1: the tap */}
          <TapStep tap={buyer.tap} checkUsable={checkUsable} working={working} locked={mpActive || sending} quiet={usdcShort && method === 'usdc'} onTap={() => buyer.needTap(null)} />

          {resume ? (
            <QuickProfile
              phone={phone}
              onCancel={() => setResume(null)}
              onSaved={() => {
                const again = resume
                setResume(null)
                again()
              }}
            />
          ) : (
            /* step 2: how to pay */
            <Stack spacing={2} sx={{ opacity: ready || mpActive || (usdcShort && method === 'usdc') ? 1 : 0.6 }}>
              {!hasKes && hasUsdc && open && !mpActive && <SectionHeader variant="label" title="Pay with USDC from your wallet" sx={{ mb: 0 }} />}
              {hasKes && hasUsdc && open && !mpActive && !sending && (
                <Stack direction="row" spacing={1} role="radiogroup" aria-label="How to pay">
                  <OptionCard selected={method === 'mpesa'} onClick={() => setChoice('mpesa')} icon={<PhoneAndroidIcon />} title="Pay with M-Pesa" sub={fmtKes(sale.priceKes)} />
                  <OptionCard selected={method === 'usdc'} onClick={() => setChoice('usdc')} icon={<AccountBalanceWalletIcon />} title="Pay with wallet" sub={`${fmtUsdc(sale.priceUsdc)} USDC`} />
                </Stack>
              )}
              {(hasKes || mpActive) && method === 'mpesa' && (
                <MpesaPanel
                  sale={sale}
                  open={open}
                  mp={mp}
                  mock={health?.mode.mpesa === 'mock'}
                  phone={phone}
                  onPhone={setPhone}
                  working={working}
                  sending={sending}
                  completing={completing}
                  note={feeNote}
                  graceLeft={graceLeft}
                  onPay={() => prepared('mpesa', () => void buyer.withTap(stk))}
                  onComplete={complete}
                />
              )}
              {hasUsdc && method === 'usdc' && open && !mpActive && (
                <UsdcPanel sale={sale} funds={funds} working={working} ready={ready} sponsor={!!health?.mode.sponsor} onPay={() => prepared('usdc', () => void buyer.withTap(payUsdc))} />
              )}
              {!hasKes && !hasUsdc && (
                <Alert severity="warning">
                  {mpesaOn || sale.priceKes === 0n ? 'This listing has no price.' : 'This listing has no USDC price yet, and payments here are in USDC only. Ask the seller to add one.'}
                </Alert>
              )}
            </Stack>
          )}
          {working && !sending && !completing && (
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <CircularProgress size={16} />
              <Typography color="text.secondary" variant="body2">{feeNote ?? `Working… (${friendlyBusy(buyer.converting ? 'tap' : busy ?? '')})`}</Typography>
            </Stack>
          )}
        </>
      )}

      <TapDialog {...buyer.dialog} title="Scan the chip to pay" action="Buy" actor={wallet} item={itemStr} />
    </Stack>
  )
}

const friendlyBusy = (k: string) =>
  ({ tap: 'checking your tap', prep: 'getting your wallet ready', usdc: 'wallet payment', stk: 'sending M-Pesa request', 'mpesa-done': 'moving ownership' })[k] ?? k
