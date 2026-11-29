import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Alert, Box, Chip, CircularProgress, Link, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import EventIcon from '@mui/icons-material/Event'
import GroupsIcon from '@mui/icons-material/Groups'
import HandshakeIcon from '@mui/icons-material/Handshake'
import LocalOfferIcon from '@mui/icons-material/LocalOffer'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import MemoryIcon from '@mui/icons-material/Memory'
import MovieCreationOutlinedIcon from '@mui/icons-material/MovieCreationOutlined'
import NfcIcon from '@mui/icons-material/Nfc'
import PersonIcon from '@mui/icons-material/Person'
import StorefrontIcon from '@mui/icons-material/Storefront'
import VerifiedIcon from '@mui/icons-material/Verified'
import { useWallet } from '@solana/wallet-adapter-react'
import { useSession } from '../auth/session'
import { AddrLink } from '../components/AddrLink'
import { BuyFlow } from '../components/BuyFlow'
import { noUsdcPrice, payLabels } from '../components/buy/prices'
import { SaleWindowRow } from '../components/buy/SaleWindowRow'
import { WhatsAppButton } from '../components/buy/WhatsAppButton'
import { GlassCard, ItemHero, MetaList, MetaRow, PillButton, SectionHeader, useItemBackdrop } from '../components/design'
import { ItemPhoto } from '../components/ItemPhoto'
import { PaymentList } from '../components/PaymentList'
import { PhotoButton } from '../components/PhotoButton'
import { OptionCard } from '../components/OptionCard'
import { OrderForm } from '../components/order/OrderForm'
import { Model3dMeta, Model3dView } from '../components/scan3d/Model3d'
import { Scan3dCard } from '../components/scan3d/Scan3dCard'
import { Banner } from '../components/StatusBits'
import { Timeline } from '../components/Timeline'
import { hasModel, useItem3d } from '../hooks/use3dModel'
import { useData } from '../hooks/useData'
import { mpesaEnabled, useHealth } from '../hooks/useHealth'
import { useMyOrders } from '../hooks/useOrders'
import { go, hrefTo, orderHref, profileHref, sellHref, shortHref } from '../hooks/useRoute'
import { apiSellerContact } from '../lib/api'
import { useSaleClock } from '../lib/clock'
import { fetchReceiptsForItem } from '../lib/chain/queries'
import { fmtDate, fmtTs } from '../lib/format'
import { shorten } from '../lib/explorer'
import { catLabel } from '../lib/listing'
import type { ItemView, ReceiptRef, SaleView } from '../lib/model'
import { issuerMaySetPhoto } from '../lib/photo'
import { usePhotoKnown } from '../lib/photoState'
import { parseKey } from '../lib/pubkey'
import { historyOf, issuerOf, itemAt, saleOf } from '../lib/selectors'
import { walletName } from '../lib/sellerProfile'
import { buyerPayStep } from '../lib/orderView'
import { SALE_WINDOW, buyerAllowed, isDeliverySale } from '../lib/sale'
import { verdictOf } from '../lib/verdict'

