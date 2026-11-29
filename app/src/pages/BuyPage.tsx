import { useState } from 'react'
import { Box, CircularProgress, Stack, Typography } from '@mui/material'
import PersonIcon from '@mui/icons-material/Person'
import StorefrontIcon from '@mui/icons-material/Storefront'
import { AddrLink } from '../components/AddrLink'
import { BuyFlow } from '../components/BuyFlow'
import { SaleWindowRow } from '../components/buy/SaleWindowRow'
import { GlassCard, ItemHero, MetaList, MetaRow, PillButton, SectionHeader, useItemBackdrop } from '../components/design'
import { TrustBadge } from '../components/ItemCard'
import { ItemPhoto } from '../components/ItemPhoto'
import { useData } from '../hooks/useData'
import { go, itemHref } from '../hooks/useRoute'
import { catLabel } from '../lib/listing'
import type { SaleView } from '../lib/model'
import { issuerOf, itemAt, saleOf } from '../lib/selectors'

/** #/buy?item=<item>: the buy flow on its own page (older links; the item page and the tap result page embed it too). */
export default function BuyPage({ params }: { params: URLSearchParams }) {
  const { items, sales, issuers, loaded } = useData()
  // the listing just bought: the buy box stays (with its "the item is yours") after the Sale account is closed
  const [bought, setBought] = useState<SaleView | null>(null)

  const key = params.get('item') ?? ''
  const item = itemAt(items, key)
  const sale = (item && saleOf(sales, item.address)) || bought || undefined
  const issuer = item && issuerOf(issuers, item.issuer)
  // red for a stolen item, amber once the listing is gone (withdrawn; not after buying it here)
  useItemBackdrop(item ? key : null, item?.stolen ? 'error' : loaded && !sale ? 'warning' : undefined)

  if (!loaded) return <CircularProgress />
  if (!item || !sale || item.stolen)
    return (
      <GlassCard padding="lg" tone={item?.stolen ? 'error' : 'warning'}>
        <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
          <Typography variant="h5" component="h1">{item?.stolen ? 'Reported stolen' : 'Not for sale'}</Typography>
          <Typography color="text.secondary">
            {item?.stolen ? 'This item is reported stolen and cannot be bought.' : 'This item is not for sale (any more).'}
          </Typography>
          <PillButton emphasis="key" onClick={() => go('shop')}>Back to the Marketplace</PillButton>
        </Stack>
      </GlassCard>
    )

  return (
    <ItemHero
      media={
        <Box component="a" href={itemHref(key)} aria-label={`Open the page of ${item.name}`} sx={{ display: 'block' }}>
          <ItemPhoto item={key} category={item.category} name={item.name} iconSize={80} eager ratio="1 / 1" />
        </Box>
      }
      eyebrow={<TrustBadge item={item} issuer={issuer} size="medium" />}
      title={`Buy ${item.name}`}
      subtitle={`${catLabel(item.category) || 'Item'} · issued by ${issuer?.name ?? '?'}`}
      aside={
        <Box>
          <SectionHeader variant="label" title="Seller" />
          <MetaList>
            <MetaRow icon={<PersonIcon />} label="Seller" value={<AddrLink address={sale.seller.toBase58()} />} />
            <MetaRow icon={<StorefrontIcon />} label="Issued by" value={issuer?.name ?? '?'} />
            {!bought && <SaleWindowRow sale={sale} />}
          </MetaList>
        </Box>
      }
    >
      <GlassCard label="Buy" padding="lg">
        <BuyFlow item={item} sale={sale} onPurchased={() => setBought(sale)} />
      </GlassCard>
    </ItemHero>
  )
}
