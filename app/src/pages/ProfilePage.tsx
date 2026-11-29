import { useMemo } from 'react'
import { Alert, Box, Chip, IconButton, Link, Skeleton, Stack, Tooltip, Typography } from '@mui/material'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import Inventory2OutlinedIcon from '@mui/icons-material/Inventory2Outlined'
import PersonIcon from '@mui/icons-material/Person'
import StorefrontIcon from '@mui/icons-material/Storefront'
import VerifiedIcon from '@mui/icons-material/Verified'
import { useWallet } from '@solana/wallet-adapter-react'
import { GlassCard, IconTile, PillButton, SectionHeader } from '../components/design'
import { ItemCard, ItemGrid } from '../components/ItemCard'
import { useData } from '../hooks/useData'
import { useNotify } from '../hooks/useNotify'
import { go } from '../hooks/useRoute'
import { explorerAddressUrl } from '../lib/explorer'
import { fmtDate } from '../lib/format'
import { parseKey } from '../lib/pubkey'
import { issuerOf } from '../lib/selectors'
import { sellerProfile } from '../lib/sellerProfile'

/** One big number with its label. */
function StatTile({ value, label }: { value: number | string; label: string }) {
  return (
    <GlassCard padding="md" sx={{ minWidth: 0 }}>
      <Typography component="p" sx={{ fontSize: { xs: '2rem', sm: '2.5rem' }, fontWeight: 800, lineHeight: 1.1, fontVariantNumeric: 'tabular-nums' }}>
        {value}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, fontWeight: 600 }}>
        {label}
      </Typography>
    </GlassCard>
  )
}

function Empty({ children }: { children: string }) {
  return (
    <GlassCard padding="lg" sx={{ textAlign: 'center' }}>
      <Inventory2OutlinedIcon sx={{ fontSize: 40, color: 'text.secondary', mb: 0.5 }} />
      <Typography color="text.secondary">{children}</Typography>
    </GlassCard>
  )
}

/**
 * A wallet's public profile (#/u?w=<wallet>): the shop name and "Verified shop" for an approved issuer, what the
 * wallet lists and owns, and its sales count, all read from the chain (lib/sellerProfile.ts). Public like the chip
 * page (auth/gate.ts PUBLIC_ROUTES).
 */
export default function ProfilePage({ params }: { params: URLSearchParams }) {
  const { items, sales, records, issuers, loaded, error } = useData()
  const { publicKey } = useWallet()
  const notify = useNotify()
  const wallet = useMemo(() => parseKey(params.get('w') ?? ''), [params])
  const profile = useMemo(() => (wallet ? sellerProfile(wallet, { items, sales, records, issuers }) : null), [wallet, items, sales, records, issuers])

  if (!wallet || !profile)
    return (
      <GlassCard padding="lg" sx={{ textAlign: 'center', maxWidth: 560, mx: 'auto' }}>
        <Stack spacing={1.5} sx={{ alignItems: 'center' }}>
          <Typography variant="h5" component="h1">Profile not found</Typography>
          <Typography color="text.secondary">This link does not name a valid wallet address.</Typography>
          <PillButton emphasis="key" onClick={() => go('shop')}>Back to the Marketplace</PillButton>
        </Stack>
      </GlassCard>
    )

  const { issuer, stats } = profile
  const you = !!publicKey && publicKey.equals(wallet)
  const tiles: { value: number; label: string }[] = [
    { value: stats.listings, label: stats.listings === 1 ? 'Listing' : 'Listings' },
    { value: stats.owned, label: 'Items owned' },
    { value: stats.sold, label: 'Sold' },
    ...(stats.registered !== null ? [{ value: stats.registered, label: 'Registered' }] : []),
  ]

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(profile.wallet)
      notify('Wallet address copied', 'success')
    } catch {
      notify(`Copy failed. The address: ${profile.wallet}`, 'warning')
    }
  }

  return (
    <Stack spacing={3}>
      <GlassCard padding="lg">
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' } }}>
          <IconTile size={64}>{issuer ? <StorefrontIcon /> : <PersonIcon />}</IconTile>
          <Box sx={{ minWidth: 0, flexGrow: 1 }}>
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Typography variant="h3" component="h1" sx={{ fontSize: { xs: '1.9rem', sm: '2.5rem' }, overflowWrap: 'anywhere' }}>
                {profile.name}
              </Typography>
              {profile.verified && <Chip color="success" icon={<VerifiedIcon />} label="Verified shop" sx={{ fontWeight: 700 }} />}
              {issuer && !issuer.approved && <Chip color="warning" variant="outlined" label="Shop not approved" />}
              {you && <Chip variant="outlined" label="You" />}
            </Stack>
            <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', mt: 0.5, minWidth: 0 }}>
              <Link
                href={explorerAddressUrl(profile.wallet)}
                target="_blank"
                rel="noreferrer"
                aria-label="Wallet address on Solana Explorer"
                sx={{ fontFamily: 'monospace', fontSize: '0.9rem', overflowWrap: 'anywhere', minWidth: 0 }}
              >
                {profile.wallet}
              </Link>
              <Tooltip title="Copy address">
                <IconButton size="small" aria-label="Copy wallet address" onClick={() => void copy()}>
                  <ContentCopyIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Stack>
            {loaded && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                {profile.memberSince ? `Member since ${fmtDate(profile.memberSince)}` : 'No activity on TagiFi yet'}
              </Typography>
            )}
          </Box>
        </Stack>
      </GlassCard>

      {error && <Alert severity="warning">Could not read the chain: {error}</Alert>}

      <Box
        role="list"
        aria-label="Profile numbers"
        sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: `repeat(${tiles.length}, minmax(0, 1fr))` } }}
      >
        {tiles.map((t) => (
          <Box role="listitem" key={t.label} sx={{ minWidth: 0 }}>
            {loaded ? <StatTile value={t.value} label={t.label} /> : <Skeleton variant="rounded" height={104} sx={{ borderRadius: '18px' }} />}
          </Box>
        ))}
      </Box>

      <Box component="section" aria-labelledby="profile-for-sale">
        <SectionHeader id="profile-for-sale" title="For sale" subtitle={you ? 'Your listings, as buyers see them on the Marketplace.' : undefined} />
        {/* not read yet (the provider retries after an error): no "nothing for sale" claim before the chain answered */}
        {!loaded ? (
          <Skeleton variant="rounded" height={240} sx={{ borderRadius: '18px' }} />
        ) : profile.listings.length ? (
          <ItemGrid>
            {profile.listings.map(({ item, sale }) => (
              <ItemCard key={item.address.toBase58()} item={item} sale={sale} issuer={issuerOf(issuers, item.issuer)} marketplace />
            ))}
          </ItemGrid>
        ) : (
          <Empty>{you ? 'You have nothing for sale right now.' : 'Nothing for sale right now.'}</Empty>
        )}
      </Box>

      <Box component="section" aria-labelledby="profile-owned">
        <SectionHeader id="profile-owned" title="Owned items" subtitle="Items this wallet owns that are not for sale." />
        {!loaded ? (
          <Skeleton variant="rounded" height={240} sx={{ borderRadius: '18px' }} />
        ) : profile.unlisted.length ? (
          <ItemGrid>
            {profile.unlisted.map((item) => (
              <ItemCard key={item.address.toBase58()} item={item} issuer={issuerOf(issuers, item.issuer)} />
            ))}
          </ItemGrid>
        ) : (
          <Empty>{stats.owned ? 'Every item this wallet owns is for sale.' : 'No items owned yet.'}</Empty>
        )}
      </Box>
    </Stack>
  )
}
