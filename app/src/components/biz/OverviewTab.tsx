import { Box, Button, Card, CardContent, Link, Stack, Typography } from '@mui/material'
import Inventory2Icon from '@mui/icons-material/Inventory2'
import NfcIcon from '@mui/icons-material/Nfc'
import PlaylistAddIcon from '@mui/icons-material/PlaylistAdd'
import ReportIcon from '@mui/icons-material/Report'
import SellIcon from '@mui/icons-material/Sell'
import ShoppingBagIcon from '@mui/icons-material/ShoppingBag'
import { AddrLink } from '../AddrLink'
import { useMpesaEnabled } from '../../hooks/useHealth'
import { itemHref } from '../../hooks/useRoute'
import { useNowSec } from '../../lib/clock'
import { shorten } from '../../lib/explorer'
import { fmtKes, fmtTs, fmtUsdc } from '../../lib/format'
import { kindLabel } from '../../lib/model'
import { saleOpen } from '../../lib/sale'
import { EmptyState, SectionHead, StatGrid, StatTile } from './BizUi'
import type { BizTab } from './tabs'
import type { BizData } from './useBizData'

export function OverviewTab({ biz, wallet, go }: { biz: BizData; wallet: string; go: (t: BizTab, sub?: string) => void }) {
  const now = useNowSec()
  const payable = biz.listings.filter((l) => saleOpen(l.sale, now * 1000)).length
  const resales = biz.sales.length - biz.soldByMe.length
  // wallet-only payments (the default): no M-Pesa total unless M-Pesa is on or there were M-Pesa sales
  const showMpesa = useMpesaEnabled() || biz.totals.kes > 0n

  if (!biz.items.length)
    return (
      <EmptyState
        icon={NfcIcon}
        title="Register your first chip"
        text="Stick a TagiFi chip on an item, tap it with your phone, and fill in the product details. Buyers then see it as genuine when they tap it."
        action={
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'center' }}>
            <Button variant="contained" startIcon={<NfcIcon />} onClick={() => go('chips', 'one')}>Register a chip</Button>
            <Button variant="outlined" startIcon={<PlaylistAddIcon />} onClick={() => go('chips', 'batch')}>Register a batch</Button>
          </Stack>
        }
      />
    )

  return (
    <Stack spacing={2.5}>
      <StatGrid>
        <StatTile icon={NfcIcon} label="Chips registered" value={biz.items.length} sub={`${biz.inStock.length} still in your stock`} onClick={() => go('inventory')} />
        <StatTile icon={SellIcon} tone="secondary" label="For sale" value={biz.listings.length} sub={payable ? `${payable} payable now` : 'none payable right now'} onClick={() => go('inventory', 'sale')} />
        <StatTile icon={ShoppingBagIcon} tone="success" label="Sold" value={biz.soldByMe.length} sub={resales ? `+ ${resales} resale${resales === 1 ? '' : 's'} by owners` : 'by you'} onClick={() => go('sales')} />
        <StatTile icon={ReportIcon} tone={biz.stolen.length ? 'error' : 'info'} label="Stolen alerts" value={biz.stolen.length} sub={biz.stolen.length ? 'items reported stolen' : 'nothing reported'} onClick={() => go('alerts')} />
      </StatGrid>

      <Card>
        <CardContent>
          <SectionHead title="Your sales" sub="Paid through TagiFi, read from the chain" />
          <Stack direction="row" spacing={3} useFlexGap sx={{ mt: 1.5, flexWrap: 'wrap' }}>
            {showMpesa && (
              <Box>
                <Typography variant="caption" color="text.secondary">M-Pesa</Typography>
                <Typography variant="h5" component="p" sx={{ fontWeight: 900 }}>{fmtKes(biz.totals.kes)}</Typography>
              </Box>
            )}
            <Box>
              <Typography variant="caption" color="text.secondary">USDC</Typography>
              <Typography variant="h5" component="p" sx={{ fontWeight: 900 }}>{fmtUsdc(biz.totals.usdc)} USDC</Typography>
            </Box>
          </Stack>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <SectionHead
            title="Recent activity"
            action={<Button size="small" startIcon={<Inventory2Icon />} onClick={() => go('inventory')}>Inventory</Button>}
          />
          <Stack spacing={1.5} sx={{ mt: 1.5 }}>
            {biz.records.slice(0, 8).map((r) => {
              const it = biz.byAddress.get(r.item.toBase58())
              const toMe = r.to.toBase58() === wallet
              return (
                <Box key={r.address.toBase58()} sx={{ borderLeft: 3, borderColor: r.kind === 'Register' ? 'secondary.main' : 'primary.main', pl: 1.5, minWidth: 0 }}>
                  <Link href={itemHref(r.item.toBase58())} underline="hover" sx={{ fontWeight: 800, overflowWrap: 'anywhere' }}>{it?.name ?? shorten(r.item.toBase58())}</Link>
                  <Typography variant="body2">
                    {kindLabel[r.kind]}
                    {r.kind === 'SaleMpesa' && ` · ${fmtKes(r.priceKes)}`}
                    {r.kind === 'SaleUsdc' && ` · ${fmtUsdc(r.priceUsdc)} USDC`}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                    {fmtTs(r.ts)} · to {toMe ? 'you' : <AddrLink address={r.to.toBase58()} />}
                  </Typography>
                </Box>
              )
            })}
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  )
}
