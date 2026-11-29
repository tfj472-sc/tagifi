import { Alert, Box, CardActionArea, Chip, CircularProgress, Stack, Typography } from '@mui/material'
import RefreshIcon from '@mui/icons-material/Refresh'
import { useSession } from '../auth/session'
import { InlineAuthButtons } from '../components/AuthButtons'
import { GlassCard, PillButton, SectionHeader } from '../components/design'
import { ItemPhoto } from '../components/ItemPhoto'
import { useMpesaEnabled } from '../hooks/useHealth'
import { useMyOrders } from '../hooks/useOrders'
import { go, orderHref } from '../hooks/useRoute'
import type { OrderView } from '../lib/api'
import { ORDER_LABEL, ORDER_TONE, orderClosed, orderPriceFor } from '../lib/orderView'
import { RADIUS } from '../providers/theme'
import { shorten } from '../lib/explorer'

/** #/orders: the user's marketplace orders, buying and selling, newest first. */
export default function OrdersPage() {
  const session = useSession()
  const { orders, loading, error, reload } = useMyOrders()

  const head = (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Box>
        <Typography variant="h3" component="h1" sx={{ fontSize: { xs: '2rem', sm: '2.5rem' } }}>My orders</Typography>
        <Typography color="text.secondary">Delivery orders from the Marketplace, paid on handover.</Typography>
      </Box>
      {session.authenticated && (
        <PillButton startIcon={<RefreshIcon />} onClick={reload} disabled={loading} sx={{ flexShrink: 0 }}>Refresh</PillButton>
      )}
    </Stack>
  )

  if (!session.enabled) return <Stack spacing={2}>{head}<Alert severity="info">Orders need TagiFi accounts, which are not set up on this server.</Alert></Stack>
  if (!session.authenticated)
    return (
      <Stack spacing={2}>
        {head}
        <Alert severity="info">Log in to see your orders.</Alert>
        <InlineAuthButtons />
      </Stack>
    )

  const buying = orders.filter((o) => o.role === 'buyer')
  const selling = orders.filter((o) => o.role === 'seller')
  return (
    <Stack spacing={3}>
      {head}
      {error && <Alert severity="error">{error}</Alert>}
      {loading && <CircularProgress sx={{ alignSelf: 'center' }} />}
      {!loading && !orders.length && !error && (
        <Alert severity="info" action={<PillButton emphasis="quiet" size="small" onClick={() => go('shop')}>Marketplace</PillButton>}>
          No orders yet. On an item’s page in the Marketplace, choose “Order with delivery”.
        </Alert>
      )}
      {selling.length > 0 && <Section title="Selling" orders={selling} />}
      {buying.length > 0 && <Section title="Buying" orders={buying} />}
    </Stack>
  )
}

function Section({ title, orders }: { title: string; orders: OrderView[] }) {
  const mpesa = useMpesaEnabled()
  return (
    <Box>
      <SectionHeader variant="label" title={title} />
      <Stack spacing={1.25}>
        {orders.map((o) => (
          <GlassCard key={o.id} padding="none" sx={{ overflow: 'hidden', opacity: orderClosed(o.state) ? 0.75 : 1 }}>
            <CardActionArea href={orderHref(o.id)} sx={{ display: 'flex', justifyContent: 'flex-start', alignItems: 'center', gap: 1.5, p: 1.25, borderRadius: 0 }}>
              <Box sx={{ width: 64, flexShrink: 0, borderRadius: `${RADIUS.tile}px`, overflow: 'hidden' }}>
                <ItemPhoto item={o.item} category="" name={o.itemName} iconSize={22} ratio="1 / 1" />
              </Box>
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{o.itemName}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {orderPriceFor(o, mpesa)} · {o.role === 'seller' ? `to ${o.buyerName ?? shorten(o.buyer)}` : `from ${o.sellerName ?? shorten(o.seller)}`}
                </Typography>
                <Chip size="small" color={ORDER_TONE[o.state]} label={ORDER_LABEL[o.state]} sx={{ mt: 0.5, fontWeight: 700 }} />
              </Box>
            </CardActionArea>
          </GlassCard>
        ))}
      </Stack>
    </Box>
  )
}
