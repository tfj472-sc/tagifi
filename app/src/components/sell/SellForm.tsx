import { useMemo, useState } from 'react'
import { Alert, Box, CircularProgress, Collapse, FormControlLabel, InputAdornment, Radio, Stack, Switch, TextField, Typography } from '@mui/material'
import HandshakeIcon from '@mui/icons-material/Handshake'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import NfcIcon from '@mui/icons-material/Nfc'
import { PublicKey } from '@solana/web3.js'
import { useSession } from '../../auth/session'
import { useMpesaEnabled } from '../../hooks/useHealth'
import { useMyOrders } from '../../hooks/useOrders'
import type { OrderView } from '../../lib/api'
import { shorten } from '../../lib/explorer'
import { parseUsdc } from '../../lib/format'
import { kesInput, usdcInput } from '../../lib/listing'
import type { ItemView, SaleView } from '../../lib/model'
import { orderPriceFor } from '../../lib/orderView'
import { DELIVERY_WINDOW, SALE_WINDOW, SALE_WINDOWS, isDeliverySale } from '../../lib/sale'
import type { SaleWindowKind } from '../../lib/sale'
import { payText } from '../buy/prices'
import { PillButton } from '../design'
import { OptionCard } from '../OptionCard'

/** What the seller chose; the page then asks for the Sell tap and sends list_for_sale. */
export interface SellTerms {
  kind: SaleWindowKind
  windowSecs: number
  priceKes: bigint
  priceUsdc: bigint
  reservedBuyer: PublicKey | null
  /** The marketplace order this delivery listing arms (the API then moves it to "armed"). */
  order: OrderView | null
}

interface Props {
  item: ItemView
  /** The item's listing, when the seller changes its terms (relist). */
  sale?: SaleView
  /** Preselect this order (#/sell?order=). */
  presetOrderId?: string | null
  /** The seller already holds a fresh Sell tap of this item (they picked it by scanning). */
  tapHeld: boolean
  busy: boolean
  onSubmit: (t: SellTerms) => void
  onBack: () => void
  me: PublicKey
}

const parseKey = (s: string): PublicKey | null => {
  try {
    return new PublicKey(s.trim())
  } catch {
    return null
  }
}

/**
 * How to sell one item: "Sell to someone here" (the in-person window, anyone who scans may pay) or "Delivery order"
 * (the delivery window, reserved for the buyer of a marketplace order, paid on handover), then the price: in USDC
 * (wallet to wallet) while M-Pesa is off on the server (/api/health mode.mpesa, the default), else in KES (M-Pesa)
 * and, optionally, USDC.
 */