export default function ItemPage({ params }: { params: URLSearchParams }) {
  const a = params.get('a') ?? ''
  const key = parseKey(a)
  const { program, items, sales, issuers, records, loaded, error } = useData()
  const { publicKey } = useWallet()
  const session = useSession()
  const [receipts, setReceipts] = useState<{ item: string; list: ReceiptRef[] } | null>(null)
  // the listing just bought: the buy box stays (with its "the item is yours") after the Sale account is closed
  const [bought, setBought] = useState<SaleView | null>(null)
  // the photo area shows the photo or, when the item has one, its 3D model (#/item?a=..&view=3d opens on the model).
  // null: nobody picked yet, so an item with a model but no photo opens on the model rather than on a blank tile.
  const [tab, setTab] = useState<'photo' | '3d' | null>(() => (params.get('view') === '3d' ? '3d' : null))
  const health = useHealth()
  const mpesaOn = mpesaEnabled(health)
  const photoRef = useRef<HTMLDivElement>(null)

  const item = key ? itemAt(items, key) : undefined
  const mpesaSales = item ? historyOf(records, item.address).filter((r) => r.kind === 'SaleMpesa').length : 0

  // the blurred photo behind the page: red for a stolen item, amber for a link to no registered item
  useItemBackdrop(key ? key.toBase58() : null, item?.stolen ? 'error' : loaded && key && !item ? 'warning' : undefined)

  // M-Pesa receipts spent on this item (one getProgramAccounts call, only when there is an M-Pesa sale to explain)
  const valid = !!key
  useEffect(() => {
    if (!valid || !mpesaSales) return
    let alive = true
    fetchReceiptsForItem(program, a)
      .then((list) => alive && setReceipts({ item: a, list }))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [a, valid, program, mpesaSales])

  // the owner (or the issuer, while it may still set the photo) manages the 3D scan: same rule as the API
  const manages =
    !!publicKey && !!item && (item.owner.equals(publicKey) || (item.issuer.equals(publicKey) && issuerMaySetPhoto(item, issuerOf(issuers, item.issuer))))
  const model3d = useItem3d(key ? a : null, manages)
  // whether the item's photo loaded (true) or 404'd (false); undefined until ItemPhoto has tried
  const photoKnown = usePhotoKnown(key ? key.toBase58() : '')

  const back = (
    <Box>
      <PillButton emphasis="quiet" href={hrefTo('shop')} startIcon={<ArrowBackIcon />} sx={{ ml: -1 }}>Marketplace</PillButton>
    </Box>
  )

  if (!key) return <Alert severity="warning">This link does not point to an item.</Alert>
  if (!loaded)
    return (
      <Stack spacing={2} sx={{ alignItems: 'center', py: 6 }}>
        {error ? <Alert severity="warning">Could not read the chain: {error}</Alert> : <CircularProgress />}
      </Stack>
    )
  if (!item)
    return (
      <Stack spacing={2}>
        {back}
        <GlassCard padding="lg" tone="warning">
          <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
            <Typography variant="h5" component="h1">Item not found</Typography>
            <Typography color="text.secondary">This item is not registered on TagiFi (or the link is wrong).</Typography>
            <PillButton emphasis="key" onClick={() => go('shop')}>Back to the Marketplace</PillButton>
          </Stack>
        </GlassCard>
      </Stack>
    )

  const k = item.address.toBase58()
  const sale = saleOf(sales, item.address) ?? bought ?? undefined
  const issuer = issuerOf(issuers, item.issuer)
  const history = historyOf(records, item.address)
  const mine = !!publicKey && item.owner.equals(publicKey)
  // same rule as POST /api/photo (photoRole in app/api/_lib/photo.ts)
  const isIssuer = !!publicKey && item.issuer.equals(publicKey) && issuerMaySetPhoto(item, issuer)
  const verdict = verdictOf(item, issuer)
  const model = hasModel(model3d.view) ? model3d.view : null
  const show3d = !!model && (tab === '3d' || (tab === null && photoKnown === false))
  const listed = !!sale && !item.stolen && !bought
  // WhatsApp: a signed-in viewer who is not the seller (the API refuses the seller with OWN_ITEM anyway)
  const sellerSelf = mine || (!!sale && session.account?.wallet === sale.seller.toBase58())
  const canMessage = listed && session.enabled && session.authenticated && !sellerSelf

  // The item's secondary actions: normal pills in one row under the buy card (the key action stays in the card).
  const actions: ReactNode[] = []
  if (canMessage)
    actions.push(<WhatsAppButton key="wa" who="seller" label="Message the seller on WhatsApp" load={() => apiSellerContact(k)} next={`item?a=${encodeURIComponent(k)}`} />)
  // a 15 s vertical video from the item's on-chain facts (#/short); only a GENUINE item gets one (lib/short/captions.ts).
  // It is a seller's tool: only the owner (or the issuer, while it may still set the photo) sees it, never a buyer.
  if (verdict === 'genuine' && (mine || isIssuer))
    actions.push(
      <PillButton key="promo" startIcon={<MovieCreationOutlinedIcon />} href={shortHref(k)}>
        Make a promo video
      </PillButton>,
    )

  const media = (
    <Box ref={photoRef} sx={{ scrollMarginTop: { xs: 140, sm: 128 } }}>
      {show3d && model ? (
        <Model3dView view={model} name={item.name} ratio="1 / 1" />
      ) : (
        <ItemPhoto item={k} category={item.category} name={item.name} eager iconSize={96} ratio="1 / 1" />
      )}
    </Box>
  )
  const toggle3d = model && (
    <ToggleButtonGroup
      exclusive
      size="small"
      value={show3d ? '3d' : 'photo'}
      onChange={(_, v: 'photo' | '3d' | null) => v && setTab(v)}
      aria-label="Show the photo or the 3D model"
      sx={(t) => ({
        bgcolor: alpha(t.palette.background.paper, 0.82),
        backdropFilter: 'blur(8px)',
        borderRadius: 999,
        '& .MuiToggleButton-root': { px: 1.75, py: 0.25, fontWeight: 700, textTransform: 'none', border: 0, borderRadius: 999 },
      })}
    >
      <ToggleButton value="photo">Photo</ToggleButton>
      <ToggleButton value="3d">3D</ToggleButton>
    </ToggleButtonGroup>
  )

  const about = (
    <Box>
      <SectionHeader variant="label" title="About this item" />
      <MetaList>
        <MetaRow
          icon={<StorefrontIcon />}
          label="Issued by"
          value={<Link href={profileHref(item.issuer.toBase58())}>{issuer?.name ?? shorten(item.issuer.toBase58())}</Link>}
          action={
            issuer?.approved ? (
              <Chip size="small" color="success" variant="outlined" icon={<VerifiedIcon />} label="approved" />
            ) : (
              <Chip size="small" color="warning" variant="outlined" label="not approved" />
            )
          }
        />
        <MetaRow
          icon={<PersonIcon />}
          label="Owner"
          value={
            <>
              <Link href={profileHref(item.owner.toBase58())} sx={issuerOf(issuers, item.owner) ? undefined : { fontFamily: 'monospace' }}>
                {walletName(issuers, item.owner)}
              </Link>
              {mine && ' (you)'}
            </>
          }
        />
        <MetaRow icon={<GroupsIcon />} label="Owners so far" value={Math.max(1, item.transferCount)} />
        <MetaRow icon={<EventIcon />} label="Registered" value={fmtTs(item.registeredTs)} />
        <MetaRow icon={<MemoryIcon />} label="Item record" value={<><AddrLink address={k} /> · chip {shorten(item.chipHash, 6)}</>} />
      </MetaList>
    </Box>
  )

  return (
    <Stack spacing={3}>
      {back}

      <ItemHero
        media={media}
        mediaOverlay={toggle3d || undefined}
        eyebrow={item.category.trim() ? <Chip variant="outlined" label={catLabel(item.category)} /> : undefined}
        title={item.name}
        subtitle={`Issued by ${issuer?.name ?? shorten(item.issuer.toBase58())}`}
        aside={
          <Stack spacing={2.5}>
            {show3d && model && <Model3dMeta view={model} manager={mine || isIssuer} />}
            {(mine || isIssuer) && (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                <PhotoButton item={k} name={item.name} />
                <Typography variant="body2" color="text.secondary">
                  {mine ? 'You own this item.' : 'You issued this item.'} Only the owner can set its photo, and the approved issuer
                  until the item first changes hands.
                </Typography>
              </Stack>
            )}
            {about}
          </Stack>
        }
      >
        <Stack spacing={2}>
          {verdict === 'stolen' ? (
            <Banner dense kind="stolen" title="STOLEN" sub={`Reported stolen on ${fmtDate(item.stolenTs)}. Do not buy this item. Contact the police.`} />
          ) : verdict === 'genuine' ? (
            <Banner dense kind="genuine" title="GENUINE" sub="Registered by an approved shop. Scan its chip to prove the item in front of you is this one." />
          ) : (
            <Banner dense kind="unknown" title="ISSUER NOT APPROVED" sub="Registered by an issuer the TagiFi admin has not approved. Treat it with care." />
          )}

          {sale && !item.stolen ? (
            <GlassCard label={mine ? 'Your listing' : 'Buy'} padding="lg">
              <BuyBox item={item} sale={sale} mine={mine} mpesaOn={mpesaOn} onPurchased={() => setBought(sale)} bought={!!bought} />
            </GlassCard>
          ) : (
            !item.stolen && (
              <GlassCard padding="lg">
                <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
                  <Typography sx={{ fontWeight: 600 }}>Not for sale</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {mine ? `Sell it in person: the buyer scans the chip and pays within ${SALE_WINDOW.long}.` : 'This item is not for sale right now.'}
                  </Typography>
                  {mine && <PillButton emphasis="key" href={sellHref(k)}>Sell it</PillButton>}
                </Stack>
              </GlassCard>
            )
          )}

          {actions.length > 0 && (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: { sm: 'flex-start' } }} aria-label="More actions">
              {actions}
            </Stack>
          )}
        </Stack>
      </ItemHero>

      {(mine || isIssuer) && (
        <Scan3dCard
          key={k}
          item={k}
          model={model3d.view}
          mode={health?.mode.scan3d}
          startOpen={params.get('scan3d') === '1'}
          onFinished={(scanId) => void model3d.reload(scanId)}
          onView={() => {
            setTab('3d')
            photoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }}
        />
      )}

      <Box sx={{ display: 'grid', gap: 3, gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) minmax(0, 1fr)' }, alignItems: 'start' }}>
        <GlassCard padding="lg">
          <SectionHeader title="Authenticity chain" subtitle="Every owner since the issuer registered the chip, recorded on Solana." />
          <Timeline records={history} />
        </GlassCard>
        <GlassCard padding="lg">
          <SectionHeader title="Payments" subtitle="How the last sales were paid." />
          <PaymentList records={history} receipts={receipts?.item === a ? receipts.list : []} />
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 2, pt: 2, borderTop: 1, borderColor: 'divider' }}>
            USDC is paid and ownership moves in one atomic Solana transaction, wallet to wallet.
            {(mpesaOn || mpesaSales > 0) && (
              <> M-Pesa is paid off-chain; TagiFi&apos;s payment oracle confirms it and the program accepts each receipt once.</>
            )}
          </Typography>
        </GlassCard>
      </Box>
    </Stack>
  )
}

