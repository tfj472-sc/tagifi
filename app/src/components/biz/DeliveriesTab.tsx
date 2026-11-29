import { useState } from 'react'
import { Alert, Box, Button, Card, CardContent, Chip, IconButton, Link, Stack, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from '@mui/material'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import RefreshIcon from '@mui/icons-material/Refresh'
import type { OrderView } from '../../../shared/api-contract'
import { useNotify } from '../../hooks/useNotify'
import { hrefTo, itemHref, orderHref } from '../../hooks/useRoute'
import { apiAccountMe, apiOrderList } from '../../lib/api'
import { shorten } from '../../lib/explorer'
import { fmtKes, fmtUsdc } from '../../lib/format'
import { EmptyState, LoadingRows, ProblemAlert } from './BizUi'
import { ACTIVE_ORDER_STATES, ORDER_STATE_TEXT } from './problems'
import { useRemote } from './useRemote'

const PROVIDER: Record<string, string> = { mock: 'Simulated courier', uber: 'Uber Direct', manual: 'Own courier' }
const when = (ms: number) => new Date(ms).toLocaleString()

/**
 * Marketplace orders where this business is the seller (GET /api/orders?op=list&as=seller, signed in). Paid on
 * handover: the courier holds the item until the buyer taps the chip and pays, then sees "PAID - hand over".
 */
export function DeliveriesTab({ wallet }: { wallet: string }) {
  const orders = useRemote(`orders:${wallet}`, () => apiOrderList('seller'), 15_000)
  const me = useRemote(`me:${wallet}`, apiAccountMe)
  const [show, setShow] = useState<'active' | 'done'>('active')

  if (orders.loading) return <LoadingRows rows={2} height={120} />
  if (orders.error && !orders.data) return <ProblemAlert error={orders.error} feature="deliveries" onRetry={orders.reload} />

  // orders reach a seller through the TagiFi account whose wallet sells the item
  const account = me.data?.account
  const accountNote =
    me.data && !account ? (
      <Alert severity="info">
        Marketplace orders reach you through your TagiFi account. <Link href={hrefTo('account')}>Set up your account</Link> with this wallet (and a phone
        number for order updates) to receive them here.
      </Alert>
    ) : account && account.wallet !== wallet ? (
      <Alert severity="warning">
        Your TagiFi account uses the wallet {shorten(account.wallet)}, not this business wallet, so orders for your items do not reach it.{' '}
        <Link href={hrefTo('account')}>Change the account wallet</Link> to this one.
      </Alert>
    ) : null

  const all = orders.data ?? []
  const active = all.filter((o) => ACTIVE_ORDER_STATES.includes(o.state))
  const list = show === 'active' ? active : all.filter((o) => !ACTIVE_ORDER_STATES.includes(o.state))

  if (!all.length)
    return (
      <Stack spacing={2}>
        {accountNote}
        <EmptyState
        icon={LocalShippingIcon}
        title="No delivery orders yet"
        text="When a buyer orders one of your listed items from the marketplace, it shows here. You tap the chip to arm the sale, book a courier, and the buyer pays on handover."
        />
      </Stack>
    )

  return (
    <Stack spacing={2}>
      {accountNote}
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <ToggleButtonGroup exclusive size="small" value={show} onChange={(_, v: 'active' | 'done' | null) => v && setShow(v)} sx={{ '& .MuiToggleButton-root': { textTransform: 'none', fontWeight: 700, px: 1.5 } }}>
          <ToggleButton value="active">Active ({active.length})</ToggleButton>
          <ToggleButton value="done">Finished ({all.length - active.length})</ToggleButton>
        </ToggleButtonGroup>
        <Box sx={{ flex: 1 }} />
        <Tooltip title="Refresh">
          <span>
            <IconButton aria-label="Refresh orders" onClick={orders.reload} disabled={orders.refreshing}>
              <RefreshIcon />
            </IconButton>
          </span>
        </Tooltip>
      </Stack>
      {!!orders.error && <ProblemAlert error={orders.error} feature="deliveries" onRetry={orders.reload} />}
      {!list.length && <Typography color="text.secondary">Nothing here.</Typography>}
      {list.map((o) => (
        <OrderCard key={o.id} o={o} />
      ))}
    </Stack>
  )
}

function OrderCard({ o }: { o: OrderView }) {
  const notify = useNotify()
  const s = ORDER_STATE_TEXT[o.state] ?? { label: o.state, color: 'default' as const }
  const price = [o.priceKes > 0 ? fmtKes(o.priceKes) : null, o.priceUsdc !== '0' ? `${fmtUsdc(BigInt(o.priceUsdc))} USDC` : null].filter(Boolean).join(' or ')
  const d = o.delivery
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      notify('Courier link copied', 'success')
    } catch {
      notify('Copy failed', 'warning')
    }
  }
  return (
    <Card sx={o.state === 'paid' ? { borderColor: 'success.main', borderWidth: 2 } : undefined}>
      <CardContent>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.5 }}>
          <Link href={itemHref(o.item)} underline="hover" color="inherit" sx={{ fontWeight: 800, fontSize: 17, mr: 'auto', overflowWrap: 'anywhere' }}>{o.itemName}</Link>
          <Chip size="small" color={s.color} label={s.label} sx={{ fontWeight: 800 }} />
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {price} · buyer {o.buyerName ?? 'customer'} · to {o.dropoff.address}
        </Typography>
        <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mt: 1 }}>
          {d ? (
            <Chip size="small" variant="outlined" icon={<LocalShippingIcon />} label={`${PROVIDER[d.provider] ?? d.provider} · ${d.status.replace('_', ' ')}${d.etaMin ? ` · ${d.etaMin} min` : ''}`} />
          ) : (
            <Chip size="small" variant="outlined" label="No courier yet" />
          )}
          {o.payment && (
            <Chip
              size="small"
              variant="outlined"
              color={o.payment.status === 'paid' ? 'success' : o.payment.status === 'failed' ? 'error' : 'default'}
              label={`${o.payment.method === 'mpesa' ? 'M-Pesa' : 'USDC'} ${o.payment.status}${o.payment.receipt ? ` · ${o.payment.receipt}` : ''}`}
            />
          )}
          {o.payout && <Chip size="small" variant="outlined" label={`Payout ${o.payout.status}`} />}
        </Stack>
        {d?.courier && (d.courier.name || d.courier.service) && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75 }}>
            Courier: {[d.courier.service, d.courier.name, d.courier.vehicle].filter(Boolean).join(' · ')}
          </Typography>
        )}
        {o.reason && <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5 }}>{o.reason}</Typography>}
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mt: 1, alignItems: 'center' }}>
          <Typography variant="caption" color="text.secondary" sx={{ mr: 'auto' }}>Ordered {when(o.createdAt)} · updated {when(o.updatedAt)}</Typography>
          {o.state === 'created' && (
            <Button size="small" variant="contained" href={hrefTo('sell', `item=${encodeURIComponent(o.item)}&order=${encodeURIComponent(o.id)}`)}>Tap chip to arm</Button>
          )}
          <Button size="small" variant={o.state === 'created' ? 'text' : 'outlined'} href={orderHref(o.id)}>Open order</Button>
          {d?.trackingUrl && <Button size="small" href={d.trackingUrl} target="_blank" rel="noreferrer">Track</Button>}
          {o.courierUrl && ACTIVE_ORDER_STATES.includes(o.state) && (
            <Button size="small" startIcon={<ContentCopyIcon />} onClick={() => void copy(o.courierUrl!)}>Courier link</Button>
          )}
        </Stack>
      </CardContent>
    </Card>
  )
}