export function SellForm({ item, sale, presetOrderId, tapHeld, busy, onSubmit, onBack, me }: Props) {
  const session = useSession()
  // wallet-only payments (the default): a KES price could not be paid, so only USDC is asked for
  const mpesaOn = useMpesaEnabled()
  const { orders: allOrders, loading: ordersLoading } = useMyOrders('seller')
  const itemStr = item.address.toBase58()
  const orders = useMemo(() => allOrders.filter((o) => o.item === itemStr && o.state === 'created'), [allOrders, itemStr])
  const [kind, setKind] = useState<SaleWindowKind>(() => (presetOrderId || (sale && isDeliverySale(sale)) ? 'delivery' : 'inPerson'))
  const [orderId, setOrderId] = useState<string | null>(presetOrderId ?? null)
  const [buyerText, setBuyerText] = useState(() => (sale?.reservedBuyer ? sale.reservedBuyer.toBase58() : ''))
  const [kes, setKes] = useState(() => (sale ? kesInput(sale.priceKes) : ''))
  const [usd, setUsd] = useState(() => (sale ? usdcInput(sale.priceUsdc) : ''))
  const [withUsdc, setWithUsdc] = useState(() => !!sale && sale.priceUsdc > 0n)
  const [err, setErr] = useState<string | null>(null)

  const order = kind === 'delivery' ? orders.find((o) => o.id === orderId) ?? null : null
  const manualBuyer = parseKey(buyerText)
  const buyerKey = order ? parseKey(order.buyer) : manualBuyer

  const submit = () => {
    setErr(null)
    try {
      let priceKes: bigint
      let priceUsdc: bigint
      if (order) {
        // the API arms the order only at the ordered price
        priceKes = BigInt(order.priceKes)
        priceUsdc = BigInt(order.priceUsdc)
      } else if (mpesaOn) {
        priceKes = kes ? BigInt(kes) : 0n
        priceUsdc = withUsdc && usd.trim() ? parseUsdc(usd) : 0n
      } else {
        priceKes = 0n
        priceUsdc = usd.trim() ? parseUsdc(usd) : 0n
      }
      if (priceKes === 0n && priceUsdc === 0n) throw new Error(mpesaOn ? 'Enter a price in KES (or in USDC)' : 'Enter a price in USDC')
      let reservedBuyer: PublicKey | null = null
      if (kind === 'delivery') {
        if (!buyerKey) throw new Error(orders.length ? 'Choose the order this delivery is for' : 'Enter the buyer’s wallet address')
        if (buyerKey.equals(me)) throw new Error('The buyer cannot be your own wallet')
        reservedBuyer = buyerKey
      }
      onSubmit({ kind, windowSecs: SALE_WINDOWS[kind].secs, priceKes, priceUsdc, reservedBuyer, order })
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <Stack spacing={2.5} component="form" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <Box>
        <Typography variant="overline" color="text.secondary">How are you selling it?</Typography>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} role="radiogroup" aria-label="Kind of sale" sx={{ mt: 0.5 }}>
          <OptionCard
            selected={kind === 'inPerson'}
            onClick={() => setKind('inPerson')}
            icon={<HandshakeIcon />}
            title={`Sell to someone here (${SALE_WINDOW.short})`}
            sub={`The buyer is with you: they scan the chip and pay within ${SALE_WINDOW.long}.`}
          />
          <OptionCard
            selected={kind === 'delivery'}
            onClick={() => setKind('delivery')}
            icon={<LocalShippingIcon />}
            title={`Delivery order (${DELIVERY_WINDOW.short})`}
            sub="For a marketplace order: reserved for that buyer, paid at the door before the courier hands it over."
          />
        </Stack>
      </Box>

      <Collapse in={kind === 'delivery'} unmountOnExit>
        <Stack spacing={1.5}>
          <Typography variant="overline" color="text.secondary">Which order?</Typography>
          {!session.authenticated ? (
            <Alert severity="info">Log in to see the delivery orders for this item, or enter the buyer’s wallet below.</Alert>
          ) : ordersLoading ? (
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}><CircularProgress size={16} /><Typography color="text.secondary">Loading your orders…</Typography></Stack>
          ) : orders.length ? (
            <Stack spacing={1} role="radiogroup" aria-label="Order">
              {orders.map((o) => (
                <FormControlLabel
                  key={o.id}
                  control={<Radio checked={orderId === o.id} onChange={() => setOrderId(o.id)} />}
                  label={
                    <Box sx={{ py: 0.5 }}>
                      <Typography sx={{ fontWeight: 700 }}>{o.buyerName ?? shorten(o.buyer)} · {orderPriceFor(o, mpesaOn)}</Typography>
                      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>To {o.dropoff.address}</Typography>
                    </Box>
                  }
                  sx={(t) => ({ m: 0, px: 1, borderRadius: 2, border: `1px solid ${orderId === o.id ? t.palette.primary.main : t.palette.divider}` })}
                />
              ))}
            </Stack>
          ) : (
            <Alert severity="info">No open delivery order for this item yet. A buyer orders it from the Marketplace with “Order with delivery”; the order then shows up here.</Alert>
          )}
          {!order && (
            <TextField
              label="Or the buyer’s wallet address"
              value={buyerText}
              onChange={(e) => setBuyerText(e.target.value)}
              error={!!buyerText && !manualBuyer}
              helperText={buyerText && !manualBuyer ? 'Not a valid Solana address' : 'Only this wallet can pay for the item'}
            />
          )}
        </Stack>
      </Collapse>

      <Box>
        <Typography variant="overline" color="text.secondary">Price</Typography>
        {order ? (
          <Alert severity="info" sx={{ mt: 0.5 }}>
            The ordered price: <b>{payText({ priceKes: BigInt(order.priceKes), priceUsdc: BigInt(order.priceUsdc) }, mpesaOn) || orderPriceFor(order, mpesaOn)}</b>.
          </Alert>
        ) : !mpesaOn ? (
          <Stack spacing={1} sx={{ mt: 0.5 }}>
            <TextField
              label="Price in USDC"
              value={usd}
              onChange={(e) => setUsd(e.target.value.replace(/[^\d.]/g, '').slice(0, 16))}
              placeholder="e.g. 120.5"
              helperText="The buyer pays from their wallet straight to yours (Circle USDC on Solana devnet)."
              slotProps={{ input: { endAdornment: <InputAdornment position="end">USDC</InputAdornment> }, htmlInput: { inputMode: 'decimal', 'aria-label': 'Price in USDC' } }}
              sx={{ '& input': { fontSize: 22, fontWeight: 700 } }}
            />
          </Stack>
        ) : (
          <Stack spacing={1.5} sx={{ mt: 0.5 }}>
            <TextField
              label="Price in KES (M-Pesa)"
              value={kes}
              onChange={(e) => setKes(e.target.value.replace(/\D/g, '').slice(0, 12))}
              placeholder="e.g. 15000"
              slotProps={{ input: { startAdornment: <InputAdornment position="start">KES</InputAdornment> }, htmlInput: { inputMode: 'numeric', 'aria-label': 'Price in KES' } }}
              sx={{ '& input': { fontSize: 22, fontWeight: 700 } }}
            />
            <FormControlLabel control={<Switch checked={withUsdc} onChange={(e) => setWithUsdc(e.target.checked)} />} label="Also accept USDC (wallet)" />
            <Collapse in={withUsdc} unmountOnExit>
              <TextField
                fullWidth
                label="Price in USDC"
                value={usd}
                onChange={(e) => setUsd(e.target.value)}
                placeholder="e.g. 120.5"
                slotProps={{ input: { endAdornment: <InputAdornment position="end">USDC</InputAdornment> }, htmlInput: { inputMode: 'decimal' } }}
              />
            </Collapse>
          </Stack>
        )}
      </Box>

      {err && <Alert severity="error">{err}</Alert>}
      <Alert severity="info" icon={<NfcIcon />}>
        {tapHeld
          ? 'You just scanned the chip: the sale starts at once.'
          : `Next you scan the item’s chip. Your scan proves you have the item and opens the sale for ${SALE_WINDOWS[kind].words.long}.`}
        {sale && ' Saving replaces the current listing and restarts its window.'}
      </Alert>
      <Stack direction={{ xs: 'column-reverse', sm: 'row' }} spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <PillButton emphasis="quiet" onClick={onBack} disabled={busy}>Back</PillButton>
        <PillButton type="submit" emphasis="key" disabled={busy} startIcon={busy ? <CircularProgress size={18} color="inherit" /> : <NfcIcon />}>
          {tapHeld ? 'Start the sale' : 'Scan the chip to start'}
        </PillButton>
      </Stack>
    </Stack>
  )
}
