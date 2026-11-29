import { useEffect, useState } from 'react'
import { Alert, Box, Chip, CircularProgress, Stack, Typography } from '@mui/material'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import EventIcon from '@mui/icons-material/Event'
import GroupsIcon from '@mui/icons-material/Groups'
import NfcIcon from '@mui/icons-material/Nfc'
import PersonIcon from '@mui/icons-material/Person'
import RefreshIcon from '@mui/icons-material/Refresh'
import StorefrontIcon from '@mui/icons-material/Storefront'
import { useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import { Banner, ChipSecurity } from '../components/StatusBits'
import { AddrLink } from '../components/AddrLink'
import { Timeline } from '../components/Timeline'
import { BuyFlow } from '../components/BuyFlow'
import { GlassCard, ItemHero, MetaList, MetaRow, PillButton, SectionHeader, useItemBackdrop } from '../components/design'
import { ItemPhoto } from '../components/ItemPhoto'
import { useData } from '../hooks/useData'
import { go, itemHref, sellHref } from '../hooks/useRoute'
import { apiTap } from '../lib/api'
import type { TapResult } from '../lib/api'
import type { SaleView } from '../lib/model'
import { chipLink, chipQuery, scrubChipParams } from '../lib/chip'
import { publishTap } from '../lib/handoff'
import { friendlyError, isServiceError } from '../lib/errors'
import { fetchItemBundle } from '../lib/chain/queries'
import type { ItemBundle } from '../lib/chain/queries'
import { fmtDate, fmtTs } from '../lib/format'
import { catLabel } from '../lib/listing'
import { isPubkey } from '../lib/pubkey'
import { issuerOf, itemAt, saleOf } from '../lib/selectors'
import { verdictOf } from '../lib/verdict'

// A SUN tap works once; StrictMode / re-renders must not consume it twice.
const taps = new Map<string, Promise<TapResult>>()
const checkTap = (q: string) => {
  let p = taps.get(q)
  if (!p) {
    p = apiTap({ url: q, action: 'Check' })
    // An open "tap the chip now" dialog in another tab may be waiting for exactly this tap.
    p.then((t) => publishTap(q, t), () => {})
    taps.set(q, p)
  }
  return p
}

export default function CheckPage({ params }: { params: URLSearchParams }) {
  // Read once: the address bar loses the chip parameters below, and a new chip URL remounts this page (App's key).
  const [query] = useState(() => chipQuery(params.toString()))
  const { program, items, sales, issuers } = useData()
  const { publicKey } = useWallet()
  // service: the API could not check (RPC, store, settings, network), not a verdict on the chip; the tap was not used
  const [res, setRes] = useState<{ q: string; tap?: TapResult; err?: string; service?: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  // keyed by the tapped item, not by chainKey: later refetches swap data in place so BuyFlow (tap, M-Pesa phase) stays mounted
  const [chain, setChain] = useState<{ item: string; data: ItemBundle } | null>(null)
  // the listing just bought: the buy box stays (with its "the item is yours") after the Sale account is closed
  const [bought, setBought] = useState<SaleView | null>(null)

  useEffect(() => {
    if (!query) return
    let alive = true
    checkTap(query).then(
      (tap) => alive && setRes({ q: query, tap }),
      (e) => alive && setRes({ q: query, err: friendlyError(e), service: isServiceError(e) }),
    )
    return () => {
      alive = false
    }
  }, [query, attempt])

  const tap = res?.q === query ? res?.tap : undefined
  const err = res?.q === query ? res?.err : undefined
  const serviceErr = res?.q === query && !!res.service
  // /api/tap refuses a service error before it claims the tap, so the same link can be checked again
  const retry = () => {
    if (query) taps.delete(query)
    setRes(null)
    setAttempt((n) => n + 1)
  }
  // re-read chain state when the shared item list changes (poll) or the tap resolves
  const known = tap ? itemAt(items, tap.item) : undefined
  const listed = tap ? saleOf(sales, tap.item) : undefined
  const knownIssuer = known ? issuerOf(issuers, known.issuer) : undefined
  // a reopened sale keeps its address but gets a new created_ts (a new tap-to-pay window): refetch then too; and when the
  // admin approves or revokes the issuer, which changes the verdict
  const chainKey = tap
    ? `${tap.item}:${items.length}:${known?.owner.toBase58()}:${known?.stolen}:${known?.transferCount}:${listed?.createdTs ?? '-'}:${knownIssuer?.approved ?? '-'}`
    : ''

  // The chip URL is a one-time bearer token (DESIGN.md §8). Once this page has spent its Check, take it out of the
  // address bar: it then stays neither in the history entry nor in what page scripts read as the page URL (Privy's
  // Google login sends window.location.href to Privy as its return address). "Copy link" still has it.
  useEffect(() => {
    if (!tap) return
    const clean = scrubChipParams(window.location.href, { used: tap.item })
    if (clean !== window.location.href) window.history.replaceState(window.history.state, '', clean)
  }, [tap])

  useEffect(() => {
    if (!tap) return
    let alive = true
    ;(async () => {
      const data = await fetchItemBundle(program, new PublicKey(tap.item))
      if (alive) setChain({ item: tap.item, data })
    })().catch(
      // a failed refetch keeps the last good data for this item instead of wiping the page
      () => alive && setChain((prev) => (prev && prev.item === tap.item ? prev : { item: tap.item, data: { item: null, issuer: null, sale: null, records: [] } })),
    )
    return () => {
      alive = false
    }
  }, [tap, program, chainKey])

  // the blurred item photo behind the page: red for a stolen item, amber for a spent or rejected link or an unknown chip
  const shown = chain && tap && chain.item === tap.item ? chain.data : null
  const usedItem = !query ? params.get('used') : null
  useItemBackdrop(
    shown?.item ? shown.item.address.toBase58() : usedItem && isPubkey(usedItem) ? usedItem : null,
    shown?.item?.stolen ? 'error' : !query || err || (shown && !shown.item) ? 'warning' : undefined,
  )

  if (!query) {
    // this page after its chip parameters were removed (reload, back, or the return from a login)
    const used = params.get('used')
    if (used && isPubkey(used))
      return (
        <GlassCard padding="lg" tone="warning">
          <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
            <Typography variant="h5" component="h1">This scan was already checked</Typography>
            <Typography color="text.secondary">Every scan of the chip opens a new link: scan it again to check it or to buy.</Typography>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              <PillButton emphasis="key" startIcon={<NfcIcon />} onClick={() => go('scan')}>Scan again</PillButton>
              <PillButton href={itemHref(used)}>View item page</PillButton>
            </Stack>
          </Stack>
        </GlassCard>
      )
    return (
      <GlassCard padding="lg" tone="warning">
        <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
          <Typography variant="h5" component="h1">No chip data in this link</Typography>
          <Typography color="text.secondary">Scan the chip from the Scan tab.</Typography>
          <PillButton emphasis="key" startIcon={<NfcIcon />} onClick={() => go('scan')}>Scan a chip</PillButton>
        </Stack>
      </GlassCard>
    )
  }
  if (err && serviceErr)
    return (
      <Stack spacing={2}>
        <Banner kind="unknown" title="COULD NOT CHECK" sub="TagiFi could not check this chip right now. This is a problem on our side and says nothing about the chip." />
        <Alert severity="warning">{err}</Alert>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
          <PillButton emphasis="key" startIcon={<RefreshIcon />} onClick={retry}>Try again</PillButton>
          <PillButton startIcon={<NfcIcon />} onClick={() => go('scan')}>Scan again</PillButton>
        </Stack>
      </Stack>
    )
  if (err)
    return (
      <Stack spacing={2}>
        <Banner kind="unknown" title="COULD NOT VERIFY" sub="The tap was rejected" />
        <Alert severity="error">{err}</Alert>
        <PillButton emphasis="key" startIcon={<NfcIcon />} onClick={() => go('scan')}>Scan again</PillButton>
      </Stack>
    )
  const c = chain && tap && chain.item === tap.item ? chain.data : null
  if (!tap || !c)
    return (
      <Stack spacing={2} sx={{ alignItems: 'center', py: 6 }}>
        <CircularProgress />
        <Typography color="text.secondary">Verifying chip…</Typography>
      </Stack>
    )

  const { item, issuer, records } = c
  const sale = c.sale ?? bought
  const verdict = verdictOf(item, issuer)
  const mine = !!publicKey && !!item && item.owner.equals(publicKey)
  const payable = !!item && !!sale && !item.stolen
  const sellable = mine && !sale
  const facts = item && (
    <Box>
      <SectionHeader variant="label" title="About this item" />
      <MetaList>
        <MetaRow icon={<StorefrontIcon />} label="Issued by" value={issuer?.name ?? '?'} action={issuer && !issuer.approved ? <Chip size="small" color="warning" variant="outlined" label="not approved" /> : undefined} />
        <MetaRow icon={<PersonIcon />} label="Owner" value={<><AddrLink address={item.owner.toBase58()} />{mine && ' (you)'}</>} />
        <MetaRow icon={<GroupsIcon />} label="Owners so far" value={Math.max(1, item.transferCount)} />
        <MetaRow icon={<EventIcon />} label="Registered" value={fmtTs(item.registeredTs)} />
      </MetaList>
    </Box>
  )
  // the one key action when there is nothing to pay: sell it (the owner), else open the item page
  const links = item && (
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
      {sellable && <PillButton emphasis="key" href={sellHref(item.address.toBase58())}>Sell it now</PillButton>}
      <PillButton emphasis={payable || sellable ? 'normal' : 'key'} href={itemHref(item.address.toBase58())}>View item page</PillButton>
      {mine && <PillButton onClick={() => go('items')}>Manage this item</PillButton>}
    </Stack>
  )
  const chips = (
    <>
      <ChipSecurity secure={tap.secure} virtual={tap.virtual} />
      <Chip size="small" variant="outlined" label={`Tap #${tap.counter}`} />
      <Chip size="small" variant="outlined" label={`Chip ${tap.chipHash.slice(0, 8)}`} />
    </>
  )

  return (
    <Stack spacing={2.5}>
      {/* same verdict as the item page and the shop badge (lib/verdict.ts): green only for an approved issuer */}
      {verdict === 'unknown' || !item ? (
        <Banner kind="unknown" title="UNKNOWN CHIP" sub="The chip signature is valid, but this chip is not registered on TagiFi. Do not trust it as proof of origin." />
      ) : verdict === 'stolen' ? (
        <Banner kind="stolen" title="STOLEN" sub={`Reported stolen on ${fmtDate(item.stolenTs)}. Do not buy this item. Contact the police.`} />
      ) : verdict === 'genuine' ? (
        <Banner kind="genuine" title="GENUINE" sub="This chip is authentic and registered by an approved issuer." />
      ) : (
        <Banner
          kind="unknown"
          title="ISSUER NOT APPROVED"
          sub="The chip is authentic, but it was registered by an issuer the TagiFi admin has not approved (or has revoked). Treat it with care."
        />
      )}
      {item ? (
        <ItemHero
          media={
            <Box component="a" href={itemHref(item.address.toBase58())} aria-label={`Open the page of ${item.name}`} sx={{ display: 'block' }}>
              {/* square on wide screens; on a phone a shorter cover while paying, so the pay box starts higher */}
              <ItemPhoto item={item.address.toBase58()} category={item.category} name={item.name} eager iconSize={80} ratio="1 / 1" sx={payable ? { aspectRatio: { xs: '4 / 3', md: '1 / 1' } } : undefined} />
            </Box>
          }
          eyebrow={chips}
          title={item.name}
          subtitle={`${catLabel(item.category) || 'Item'} · issued by ${issuer?.name ?? '?'}`}
          aside={
            <Stack spacing={2.5}>
              {payable && facts}
              {payable && links}
            </Stack>
          }
        >
          {/* the call to action sits right under the photo; the details follow */}
          {payable && sale ? (
            <GlassCard label="Buy" padding="lg">
              <BuyFlow item={item} sale={sale} checkTap={{ query, at: tap.at }} onPurchased={() => setBought(sale)} />
            </GlassCard>
          ) : (
            <Stack spacing={2.5}>
              {facts}
              {links}
            </Stack>
          )}
        </ItemHero>
      ) : (
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>{chips}</Stack>
      )}
      <GlassCard padding="md">
        <Typography variant="body2" color="text.secondary">
          Asked to scan this chip in another TagiFi tab (sale, transfer, purchase, registration)? Switch back, it received this scan
          (a registration asks you to confirm it: chip {tap.chipHash.slice(0, 8)}, tap #{tap.counter}).
          In a wallet app&apos;s browser, copy this link and paste it there.{' '}
          <PillButton emphasis="quiet" size="small" startIcon={<ContentCopyIcon />} onClick={() => void navigator.clipboard?.writeText(chipLink(window.location.origin, query))}>
            Copy link
          </PillButton>
        </Typography>
      </GlassCard>
      {item && (
        <GlassCard padding="lg">
          <SectionHeader title="Ownership history" />
          <Timeline records={records} />
        </GlassCard>
      )}
    </Stack>
  )
}
