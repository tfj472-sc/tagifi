import { useState } from 'react'
import { Alert, Box, CircularProgress, LinearProgress, Stack, Typography } from '@mui/material'
import CancelIcon from '@mui/icons-material/Cancel'
import EditIcon from '@mui/icons-material/Edit'
import NfcIcon from '@mui/icons-material/Nfc'
import QrCode2Icon from '@mui/icons-material/QrCode2'
import ReplayIcon from '@mui/icons-material/Replay'
import { mpesaEnabled, useHealth } from '../../hooks/useHealth'
import { useSimChips } from '../../hooks/useSimChips'
import { virtualChipOf } from '../../lib/chip'
import { fmtClock, useSaleClock } from '../../lib/clock'
import { shorten } from '../../lib/explorer'
import type { ItemView, SaleView } from '../../lib/model'
import { isDeliverySale, reopenPrices, saleWindowSecs, saleWindowWords, sellerHoldSecs } from '../../lib/sale'
import { payLabels } from '../buy/prices'
import { GlassCard, PillButton } from '../design'
import { ItemPhoto } from '../ItemPhoto'
import { VirtualChipQr } from '../qr/VirtualChipQr'

interface Props {
  item: ItemView
  sale: SaleView
  busy: string | null
  onCancel: () => void
  /** Reopen with the same terms (a fresh Sell tap restarts the window); wallet-only, without the KES price. */
  onReopen: () => void
  /** Change the price or the kind of sale (also "Add a USDC price" when nothing payable is left to reopen). */
  onEdit: () => void
}

/**
 * The seller's screen while a sale is armed: "Ready - ask the buyer to scan the chip", the price and a large
 * countdown, cancel and change. A virtual chip (simulator) can be shown as a QR code for the buyer's camera. After
 * the window: reopen with one more scan. The page watches the chain and switches to "Sold" when ownership moves
 * (useOwnerWatch), which also closes the QR code.
 */