/**
 * The buy box of a listed item: the buyer pays on handover, so the page offers "Meet the seller" (in person: the
 * seller scans the chip, the buyer scans and pays) and "Order with delivery" (an order; paid at the door). While the
 * seller has an in-person sale open, it is the buy flow itself.
 */
function BuyBox({ item, sale, mine, bought, mpesaOn, onPurchased }: { item: ItemView; sale: SaleView; mine: boolean; bought: boolean; mpesaOn: boolean; onPurchased: () => void }) {
  const { publicKey } = useWallet()
  const { open } = useSaleClock(sale)
  const delivery = isDeliverySale(sale)
  const { orders } = useMyOrders('buyer')
  const myOrder = orders.find((o) => o.item === item.address.toBase58() && !['delivered', 'cancelled', 'returned'].includes(o.state))
  const [choice, setChoice] = useState<'meet' | 'deliver' | null>(null)
  const mode = choice ?? (open && !delivery ? 'meet' : null)
  const prices = payLabels(sale, mpesaOn)

  // The seller, a buyer who just paid, or a reserved buyer paying at the door: the buy flow as it is. Both BuyFlows
  // below share a key: buying moves this box to this branch (bought), and the key keeps the same BuyFlow mounted with
  // its "The item is yours", instead of a fresh one asking for payment again.
  if (mine || bought || (delivery && publicKey && buyerAllowed(sale, publicKey))) {
    // a delivery order's M-Pesa payment already under way (or confirmed): pick it up rather than charge again
    const resume = delivery && myOrder && !mine && !bought ? buyerPayStep(myOrder, { ownerMoved: false, bought: false, payNow: true }).resumeCheckoutId : undefined
    return (
      <Stack spacing={2}>
        {delivery && myOrder && !mine && !bought && (
          <Alert severity="info" action={<PillButton emphasis="quiet" size="small" href={orderHref(myOrder.id)}>Order</PillButton>}>
            This is your delivery order. Pay when the courier is at your door.
          </Alert>
        )}
        <BuyFlow key="buyflow" item={item} sale={sale} onPurchased={onPurchased} resumeCheckoutId={resume} />
      </Stack>
    )
  }
  if (delivery) return <Alert severity="info">This item is on its way to the buyer of a delivery order.</Alert>
  if (myOrder)
    return (
      <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
        <Typography color="text.secondary">You ordered this item for delivery. You pay when the courier is at your door.</Typography>
        <PillButton emphasis="key" href={orderHref(myOrder.id)}>View your order</PillButton>
      </Stack>
    )

  const howPay = mpesaOn ? 'pay with M-Pesa' : 'pay in USDC from your wallet'
  const noUsdc = noUsdcPrice(sale, mpesaOn)
  // every part is a direct child of this Stack (no fragments), so the keyed BuyFlow survives the move to the branch above
  return (
    <Stack spacing={2.5}>
      <MetaList>
        <MetaRow
          icon={<LocalOfferIcon />}
          order="value-first"
          value={
            <Box component="span" sx={{ fontSize: '1.6rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
              {prices[0] ?? 'No USDC price'}
            </Box>
          }
          label={prices[1] ? `or ${prices[1]}` : 'Price'}
        />
        {/* the buy flow below has its own "Pay now" clock */}
        {!noUsdc && !(mode === 'meet' && open) && <SaleWindowRow sale={sale} />}
      </MetaList>
      {noUsdc && <Alert severity="warning">This listing has no USDC price yet, and payments here are in USDC only. Ask the seller to add one.</Alert>}
      {!noUsdc && (
        <Box>
          <Typography variant="h6" component="h2">Pay on handover</Typography>
          <Typography variant="body2" color="text.secondary">
            You pay only when you hold the item: you scan its chip, {howPay}, and ownership moves to you.
          </Typography>
        </Box>
      )}
      {!noUsdc && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} role="radiogroup" aria-label="How to get it">
          <OptionCard selected={mode === 'meet'} onClick={() => setChoice('meet')} icon={<HandshakeIcon />} title="Meet the seller" sub="See it, scan the chip, pay there." />
          <OptionCard selected={mode === 'deliver'} onClick={() => setChoice('deliver')} icon={<LocalShippingIcon />} title="Order with delivery" sub="A courier brings it; pay at the door." />
        </Stack>
      )}
      {!noUsdc &&
        mode === 'meet' &&
        (open ? (
          <BuyFlow key="buyflow" item={item} sale={sale} onPurchased={onPurchased} hidePrice />
        ) : (
          <Stack spacing={1.5}>
            <Typography variant="body2" color="text.secondary">
              When you meet, the seller scans the chip to start a {SALE_WINDOW.adj} sale. Then you scan the chip with your phone and
              pay. The chip proves this is the item, and that it is not stolen.
            </Typography>
            <PillButton emphasis="key" startIcon={<NfcIcon />} onClick={() => go('scan')} fullWidth>
              I am with the seller: scan the chip
            </PillButton>
          </Stack>
        ))}
      {!noUsdc && mode === 'deliver' && <OrderForm item={item} sale={sale} />}
    </Stack>
  )
}
