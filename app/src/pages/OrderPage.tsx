import { useState } from 'react'
import type { ReactNode } from 'react'
import { Alert, Box, Chip, CircularProgress, Divider, Link, Stack, Typography } from '@mui/material'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import HourglassTopIcon from '@mui/icons-material/HourglassTop'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import NfcIcon from '@mui/icons-material/Nfc'
import NotesIcon from '@mui/icons-material/Notes'
import OpenInNewIcon from '@mui/icons-material/OpenInNew'
import PaymentsIcon from '@mui/icons-material/Payments'
import PlaceIcon from '@mui/icons-material/Place'
import StorefrontIcon from '@mui/icons-material/Storefront'
import TwoWheelerIcon from '@mui/icons-material/TwoWheeler'
import { useWallet } from '@solana/wallet-adapter-react'
import { useSession } from '../auth/session'
import { InlineAuthButtons } from '../components/AuthButtons'
import { BuyFlow } from '../components/BuyFlow'
import { WhatsAppButton } from '../components/buy/WhatsAppButton'
import { NEW_TAB } from '../components/buy/links'
import { GlassCard, ItemHero, MetaList, MetaRow, PillButton, SectionHeader, useItemBackdrop } from '../components/design'
import { ItemPhoto } from '../components/ItemPhoto'
import { CourierBooking } from '../components/order/CourierBooking'
import { OrderTimeline } from '../components/order/OrderTimeline'
import { useData } from '../hooks/useData'
import { useMpesaEnabled } from '../hooks/useHealth'
import { useNotify } from '../hooks/useNotify'
import { useOrder } from '../hooks/useOrders'
import { hrefTo, itemHref } from '../hooks/useRoute'
import {
  apiOrderAdvance,
  apiOrderCancel,
  apiOrderComplete,
  apiOrderContact,
  apiOrderCourierStatus,
  apiOrderReturned,
} from '../lib/api'
import type { OrderView } from '../lib/api'
import { friendlyError } from '../lib/errors'
import { shorten } from '../lib/explorer'
import type { SaleView } from '../lib/model'
import { ORDER_LABEL, ORDER_TONE, PROVIDER_LABEL, buyerPayStep, courierPath, orderClosed, orderEnRoute, orderPayable, orderPriceFor } from '../lib/orderView'
import { DELIVERY_WINDOW } from '../lib/sale'
import { itemAt, saleOf } from '../lib/selectors'
import { RADIUS, tokens } from '../providers/theme'

/**
 * #/order?id=: one marketplace order, for its buyer and its seller. The state timeline, and the one thing to do now:
 * the seller arms the sale with a Sell scan (24 h, reserved for the buyer) and books a courier; the buyer pays when the
 * courier is at the door (scan the chip, pay in USDC; M-Pesa when the server has it on), and the courier hands over
 * only once it shows PAID. Either party can message the other on WhatsApp (when that one turned it on).
 */
export default function OrderPage({ params }: { params: URLSearchParams }) {
  const id = params.get('id') ?? ''
  const session = useSession()
  const { order, error, loading, set } = useOrder(id)
  // the item's photo behind the page; amber once the order was cancelled or came back
  useItemBackdrop(order?.item ?? null, order && (order.state === 'cancelled' || order.state === 'returned') ? 'warning' : undefined)

  const back = (
    <Box>
      <PillButton emphasis="quiet" href={hrefTo('orders')} startIcon={<ArrowBackIcon />} sx={{ ml: -1 }}>My orders</PillButton>
    </Box>
  )
  if (!session.enabled) return <Alert severity="info">Orders need TagiFi accounts, which are not set up on this server.</Alert>
  if (!session.ready)
    return (
      <Stack sx={{ alignItems: 'center', py: 6 }}>
        <CircularProgress />
      </Stack>
    )
  if (!session.authenticated)
    return (
      <Stack spacing={2}>
        <Alert severity="info">Log in to see this order.</Alert>
        <InlineAuthButtons />
      </Stack>
    )
  if (loading || (!order && !error))
    return (
      <Stack spacing={2} sx={{ alignItems: 'center', py: 6 }}>
        <CircularProgress />
        <Typography color="text.secondary">Loading the order…</Typography>
      </Stack>
    )
  if (!order)
    return (
      <Stack spacing={2}>
        {back}
        <Alert severity="error">{error}</Alert>
      </Stack>
    )
  return (
    <Stack spacing={2.5}>
      {back}
      <OrderBody key={order.id} order={order} onOrder={set} />
      {error && <Alert severity="warning">Could not refresh: {error}</Alert>}
    </Stack>
  )
}

