import type { ReactNode } from 'react'
import { Box, CardActionArea, Chip, Link, Stack, Typography } from '@mui/material'
import VerifiedIcon from '@mui/icons-material/Verified'
import GppBadIcon from '@mui/icons-material/GppBad'
import HandshakeIcon from '@mui/icons-material/Handshake'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import { useMpesaEnabled } from '../hooks/useHealth'
import { itemHref, profileHref } from '../hooks/useRoute'
import { catLabel } from '../lib/listing'
import type { IssuerView, ItemView, SaleView } from '../lib/model'
import { isDeliverySale } from '../lib/sale'
import { verdictOf } from '../lib/verdict'
import { RADIUS, tokens } from '../providers/theme'
import { payLabels } from './buy/prices'
import { GlassCard } from './design'
import { ItemPhoto } from './ItemPhoto'
import { Has3dBadge } from './scan3d/Has3dBadge'
import { SaleCountdown } from './SaleCountdown'

/** The badge over an item's photo: STOLEN, GENUINE (approved issuer) or a warning for an unapproved issuer. */
export function TrustBadge({ item, issuer, size = 'small' }: { item: ItemView; issuer?: IssuerView; size?: 'small' | 'medium' }) {
  const v = verdictOf(item, issuer)
  if (v === 'stolen') return <Chip size={size} color="error" icon={<GppBadIcon />} label="STOLEN" sx={{ fontWeight: 800 }} />
  if (v === 'genuine') return <Chip size={size} color="success" icon={<VerifiedIcon />} label="GENUINE" sx={{ fontWeight: 800, letterSpacing: 0.5 }} />
  return <Chip size={size} color="warning" label="Issuer not approved" sx={{ fontWeight: 700 }} />
}

interface Props {
  item: ItemView
  sale?: SaleView
  issuer?: IssuerView
  /** Extra line under the title (e.g. "You own this"). */
  meta?: ReactNode
  /** Owner actions under the card. Kept outside the link area (no buttons inside a link). */
  actions?: ReactNode
  /**
   * Marketplace card: "Pay on handover" (or "On its way to a buyer" for a delivery listing), and the countdown only
   * while the seller has a sale open in person right now.
   */
  marketplace?: boolean
  /**
   * The seller's line under the card, "Sold by <name>", linking to their profile (#/u). Outside the card's link area,
   * as a link of its own (no link inside a link). When the seller is the issuer, the issuer's name is not repeated above.
   */
  seller?: { wallet: string; name: string }
}

/**
 * Product card: a frosted card with the photo inset, name, category, price and the live tap-to-pay countdown. The top
 * part links to the item page. Wallet-only (the default) the price is the USDC one.
 */
export function ItemCard({ item, sale, issuer, meta, actions, marketplace, seller }: Props) {
  const k = item.address.toBase58()
  const mpesa = useMpesaEnabled()
  const prices = sale ? payLabels(sale, mpesa) : []
  return (
    <GlassCard padding="none" tone={item.stolen ? 'error' : undefined} sx={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <CardActionArea
        component="a"
        href={itemHref(k)}
        sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', flexGrow: actions || seller ? 0 : 1, p: 1.25, borderRadius: 0 }}
      >
        <Box sx={(t) => ({ position: 'relative', borderRadius: `${RADIUS.menu}px`, overflow: 'hidden', border: `1px solid ${tokens(t.palette.mode).border}` })}>
          <ItemPhoto item={k} category={item.category} name={item.name} />
          <Box sx={{ position: 'absolute', top: 10, left: 10 }}>
            <TrustBadge item={item} issuer={issuer} />
          </Box>
          <Box sx={{ position: 'absolute', top: 10, right: 10 }}>
            <Has3dBadge item={k} />
          </Box>
        </Box>
        <Box sx={{ flexGrow: 1, px: 0.75, pt: 1.5, pb: actions ? 0.5 : 0.75 }}>
          <Typography variant="h6" component="h3" sx={{ fontSize: '1.2rem', lineHeight: 1.25, overflowWrap: 'anywhere' }}>
            {item.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {catLabel(item.category)}
            {issuer && issuer.authority.toBase58() !== seller?.wallet ? ` · ${issuer.name}` : ''}
          </Typography>
          {meta}
          {sale && !item.stolen && (
            <Stack spacing={1} sx={{ mt: 1.25 }}>
              <Box>
                <Typography component="p" sx={{ fontWeight: 700, fontSize: '1.25rem', lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>
                  {prices[0] ?? 'No USDC price yet'}
                </Typography>
                {prices[1] && <Typography variant="body2" color="text.secondary">or {prices[1]}</Typography>}
              </Box>
              {marketplace ? (
                <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }}>
                  {isDeliverySale(sale) ? (
                    <Chip size="small" variant="outlined" icon={<LocalShippingIcon />} label="On its way to a buyer" />
                  ) : (
                    <>
                      <Chip size="small" color="secondary" variant="outlined" icon={<HandshakeIcon />} label="Pay on handover" sx={{ fontWeight: 700 }} />
                      <SaleCountdown createdTs={sale.createdTs} windowSecs={sale.windowSecs} hideClosed label="Seller ready" />
                    </>
                  )}
                </Stack>
              ) : (
                <Box>
                  <SaleCountdown createdTs={sale.createdTs} windowSecs={sale.windowSecs} />
                </Box>
              )}
            </Stack>
          )}
        </Box>
      </CardActionArea>
      {seller && (
        <Typography variant="body2" color="text.secondary" sx={{ px: 2, pb: 1.75, pt: 0.25, mt: actions ? 0 : 'auto', overflowWrap: 'anywhere' }}>
          Sold by{' '}
          <Link href={profileHref(seller.wallet)} sx={{ fontWeight: 700 }}>
            {seller.name}
          </Link>
        </Typography>
      )}
      {actions && <Box sx={{ px: 2, pb: 2, pt: 1, mt: 'auto' }}>{actions}</Box>}
    </GlassCard>
  )
}

/** Responsive product grid: 1 column on phones, 2 to 4 on wider screens. */
export function ItemGrid({ children }: { children: ReactNode }) {
  return (
    <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', md: 'repeat(3, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' } }}>
      {children}
    </Box>
  )
}
