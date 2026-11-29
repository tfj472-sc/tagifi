import { Alert, Box, Card, CardContent, Chip, Link, Stack, Typography } from '@mui/material'
import { AddrLink } from '../components/AddrLink'
import { ItemPhoto } from '../components/ItemPhoto'
import { Timeline } from '../components/Timeline'
import { useWallet } from '@solana/wallet-adapter-react'
import { ConnectPrompt } from '../components/ConnectPrompt'
import { useData } from '../hooks/useData'
import { useIsAdmin } from '../hooks/useIsAdmin'
import { hrefTo, itemHref } from '../hooks/useRoute'
import { fmtDate } from '../lib/format'
import { catLabel, priceLabels } from '../lib/listing'
import { shorten } from '../lib/explorer'
import { issuerOf, itemAt, saleOf } from '../lib/selectors'

/**
 * #/ledger: every registered item and the latest transfers, for the TagiFi admin only (Config.admin on chain; the tab
 * shows for that wallet only, navTabs.ts). Everyone else sees an item's history on its own page.
 */
export default function LedgerPage() {
  const { publicKey } = useWallet()
  const admin = useIsAdmin()
  const { items, records, sales, issuers, loaded, error } = useData()
  const issuerName = (k: string) => issuerOf(issuers, k)?.name ?? shorten(k)
  const itemOf = (k: string) => itemAt(items, k)

  if (!publicKey) return <ConnectPrompt what="open the ledger (admin wallet only)" />
  if (!loaded) return error ? <Alert severity="warning">Could not read the chain: {error}</Alert> : <Typography color="text.secondary">Loading…</Typography>
  if (!admin)
    return (
      <Alert severity="info">
        The ledger is for the TagiFi admin only. An item’s own page shows its history: tap its chip, or open it from the{' '}
        <Link href={hrefTo('shop')}>Marketplace</Link> or <Link href={hrefTo('items')}>My items</Link>.
      </Alert>
    )

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 28, sm: 34 } }}>Ledger</Typography>
        <Typography color="text.secondary">Every registered item and its owners, read straight from Solana. Admin only.</Typography>
      </Box>
      {error && <Alert severity="warning">Could not read the chain: {error}</Alert>}
      {loaded && !items.length && <Alert severity="info">No items registered yet.</Alert>}
      {items.map((it) => {
        const k = it.address.toBase58()
        const s = saleOf(sales, it.address)
        return (
          <Card key={k} sx={it.stolen ? { borderColor: 'error.main', borderWidth: 2 } : undefined}>
            <Stack direction="row" spacing={2} sx={{ p: { xs: 1.5, sm: 2 }, alignItems: 'center' }}>
              {/* the name below is the accessible link; the thumbnail is a duplicate target for fingers */}
              <Box
                component="a"
                href={itemHref(k)}
                tabIndex={-1}
                aria-hidden
                sx={{ display: 'block', width: { xs: 88, sm: 120 }, flexShrink: 0, borderRadius: 2, overflow: 'hidden' }}
              >
                <ItemPhoto item={k} category={it.category} name={it.name} iconSize={32} />
              </Box>
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                  <Link href={itemHref(k)} variant="h6" underline="hover" color="inherit" sx={{ fontWeight: 800, overflowWrap: 'anywhere' }}>
                    {it.name}
                  </Link>
                  <Chip size="small" label={catLabel(it.category)} />
                  {it.stolen ? <Chip size="small" color="error" label={`STOLEN ${fmtDate(it.stolenTs)}`} /> : <Chip size="small" color="success" label="Active" />}
                  {s && <Chip size="small" color="secondary" label={priceLabels(s).join(' / ')} />}
                </Stack>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                  {issuerName(it.issuer.toBase58())} · owner <AddrLink address={it.owner.toBase58()} /> · {it.transferCount} record{it.transferCount === 1 ? '' : 's'} · chip {shorten(it.chipHash, 6)}
                </Typography>
              </Box>
            </Stack>
          </Card>
        )
      })}
      {records.length > 0 && (
        <Box>
          <Typography variant="h6" component="h2" sx={{ mb: 1 }}>Recent transfers</Typography>
          <Card>
            <CardContent>
              <Stack spacing={2}>
                {records.slice(0, 15).map((r) => {
                  const k = r.item.toBase58()
                  const it = itemOf(k)
                  return (
                    <Box key={r.address.toBase58()}>
                      <Link href={itemHref(k)} variant="body2" underline="hover" sx={{ fontWeight: 700 }}>{it?.name ?? shorten(k)}</Link>
                      <Timeline records={[r]} />
                    </Box>
                  )
                })}
              </Stack>
            </CardContent>
          </Card>
        </Box>
      )}
    </Stack>
  )
}