function OrderBody({ order: o, onOrder }: { order: OrderView; onOrder: (o: OrderView) => void }) {
  const notify = useNotify()
  const { items, sales, refresh } = useData()
  const { publicKey } = useWallet()
  const mpesaOn = useMpesaEnabled()
  const [busy, setBusy] = useState<string | null>(null)
  const [payNow, setPayNow] = useState(false)
  const [bought, setBought] = useState<SaleView | null>(null)
  const item = itemAt(items, o.item)
  const sale = saleOf(sales, o.item) ?? bought ?? undefined
  const seller = o.role === 'seller'
  const price = orderPriceFor(o, mpesaOn)
  const viaMpesa = o.payment?.method === 'mpesa'

  const act = async (key: string, fn: () => Promise<OrderView>, done?: string) => {
    setBusy(key)
    try {
      onOrder(await fn())
      if (done) notify(done, 'success')
    } catch (e) {
      notify(friendlyError(e), 'error')
    } finally {
      setBusy(null)
    }
  }
  const spin = (k: string) => (busy === k ? <CircularProgress size={16} color="inherit" /> : undefined)

  const cancelBtn = ['created', 'armed', 'courier_booked'].includes(o.state) && (
    <PillButton color="error" disabled={!!busy} startIcon={spin('cancel')} onClick={() => void act('cancel', () => apiOrderCancel(o.id), 'Order cancelled.')}>
      Cancel order
    </PillButton>
  )

  // ---- the one thing to do now ----
  let panel: ReactNode
  // The buyer's pay box sits in one fixed place below the panel, so the order turning PAID (or completed) never
  // unmounts a payment in progress (M-Pesa confirmed, complete_mpesa_sale still to send) or "The item is yours".
  let pay: ReactNode = null
  if (o.state === 'cancelled' || o.state === 'returned') {
    panel = (
      <Alert severity="error">
        {o.state === 'cancelled' ? 'This order was cancelled.' : 'The item went back to the seller unpaid.'}
        {o.reason ? ` ${o.reason}.` : ''} The item stays the seller’s on Solana.
      </Alert>
    )
  } else if (seller) {
    if (o.state === 'created')
      panel = (
        <Big tone="info" title="Scan the chip to arm the delivery" icon={<NfcIcon sx={{ fontSize: 40 }} />}>
          <Typography color="text.secondary">
            This reserves the sale for {o.buyerName ?? shorten(o.buyer)} at {price} for {DELIVERY_WINDOW.long}. The item stays yours until they scan
            the chip and pay at their door.
          </Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 2 }}>
            <PillButton emphasis="key" startIcon={<NfcIcon />} href={hrefTo('sell', `item=${encodeURIComponent(o.item)}&order=${encodeURIComponent(o.id)}`)}>
              Arm with a Sell scan
            </PillButton>
            {cancelBtn}
          </Stack>
        </Big>
      )
    else if (o.state === 'armed')
      panel = (
        <GlassCard padding="lg">
          <CourierBooking order={o} onBooked={(x) => { onOrder(x); notify('Courier booked. Send the courier link to the rider.', 'success') }} />
          <Divider sx={{ my: 2 }} />
          {cancelBtn}
        </GlassCard>
      )
    else if (orderEnRoute(o.state))
      panel = (
        <Big tone="warning" title={o.state === 'at_door' ? 'The courier is at the buyer’s door' : 'On the way to the buyer'} icon={<HourglassTopIcon sx={{ fontSize: 40 }} />}>
          <Typography color="text.secondary">The buyer scans the chip and pays at the door. The courier hands the item over only when their link shows “PAID - hand over”.</Typography>
          <CourierLinkBox url={o.courierUrl} />
          <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 2, flexWrap: 'wrap' }}>
            {o.delivery?.provider === 'mock' && (
              <PillButton disabled={!!busy} startIcon={spin('advance')} onClick={() => void act('advance', () => apiOrderAdvance(o.id))}>
                Simulate the next courier step
              </PillButton>
            )}
            {o.delivery?.provider === 'manual' && o.state === 'courier_booked' && (
              <PillButton disabled={!!busy} startIcon={spin('picked')} onClick={() => void act('picked', async () => (await apiOrderCourierStatus({ id: o.id, status: 'picked_up' }))!)}>
                Courier picked it up
              </PillButton>
            )}
            {o.delivery?.provider === 'manual' && o.state !== 'at_door' && (
              <PillButton disabled={!!busy} startIcon={spin('door')} onClick={() => void act('door', async () => (await apiOrderCourierStatus({ id: o.id, status: 'at_door' }))!)}>
                Courier is at the door
              </PillButton>
            )}
            <PillButton emphasis="quiet" color="error" disabled={!!busy} startIcon={spin('ret')} onClick={() => void act('ret', () => apiOrderReturned(o.id), 'Marked as returned.')}>
              It came back unpaid
            </PillButton>
            {cancelBtn}
          </Stack>
        </Big>
      )
    else if (o.state === 'paid' || o.state === 'completed')
      panel = (
        <Big tone="success" title="PAID - the courier can hand it over" icon={<CheckCircleIcon sx={{ fontSize: 44 }} />}>
          <Typography color="text.secondary">
            {viaMpesa ? `M-Pesa payment received${o.payment?.receipt ? ` (receipt ${o.payment.receipt})` : ''}.` : 'Paid in USDC to your wallet.'}{' '}
            {o.state === 'completed' ? 'Ownership has moved to the buyer on Solana.' : 'Ownership moves to the buyer on Solana next.'}
          </Typography>
          <CourierLinkBox url={o.courierUrl} />
          {o.delivery?.provider === 'manual' && (
            <PillButton sx={{ mt: 2 }} emphasis="key" disabled={!!busy} startIcon={spin('dlv')} onClick={() => void act('dlv', async () => (await apiOrderCourierStatus({ id: o.id, status: 'delivered' }))!, 'Marked as delivered.')}>
              The buyer has it
            </PillButton>
          )}
        </Big>
      )
    else
      panel = (
        <Big tone="success" title="Delivered" icon={<CheckCircleIcon sx={{ fontSize: 44 }} />}>
          <Typography color="text.secondary">Sold and handed over.{o.payout ? ` Payout: ${o.payout.status}${o.payout.amountKes ? ` (KES ${o.payout.amountKes.toLocaleString()})` : ''}.` : ''}</Typography>
        </Big>
      )
  } else {
    // the buyer
    const wrongWallet = !!publicKey && publicKey.toBase58() !== o.buyer
    const ownerMoved = !!item && item.owner.toBase58() === o.buyer
    const step = buyerPayStep(o, { ownerMoved, bought: !!bought, payNow })
    const payBox =
      !item || !sale ? (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <CircularProgress size={16} />
          <Typography color="text.secondary">Reading the armed sale from Solana…</Typography>
        </Stack>
      ) : wrongWallet ? (
        <Alert severity="warning">This order is for the wallet {shorten(o.buyer)}. Switch to it (account menu) to pay.</Alert>
      ) : (
        <BuyFlow
          item={item}
          sale={sale}
          embedded
          resumeCheckoutId={step.resumeCheckoutId}
          onPurchased={async () => {
            setBought(sale)
            refresh()
            await act('complete', () => apiOrderComplete(o.id))
          }}
        />
      )
    const heading = bought
      ? null
      : orderPayable(o.state)
        ? 'The courier is here: scan the chip and pay'
        : o.state === 'paid'
          ? viaMpesa
            ? 'M-Pesa payment received: finishing on Solana'
            : 'Payment received: finishing on Solana'
          : null
    if (step.show)
      pay = (
        // the heading comes and goes in front of payBox, which keeps its place (and its BuyFlow state)
        <GlassCard key="pay" padding="lg" tone={heading && orderPayable(o.state) ? 'secondary' : undefined}>
          {heading && (
            <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
              {heading}
            </Typography>
          )}
          {payBox}
        </GlassCard>
      )
    if (o.state === 'created' || o.state === 'armed')
      panel = (
        <Big tone="info" title={o.state === 'created' ? 'Waiting for the seller' : 'The seller is booking a courier'} icon={<HourglassTopIcon sx={{ fontSize: 40 }} />}>
          <Typography color="text.secondary">
            {o.state === 'created' ? 'The seller scans the chip to reserve the item for you. ' : ''}Nothing to pay yet: you pay {price} when the courier is at your
            door, after scanning the chip.
          </Typography>
          {cancelBtn && <Box sx={{ mt: 2 }}>{cancelBtn}</Box>}
        </Big>
      )
    else if (orderPayable(o.state))
      panel = step.show ? null : (
        <Big tone="info" title="On the way to you" icon={<HourglassTopIcon sx={{ fontSize: 40 }} />}>
          <Typography color="text.secondary">When the courier is at your door, scan the item’s chip and pay {price}. The courier hands it over once it shows PAID.</Typography>
          <PillButton sx={{ mt: 2 }} emphasis="key" startIcon={<NfcIcon />} onClick={() => setPayNow(true)}>
            The courier is here - pay now
          </PillButton>
        </Big>
      )
    else if (o.state === 'paid' || o.state === 'completed')
      panel = (
        <Big tone="success" title="PAID" icon={<CheckCircleIcon sx={{ fontSize: 44 }} />}>
          {o.pin ? (
            <>
              <Typography color="text.secondary">Give the courier this PIN to receive the item:</Typography>
              <Typography sx={{ fontSize: 48, fontWeight: 800, letterSpacing: 8, fontVariantNumeric: 'tabular-nums', my: 1 }}>{o.pin}</Typography>
            </>
          ) : (
            <Typography color="text.secondary">The courier now hands the item over.</Typography>
          )}
          <Typography color="text.secondary">
            {o.state === 'completed' ? 'The item is yours on Solana.' : 'Ownership moves to you on Solana next.'}
          </Typography>
        </Big>
      )
    else
      panel = (
        <Big tone="success" title="Delivered - the item is yours" icon={<CheckCircleIcon sx={{ fontSize: 44 }} />}>
          <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
            <PillButton emphasis="key" href={hrefTo('items')}>My items</PillButton>
            <PillButton href={itemHref(o.item)}>Item page</PillButton>
          </Stack>
        </Big>
      )
  }

  const other = seller ? 'buyer' : 'seller'
  const details = (
    <Stack spacing={2.5}>
      <Box>
        <SectionHeader variant="label" title="Progress" />
        <OrderTimeline order={o} />
      </Box>
      <Box>
        <SectionHeader variant="label" title="Delivery" />
        <MetaList>
          <MetaRow icon={<PlaceIcon />} label="To" value={`${o.dropoff.name ? `${o.dropoff.name}, ` : ''}${o.dropoff.address}${o.dropoff.notes ? ` (${o.dropoff.notes})` : ''}`} />
          {o.pickup && <MetaRow icon={<StorefrontIcon />} label="From" value={o.pickup.address} />}
          {o.delivery ? (
            <>
              <MetaRow
                icon={<TwoWheelerIcon />}
                label="Courier"
                value={[
                  PROVIDER_LABEL[o.delivery.provider],
                  o.delivery.courier?.service,
                  o.delivery.courier?.name,
                  o.delivery.courier?.phone,
                  o.delivery.courier?.vehicle,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
              <MetaRow
                icon={<LocalShippingIcon />}
                label="Status"
                value={`${o.delivery.providerStatus || o.delivery.status}${o.delivery.etaMin ? ` · about ${o.delivery.etaMin} min` : ''}${o.delivery.feeKes ? ` · fee KES ${o.delivery.feeKes.toLocaleString()}` : ''}`}
                action={
                  o.delivery.trackingUrl && /^https:\/\//.test(o.delivery.trackingUrl) ? (
                    <Link href={o.delivery.trackingUrl} target="_blank" rel="noopener noreferrer" sx={{ flexShrink: 0 }}>Track</Link>
                  ) : undefined
                }
              />
            </>
          ) : (
            <MetaRow icon={<TwoWheelerIcon />} label="Courier" value="Not booked yet" />
          )}
          {o.payment && (
            <MetaRow
              icon={<PaymentsIcon />}
              label="Payment"
              value={`${viaMpesa ? 'M-Pesa' : 'USDC'} · ${o.payment.status}${o.payment.receipt ? ` · receipt ${o.payment.receipt}` : ''}${o.payment.reason ? ` · ${o.payment.reason}` : ''}`}
            />
          )}
          {orderClosed(o.state) && o.reason && <MetaRow icon={<NotesIcon />} label="Note" value={o.reason} />}
        </MetaList>
      </Box>
    </Stack>
  )

  return (
    <ItemHero
      media={
        <Box component="a" href={itemHref(o.item)} aria-label={`Open the page of ${o.itemName}`} sx={{ display: 'block' }}>
          <ItemPhoto item={o.item} category={item?.category ?? ''} name={o.itemName} iconSize={64} eager ratio="1 / 1" />
        </Box>
      }
      eyebrow={
        <>
          <Chip size="small" color={ORDER_TONE[o.state]} label={ORDER_LABEL[o.state]} sx={{ fontWeight: 700 }} />
          <Chip size="small" variant="outlined" label={seller ? 'You sell' : 'You buy'} />
        </>
      }
      title={o.itemName}
      subtitle={`${price} · ${seller ? `to ${o.buyerName ?? shorten(o.buyer)}` : `from ${o.sellerName ?? shorten(o.seller)}`}`}
      aside={details}
    >
      <Stack spacing={2}>
        {panel}
        {pay}
        {o.state !== 'cancelled' && (
          <WhatsAppButton key="wa" who={other} label={`Message the ${other} on WhatsApp`} load={() => apiOrderContact(o.id)} next={`order?id=${encodeURIComponent(o.id)}`} />
        )}
      </Stack>
    </ItemHero>
  )
}

