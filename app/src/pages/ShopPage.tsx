import { useMemo, useState } from 'react'
import { Alert, Box, Chip, InputAdornment, Skeleton, Stack, TextField, Typography } from '@mui/material'
import SearchIcon from '@mui/icons-material/Search'
import StorefrontIcon from '@mui/icons-material/Storefront'
import NfcIcon from '@mui/icons-material/Nfc'
import { GlassCard, PillButton } from '../components/design'
import { ItemCard, ItemGrid } from '../components/ItemCard'
import { useData } from '../hooks/useData'
import { useMpesaEnabled } from '../hooks/useHealth'
import { go } from '../hooks/useRoute'
import { useNowSec } from '../lib/clock'
import { catLabel } from '../lib/listing'
import { categoryChips } from '../lib/marketCategories'
import { CategoryIcon } from '../components/CategoryIcon'
import { isDeliverySale, saleOpen } from '../lib/sale'
import { issuerOf, listedItems } from '../lib/selectors'
import { walletName } from '../lib/sellerProfile'

const norm = (s: string) => s.trim().toLowerCase()

export default function ShopPage() {
  const { items, sales, issuers, loaded, error } = useData()
  const now = useNowSec()
  const [q, setQ] = useState('')
  const [cat, setCat] = useState<string | null>(null)
  const mpesa = useMpesaEnabled()

  const listings = useMemo(() => listedItems(sales, items), [items, sales])

  // every standard category (with its count, 0 included), then the ones sellers typed (lib/marketCategories.ts)
  const categories = useMemo(() => categoryChips(listings.map(({ item }) => item.category)), [listings])

  const needle = norm(q)
  const shown = listings
    .filter(({ item }) => !cat || norm(item.category) === cat)
    .filter(({ item }) => !needle || norm(item.name).includes(needle) || norm(item.category).includes(needle))
    .map((x) => ({ ...x, open: saleOpen(x.sale, now * 1000) && !isDeliverySale(x.sale), away: isDeliverySale(x.sale) }))
    // sellers ready right now first, items on their way to a buyer last, newest listing first within each group
    .sort((a, b) => Number(b.open) - Number(a.open) || Number(a.away) - Number(b.away) || b.sale.createdTs - a.sale.createdTs)
  const openCount = listings.filter((x) => saleOpen(x.sale, now * 1000) && !isDeliverySale(x.sale)).length

  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="h3" component="h1" sx={{ fontSize: { xs: '2rem', sm: '2.5rem' } }}>Marketplace</Typography>
        <Typography color="text.secondary" sx={{ maxWidth: 680 }}>
          Genuine goods near you, each with a TagiFi chip. You pay on handover: meet the seller, or order with delivery and pay when
          the courier is at your door - you scan the chip first, so the item is really in front of you. Stolen goods can never be sold.
        </Typography>
      </Box>

      {error && <Alert severity="warning">Could not read the chain: {error}</Alert>}

      {listings.length > 0 && (
        <Stack spacing={1.5}>
          <TextField
            type="search"
            placeholder="Search by name or category"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            slotProps={{
              input: { startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> },
              htmlInput: { 'aria-label': 'Search listings' },
            }}
            sx={{ maxWidth: { sm: 480 } }}
          />
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }} role="group" aria-label="Filter by category">
            <Chip label={`All (${listings.length})`} clickable color={cat === null ? 'primary' : 'default'} variant={cat === null ? 'filled' : 'outlined'} onClick={() => setCat(null)} aria-pressed={cat === null} sx={{ minHeight: 36 }} />
            {categories.map(({ key, label, n }) => (
              <Chip
                key={key}
                icon={<CategoryIcon category={key} fontSize="small" />}
                label={`${catLabel(label)} (${n})`}
                clickable
                color={cat === key ? 'primary' : 'default'}
                variant={cat === key ? 'filled' : 'outlined'}
                onClick={() => setCat(cat === key ? null : key)}
                aria-pressed={cat === key}
                sx={{ minHeight: 36, opacity: n === 0 && cat !== key ? 0.6 : 1 }}
              />
            ))}
          </Stack>
          <Typography variant="body2" color="text.secondary" aria-live="polite">
            {shown.length} listing{shown.length === 1 ? '' : 's'}
            {openCount ? ` · ${openCount} seller${openCount === 1 ? '' : 's'} ready now` : ''}
          </Typography>
        </Stack>
      )}

      {!loaded && !error && (
        <ItemGrid>
          {[0, 1, 2, 3].map((i) => (
            <GlassCard key={i} padding="sm">
              <Skeleton variant="rectangular" sx={{ aspectRatio: '4 / 3', height: 'auto', borderRadius: '14px' }} />
              <Box sx={{ px: 0.75, pt: 1.5 }}>
                <Skeleton width="70%" />
                <Skeleton width="40%" />
                <Skeleton width="50%" height={36} />
              </Box>
            </GlassCard>
          ))}
        </ItemGrid>
      )}

      {loaded && !listings.length && (
        <GlassCard padding="lg" sx={{ textAlign: 'center', py: { xs: 4, sm: 6 } }}>
          <StorefrontIcon sx={{ fontSize: 56, color: 'primary.main', mb: 1 }} />
          <Typography variant="h5" component="h2">Nothing for sale right now</Typography>
          <Typography color="text.secondary" sx={{ mt: 1, maxWidth: 520, mx: 'auto' }}>
            Items appear here when their owner puts them up for sale. Buyers pay on handover - in person, or at the door with a
            courier - {mpesa ? 'with M-Pesa or a wallet' : 'in USDC from their wallet'}. Only items registered by an approved shop can be listed, and stolen items never
            show up.
          </Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mt: 3, justifyContent: 'center' }}>
            <PillButton emphasis="key" onClick={() => go('sell')}>Sell one of my items</PillButton>
            <PillButton startIcon={<NfcIcon />} onClick={() => go('scan')}>Scan a chip</PillButton>
          </Stack>
        </GlassCard>
      )}

      {loaded && listings.length > 0 && !shown.length && (
        <Alert severity="info" action={<PillButton emphasis="quiet" size="small" onClick={() => { setQ(''); setCat(null) }}>Clear</PillButton>}>
          {cat && !needle ? `No ${catLabel(categories.find((c) => c.key === cat)?.label ?? cat)} listings yet.` : 'No listings match your search.'}
        </Alert>
      )}

      {shown.length > 0 && (
        <ItemGrid>
          {shown.map(({ item, sale }) => (
            <ItemCard
              key={item.address.toBase58()}
              item={item}
              sale={sale}
              issuer={issuerOf(issuers, item.issuer)}
              marketplace
              seller={{ wallet: sale.seller.toBase58(), name: walletName(issuers, sale.seller) }}
            />
          ))}
        </ItemGrid>
      )}
    </Stack>
  )
}