export function PendingSale({ item, sale, busy, onCancel, onReopen, onEdit }: Props) {
  const { open, left, now } = useSaleClock(sale)
  const health = useHealth()
  const mpesaOn = mpesaEnabled(health)
  const { chips, enabled: simOn } = useSimChips()
  const [showQr, setShowQr] = useState(false)
  // after the window, complete_mpesa_sale is still accepted for MPESA_GRACE_SECS for a payment started inside it:
  // cancelling or changing the terms now would leave a buyer who paid without the item. Only while M-Pesa may be on
  // (health unknown counts): wallet-only, no M-Pesa payment can exist.
  const hold = sellerHoldSecs(sale, now * 1000, health?.mode.mpesa !== 'off')
  // what the buyer can pay: wallet-only, the USDC price alone ([] for a KES-only listing nobody can pay here)
  const prices = payLabels(sale, mpesaOn)
  const reopenable = !!reopenPrices(sale, mpesaOn)
  const delivery = isDeliverySale(sale)
  const words = saleWindowWords(sale)
  const total = saleWindowSecs(sale)
  const warn = open && left <= 60
  const itemStr = item.address.toBase58()
  // a simulator chip this browser knows: the buyer can scan its QR code instead of tapping a sticker
  const chip = simOn && open && !delivery ? virtualChipOf(chips, item.chipHash) : undefined
  const qrShown = showQr && !!chip

  return (
    <GlassCard raised padding="lg" tone={open ? (warn ? 'warning' : 'secondary') : undefined} sx={{ textAlign: 'center', borderWidth: open ? 2 : 1 }}>
      <Stack spacing={2.5} sx={{ alignItems: 'center' }}>
        {!qrShown && (
          <Box sx={{ width: 96, borderRadius: '16px', overflow: 'hidden', flexShrink: 0 }}>
            <ItemPhoto item={itemStr} category={item.category} name={item.name} iconSize={36} eager />
          </Box>
        )}
        {open ? (
          <>
            {!qrShown && (
              <Box
                aria-hidden
                sx={{
                  width: 72,
                  height: 72,
                  borderRadius: '50%',
                  display: 'grid',
                  placeItems: 'center',
                  bgcolor: 'secondary.main',
                  color: 'secondary.contrastText',
                  animation: 'tagifiPulse 1.6s ease-out infinite',
                  '@keyframes tagifiPulse': {
                    '0%': { boxShadow: '0 0 0 0 rgba(20, 241, 149, 0.55)' },
                    '100%': { boxShadow: '0 0 0 22px rgba(20, 241, 149, 0)' },
                  },
                  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
                }}
              >
                <NfcIcon sx={{ fontSize: 40 }} />
              </Box>
            )}
            <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 26, sm: 34 }, lineHeight: 1.15 }}>
              {delivery ? 'Ready for delivery' : qrShown ? 'Ready - ask the buyer to scan the code' : 'Ready - ask the buyer to scan the chip'}
            </Typography>
            {!qrShown && (
              <Typography color="text.secondary" sx={{ maxWidth: 520 }}>
                {delivery ? (
                  <>
                    Reserved for {sale.reservedBuyer ? shorten(sale.reservedBuyer.toBase58()) : 'the buyer'}. Give the item to the courier: the buyer scans the
                    chip and pays at the door, and only then does the courier hand it over.
                  </>
                ) : (
                  <>
                    The buyer holds their phone to the chip of <b>{item.name}</b> and pays {mpesaOn ? 'with M-Pesa or USDC from a wallet' : 'in USDC from their wallet'}.
                    Keep the item until you see &ldquo;Sold&rdquo;.
                  </>
                )}
              </Typography>
            )}
            {chip && qrShown && (
              <VirtualChipQr
                key={`${chip.uid}:${itemStr}`}
                uid={chip.uid}
                item={itemStr}
                title={prices[0] ? `${item.name} · ${prices[0]}` : item.name}
                onClose={() => setShowQr(false)}
              />
            )}
          </>
        ) : hold > 0 ? (
          <>
            <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 26, sm: 34 } }}>
              Checking for a late M-Pesa payment
            </Typography>
            <Typography color="text.secondary" sx={{ maxWidth: 520 }}>
              An M-Pesa payment started before the window closed can still complete for{' '}
              <Box component="span" role="timer" aria-label="Time left for a late M-Pesa payment" sx={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{fmtClock(hold)}</Box>.
              Keep the item and do not cancel yet.
            </Typography>
            <Stack direction="row" spacing={1} sx={{ justifyContent: 'center', alignItems: 'center' }}>
              <CircularProgress size={14} />
              <Typography variant="body2" color="text.secondary">Waiting for the payment…</Typography>
            </Stack>
          </>
        ) : (
          <>
            <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 26, sm: 34 } }}>
              The payment window has closed
            </Typography>
            <Typography color="text.secondary">
              Nobody paid within {words.long}.{reopenable && ` Scan the chip once more to give the buyer another ${words.long}.`}
            </Typography>
          </>
        )}

        {prices.length ? (
          <Box>
            <Typography variant="h3" component="p" sx={{ fontWeight: 900, fontSize: { xs: 34, sm: 44 }, lineHeight: 1.1 }}>{prices[0]}</Typography>
            {prices[1] && <Typography color="text.secondary">or {prices[1]}</Typography>}
          </Box>
        ) : (
          <Alert severity="warning" sx={{ textAlign: 'left' }}>
            This listing has no USDC price, so nobody can pay for it here. {open ? 'Change the price to add one.' : 'Add a USDC price to sell it.'}
          </Alert>
        )}

        {open && (
          <Box sx={{ width: '100%', maxWidth: 420 }}>
            <Typography role="timer" aria-label="Time left to pay" sx={{ fontWeight: 900, fontSize: { xs: 44, sm: 56 }, lineHeight: 1, fontVariantNumeric: 'tabular-nums', color: warn ? 'warning.main' : 'text.primary' }}>
              {fmtClock(left)}
            </Typography>
            <LinearProgress variant="determinate" color={warn ? 'warning' : 'secondary'} value={Math.min(100, (left / total) * 100)} sx={{ height: 6, borderRadius: 3, mt: 1.5 }} />
            <Stack direction="row" spacing={1} sx={{ justifyContent: 'center', alignItems: 'center', mt: 1.5 }}>
              <CircularProgress size={14} />
              <Typography variant="body2" color="text.secondary">Waiting for the payment…</Typography>
            </Stack>
          </Box>
        )}

        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ width: '100%', justifyContent: 'center', flexWrap: 'wrap' }}>
          {chip && !qrShown && (
            <PillButton emphasis="key" startIcon={<QrCode2Icon />} onClick={() => setShowQr(true)}>
              Show QR for the buyer
            </PillButton>
          )}
          {!open &&
            (reopenable ? (
              <PillButton emphasis="key" startIcon={busy === 'reopen' ? <CircularProgress size={18} color="inherit" /> : <ReplayIcon />} disabled={!!busy} onClick={onReopen}>
                Reopen for {words.short} (scan the chip)
              </PillButton>
            ) : (
              <PillButton emphasis="key" startIcon={<EditIcon />} disabled={!!busy || hold > 0} onClick={onEdit}>
                Add a USDC price
              </PillButton>
            ))}
          <PillButton color="error" startIcon={busy === 'cancel' ? <CircularProgress size={18} color="inherit" /> : <CancelIcon />} disabled={!!busy || hold > 0} onClick={onCancel}>
            Cancel sale
          </PillButton>
          <PillButton emphasis="quiet" startIcon={<EditIcon />} disabled={!!busy || hold > 0} onClick={onEdit}>
            Change price or type
          </PillButton>
        </Stack>
        {chip && !qrShown && (
          <Typography variant="body2" color="text.secondary">
            This item has a virtual chip (demo): the buyer can scan a QR code on your screen instead.
          </Typography>
        )}
        {!open && delivery && <Alert severity="info" sx={{ textAlign: 'left' }}>A delivery order needs the sale armed while the courier is on the way: reopen it before the courier reaches the buyer.</Alert>}
      </Stack>
    </GlassCard>
  )
}