/** A large status block: a raised frosted card with a coloured hairline. */
function Big({ tone, title, icon, children }: { tone: 'info' | 'warning' | 'success'; title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <GlassCard raised tone={tone} padding="lg">
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', mb: 1, color: `${tone}.main` }}>
        {icon}
        <Typography variant="h5" component="h2" sx={{ color: 'text.primary', lineHeight: 1.2 }}>{title}</Typography>
      </Stack>
      {children}
    </GlassCard>
  )
}

/** The seller's courier link: copy it, share it, open it. It shows the courier only the payment status. */
function CourierLinkBox({ url }: { url?: string }) {
  const notify = useNotify()
  if (!url) return null
  const path = courierPath(url)
  const link = path ? `${window.location.origin}/${path}` : url
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      notify('Courier link copied', 'success')
    } catch {
      notify(`Copy failed. The link: ${link}`, 'warning')
    }
  }
  return (
    <Box sx={(t) => ({ mt: 2, p: 1.5, borderRadius: `${RADIUS.menu}px`, border: `1px solid ${tokens(t.palette.mode).border}`, bgcolor: tokens(t.palette.mode).fill })}>
      <Typography variant="body2" sx={{ fontWeight: 700 }}>Courier link</Typography>
      <Typography variant="body2" color="text.secondary">Send it to the rider: it shows only “Waiting for payment” or “PAID - hand over”.</Typography>
      <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 1, flexWrap: 'wrap' }}>
        <PillButton size="small" startIcon={<ContentCopyIcon />} onClick={() => void copy()}>Copy link</PillButton>
        {path && (
          <PillButton emphasis="quiet" size="small" startIcon={<OpenInNewIcon />} href={`/${path}`} {...NEW_TAB}>
            Open
          </PillButton>
        )}
      </Stack>
    </Box>
  )
}
