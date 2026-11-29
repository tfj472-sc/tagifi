import { useMemo, useState } from 'react'
import { Box, Button, Card, Chip, InputAdornment, Link, Stack, TextField, Typography } from '@mui/material'
import Inventory2Icon from '@mui/icons-material/Inventory2'
import SearchIcon from '@mui/icons-material/Search'
import { AddrLink } from '../AddrLink'
import { ItemPhoto } from '../ItemPhoto'
import { PhotoButton } from '../PhotoButton'
import { SaleCountdown } from '../SaleCountdown'
import { itemHref, scan3dHref, sellHref } from '../../hooks/useRoute'
import { fmtDate } from '../../lib/format'
import { catLabel, priceLabels } from '../../lib/listing'
import type { IssuerView, ItemView, SaleView } from '../../lib/model'
import { issuerMaySetPhoto } from '../../lib/photo'
import { EmptyState, FilterChips } from './BizUi'
import { INVENTORY_FILTERS as FILTERS } from './tabs'
import type { InventoryFilter } from './tabs'
import type { BizData } from './useBizData'


const PAGE = 30

/** Every item this business issued: photo, status, current owner, listing. */
export function InventoryTab({ biz, wallet, issuer, filter, onFilter, onRegister }: {
  biz: BizData
  wallet: string
  issuer: IssuerView
  filter: InventoryFilter
  onFilter: (f: InventoryFilter) => void
  onRegister: () => void
}) {
  const [q, setQ] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const saleOf = useMemo(() => new Map(biz.listings.map((l) => [l.item.address.toBase58(), l.sale])), [biz.listings])

  const counts: Record<InventoryFilter, number> = {
    all: biz.items.length,
    stock: biz.inStock.filter((i) => !i.stolen).length,
    sale: biz.listings.length,
    sold: biz.items.filter((i) => i.owner.toBase58() !== wallet).length,
    stolen: biz.stolen.length,
  }
  const term = q.trim().toLowerCase()
  const shown = biz.items.filter((i) => {
    const k = i.address.toBase58()
    if (filter === 'stock' && (i.owner.toBase58() !== wallet || i.stolen)) return false
    if (filter === 'sale' && !saleOf.has(k)) return false
    if (filter === 'sold' && i.owner.toBase58() === wallet) return false
    if (filter === 'stolen' && !i.stolen) return false
    return !term || i.name.toLowerCase().includes(term) || i.category.toLowerCase().includes(term) || k.toLowerCase().startsWith(term)
  })

  if (!biz.items.length)
    return <EmptyState icon={Inventory2Icon} title="No items yet" text="Items appear here as soon as you register their chips." action={<Button variant="contained" onClick={onRegister}>Register a chip</Button>} />

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ alignItems: { md: 'center' } }}>
        <TextField
          size="small"
          placeholder="Search name or category"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          sx={{ flex: { md: 1 } }}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }, htmlInput: { 'aria-label': 'Search your items' } }}
        />
        <FilterChips label="Filter items" value={filter} onChange={onFilter} options={FILTERS.map((f) => ({ id: f.id, label: `${f.label} (${counts[f.id]})` }))} />
      </Stack>

      {!shown.length && <Typography color="text.secondary" sx={{ py: 2 }}>No items match.</Typography>}
      <Stack spacing={1.25}>
        {shown.slice(0, limit).map((it) => (
          <InventoryRow key={it.address.toBase58()} item={it} sale={saleOf.get(it.address.toBase58())} wallet={wallet} issuer={issuer} />
        ))}
      </Stack>
      {shown.length > limit && (
        <Button onClick={() => setLimit((l) => l + PAGE)} sx={{ alignSelf: 'center' }}>Show more ({shown.length - limit} left)</Button>
      )}
    </Stack>
  )
}

function InventoryRow({ item, sale, wallet, issuer }: { item: ItemView; sale?: SaleView; wallet: string; issuer: IssuerView }) {
  const k = item.address.toBase58()
  const mine = item.owner.toBase58() === wallet
  const canPhoto = mine || issuerMaySetPhoto(item, issuer)
  return (
    <Card sx={item.stolen ? { borderColor: 'error.main', borderWidth: 2 } : undefined}>
      <Stack direction="row" spacing={{ xs: 1.5, sm: 2 }} sx={{ p: { xs: 1.25, sm: 1.5 }, alignItems: 'flex-start' }}>
        <Box component="a" href={itemHref(k)} tabIndex={-1} aria-hidden sx={{ display: 'block', width: { xs: 84, sm: 112 }, flexShrink: 0, borderRadius: 2, overflow: 'hidden' }}>
          <ItemPhoto item={k} category={item.category} name={item.name} iconSize={30} />
        </Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Link href={itemHref(k)} underline="hover" color="inherit" sx={{ fontWeight: 800, fontSize: 17, overflowWrap: 'anywhere', display: 'block', lineHeight: 1.3 }}>
            {item.name}
          </Link>
          <Typography variant="body2" color="text.secondary">
            {catLabel(item.category)} · registered {fmtDate(item.registeredTs)}
          </Typography>
          <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.75 }}>
            {item.stolen ? <Chip size="small" color="error" label={`STOLEN ${fmtDate(item.stolenTs)}`} /> : mine ? <Chip size="small" color="primary" variant="outlined" label="In stock" /> : <Chip size="small" color="success" variant="outlined" label="Sold" />}
            {sale && !item.stolen && <Chip size="small" color="secondary" label={priceLabels(sale).join(' / ')} />}
            {sale && !item.stolen && <SaleCountdown createdTs={sale.createdTs} windowSecs={sale.windowSecs} />}
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5, overflowWrap: 'anywhere' }}>
            Owner: {mine ? 'you' : <AddrLink address={item.owner.toBase58()} />} · {item.transferCount} record{item.transferCount === 1 ? '' : 's'}
          </Typography>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mt: 1 }}>
            {canPhoto && <PhotoButton item={k} name={item.name} size="small" />}
            {canPhoto && (
              <Button size="small" variant="outlined" href={scan3dHref(k)}>
                3D scan
              </Button>
            )}
            {mine && !item.stolen && (
              <Button size="small" variant={sale ? 'text' : 'contained'} href={sellHref(k)}>
                {sale ? 'Manage sale' : 'Sell'}
              </Button>
            )}
          </Stack>
        </Box>
      </Stack>
    </Card>
  )
}
