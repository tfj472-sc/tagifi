import { useState } from 'react'
import { Alert, Box, Button, ButtonBase, Chip, CircularProgress, Stack, Typography } from '@mui/material'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import NfcIcon from '@mui/icons-material/Nfc'
import PersonIcon from '@mui/icons-material/Person'
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong'
import { useWallet } from '@solana/wallet-adapter-react'
import type { PublicKey } from '@solana/web3.js'
import { payLabels } from '../components/buy/prices'
import { ConnectPrompt } from '../components/ConnectPrompt'
import { GlassCard, MetaList, MetaRow, PillButton, SectionHeader, useItemBackdrop } from '../components/design'
import { ItemPhoto } from '../components/ItemPhoto'
import { SaleCountdown } from '../components/SaleCountdown'
import { PendingSale } from '../components/sell/PendingSale'
import { SellForm } from '../components/sell/SellForm'
import type { SellTerms } from '../components/sell/SellForm'
import { TapDialog } from '../components/TapDialog'
import { useActions } from '../hooks/useActions'
import { useData } from '../hooks/useData'
import { useMpesaEnabled } from '../hooks/useHealth'
import { useNotify } from '../hooks/useNotify'
import { useOwnerWatch } from '../hooks/useOwnerWatch'
import { go, orderHref } from '../hooks/useRoute'
import { useRunner } from '../hooks/useRunner'
import { apiOrderArm } from '../lib/api'
import type { TapResult } from '../lib/api'
import { friendlyError } from '../lib/errors'
import { shorten } from '../lib/explorer'
import { catLabel, priceLabels } from '../lib/listing'
import type { ItemView, RecordView, SaleView } from '../lib/model'
import { SALE_WINDOW, reopenPrices, saleWindowWords } from '../lib/sale'
import { historyOf, itemAt, ownedBy, saleOf } from '../lib/selectors'
import { isFreshTap } from '../lib/tapPolicy'

/** The price a sale was paid at: the USDC price for a wallet purchase, the KES price for M-Pesa. */
const paidLabels = (r: Pick<RecordView, 'kind' | 'priceKes' | 'priceUsdc'>): string[] => {
  const usdc = priceLabels({ priceKes: 0n, priceUsdc: r.priceUsdc })
  const kes = priceLabels({ priceKes: r.priceKes, priceUsdc: 0n })
  const one = r.kind === 'SaleUsdc' ? usdc : r.kind === 'SaleMpesa' ? kes : []
  return one.length ? one : priceLabels(r)
}

/** What the next Sell tap is for: a new listing with the chosen terms, or reopening the listing as it is. */
type Pending = { kind: 'terms'; terms: SellTerms } | { kind: 'reopen' }

/**
 * #/sell (?item=<item>&order=<order id>): the seller's side of a one-to-one sale.
 * 1. pick the item (from My items, or by scanning its chip, which is also the Sell tap)
 * 2. in person (10 min, anyone who scans pays) or delivery (24 h, reserved for an order's buyer), and the price
 * 3. scan the chip (Sell tap) -> list_for_sale (relist when it is listed already)
 * 4. the pending screen: "Ready - ask the buyer to scan the chip", countdown, cancel, reopen; "Sold" when ownership moves.
 */
export default function SellPage({ params }: { params: URLSearchParams }) {
  const { publicKey } = useWallet()
  const { items, sales, records, loaded, error } = useData()
  const [picked, setPicked] = useState<string | null>(() => params.get('item'))
  const presetOrder = params.get('order')

  if (!publicKey)
    return (
      <Stack spacing={2}>
        <SellHeader />
        <ConnectPrompt what="sell your items" />
      </Stack>
    )
  if (!loaded)
    return (
      <Stack spacing={2} sx={{ alignItems: 'center', py: 6 }}>
        {error ? <Alert severity="warning">Could not read the chain: {error}</Alert> : <CircularProgress />}
      </Stack>
    )

  const item = picked ? itemAt(items, picked) : undefined
  return (
    <SellFlow
      key={publicKey.toBase58()}
      me={publicKey}
      item={item}
      pickedAddr={picked}
      sale={item ? saleOf(sales, item.address) : undefined}
      mine={ownedBy(items, publicKey).filter((i) => !i.stolen)}
      sales={sales}
      lastRecord={item ? historyOf(records, item.address)[0] : undefined}
      presetOrder={presetOrder}
      onPick={setPicked}
    />
  )
}

function SellHeader() {
  return (
    <Box>
      <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 30, sm: 38 }, lineHeight: 1.1 }}>Sell</Typography>
      <Typography color="text.secondary" sx={{ maxWidth: 680, mt: 0.75 }}>
        Meet the buyer, scan your item’s chip to start the sale, and let them scan it to pay. Ownership moves only when they have paid.
      </Typography>
    </Box>
  )
}

interface FlowProps {
  me: PublicKey
  item: ItemView | undefined
  pickedAddr: string | null
  sale: SaleView | undefined
  mine: ItemView[]
  sales: SaleView[]
  /** The item's newest TransferRecord (the sale, once it is sold). */
  lastRecord: RecordView | undefined
  presetOrder: string | null
  onPick: (item: string | null) => void
}

function SellFlow({ me, item, pickedAddr, sale, mine, sales, lastRecord, presetOrder, onPick: pickItem }: FlowProps) {
  const act = useActions()
  const notify = useNotify()
  const mpesaOn = useMpesaEnabled()
  const { busy, tx, run } = useRunner()
  const [held, setHeld] = useState<TapResult | null>(null) // the Sell tap from picking the item by scanning
  const [pickScan, setPickScan] = useState(false)
  // arming a marketplace order (#/sell?order=) replaces the item's current listing: start with the form
  const [editing, setEditing] = useState(() => !!presetOrder)
  const [opening, setOpening] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const [soldSeen, setSold] = useState<{ buyer: string; prices: string[]; name: string } | null>(null)
  const onPick = (x: string | null) => {
    setEditing(false)
    setSold(null)
    setOpening(false)
    pickItem(x)
  }
  const meStr = me.toBase58()
  const itemStr = item?.address.toBase58() ?? ''
  const isMine = !!item && item.owner.equals(me) && !item.stolen
  const lastSaleKind = lastRecord?.kind
  // sold by me: seen by the watcher at once, or read from the chain data (its newest record is my sale)
  const soldByMe =
    !!item && !item.owner.equals(me) && !!lastRecord && lastRecord.from.equals(me) && (lastRecord.kind === 'SaleMpesa' || lastRecord.kind === 'SaleUsdc')
  const sold =
    soldSeen ??
    (soldByMe && item && lastRecord ? { buyer: lastRecord.to.toBase58(), prices: paidLabels(lastRecord), name: item.name } : null)
  const listed = isMine && !!sale && sale.seller.equals(me)
  // "Opening the sale…" lasts until the new listing is seen; a later loss of the listing (cancel) shows the form
  if (opening && listed) setOpening(false)
  const showPending = listed && !editing && !sold
  // the picked item's photo, blurred behind the page (green once it is sold)
  useItemBackdrop(itemStr || null, sold ? 'success' : undefined)

  // the pending screen sees the sale as soon as ownership moves
  useOwnerWatch(itemStr || meStr, meStr, showPending, (buyer) => {
    if (item && sale) setSold({ buyer, prices: payLabels(sale, mpesaOn).length ? payLabels(sale, mpesaOn) : priceLabels(sale), name: item.name })
  })

  /** Wallet-only and the listing has no USDC price: reopening would list what nobody can pay, so open the form. */
  const askUsdcPrice = () => {
    setEditing(true)
    notify('Add a USDC price: buyers pay in USDC from their wallet.', 'info')
  }

  /** Send list_for_sale (or cancel + list) with this Sell tap. */
  const list = async (t: TapResult, p: Pending) => {
    if (!item) return
    // reopen: the listing's terms; wallet-only without its KES price (reopenPrices)
    const again = p.kind === 'reopen' && sale ? reopenPrices(sale, mpesaOn) : null
    if (p.kind === 'reopen' && !again) return askUsdcPrice()
    const terms = p.kind === 'terms' ? p.terms : sale && again && { windowSecs: sale.windowSecs, ...again, reservedBuyer: sale.reservedBuyer, order: null }
    if (!terms) return
    const a = { tap: t, priceUsdc: terms.priceUsdc, priceKes: terms.priceKes, windowSecs: terms.windowSecs, reservedBuyer: terms.reservedBuyer }
    const words = saleWindowWords({ createdTs: 0, windowSecs: terms.windowSecs })
    const sig = await tx(p.kind === 'reopen' ? 'reopen' : 'list', () => (sale ? act.relist(item.address, a) : act.listForSale(item.address, a)), `Sale open for ${words.long}.`)
    setHeld(null)
    if (!sig) return
    setEditing(false)
    setOpening(true)
    const order = p.kind === 'terms' ? p.terms.order : null
    if (order) {
      const armed = await run('arm', () => apiOrderArm(order.id))
      if (armed) {
        notify('Delivery armed. Book the courier next.', 'success')
        window.location.hash = orderHref(order.id)
      }
    }
  }

  /** Use the Sell tap already held (picked by scanning, still fresh), else ask for one. */
  const withSellTap = (p: Pending) => {
    if (held && held.item === itemStr && isFreshTap(held)) return void list(held, p)
    setPending(p)
  }

  if (sold)
    return (
      <Stack spacing={2}>
        <GlassCard raised padding="lg" tone="success" role="status" sx={{ textAlign: 'center', borderWidth: 2 }}>
          {item && (
            <Box sx={{ width: 96, mx: 'auto', mb: 1.5, borderRadius: '16px', overflow: 'hidden' }}>
              <ItemPhoto item={itemStr} category={item.category} name={item.name} iconSize={36} eager />
            </Box>
          )}
          <CheckCircleIcon color="success" sx={{ fontSize: 64 }} />
          <Typography variant="h3" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 36, sm: 46 }, lineHeight: 1.1 }}>Sold</Typography>
          <Typography variant="h6" component="p" sx={{ mt: 1 }}>{sold.name} · {sold.prices[0]}</Typography>
          <Typography color="text.secondary" sx={{ mt: 1, maxWidth: 520, mx: 'auto' }}>
            Paid{lastSaleKind === 'SaleMpesa' ? ' with M-Pesa' : lastSaleKind === 'SaleUsdc' ? ' in USDC (to your wallet)' : ''}. Ownership moved to the buyer on Solana: you can hand the item over.
          </Typography>
          <MetaList sx={{ mt: 2.5, textAlign: 'left', maxWidth: 360, mx: 'auto' }}>
            <MetaRow icon={<PersonIcon />} label="New owner" value={shorten(sold.buyer)} />
            <MetaRow icon={<ReceiptLongIcon />} label="Price" value={sold.prices.join(' or ')} />
          </MetaList>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 3, justifyContent: 'center' }}>
            <PillButton emphasis="key" onClick={() => onPick(null)}>Sell another item</PillButton>
            <PillButton onClick={() => go('items')}>My items</PillButton>
          </Stack>
        </GlassCard>
      </Stack>
    )

  const tapDialogs = (
    <>
      {pending && item && (
        <TapDialog
          open
          title={pending.kind === 'reopen' ? 'Scan the chip to reopen the sale' : 'Scan the chip to start the sale'}
          hint="Hold your phone to the item’s NFC chip now. Your scan proves you have the item with you and opens the sale; the buyer then scans the chip to pay."
          action="Sell"
          actor={meStr}
          item={itemStr}
          fees={sale ? 'relist' : 'list'}
          onClose={() => setPending(null)}
          onTap={async (t) => {
            const p = pending
            setPending(null)
            await list(t, p)
          }}
        />
      )}
      <TapDialog
        open={pickScan}
        title="Scan the chip of the item you sell"
        hint="Hold your phone to the item’s NFC chip. This picks the item and already counts as your Sell scan."
        action="Sell"
        actor={meStr}
        // the item (listed already or not) is known only after this tap: the cheaper of the two
        fees="relist"
        onClose={() => setPickScan(false)}
        onTap={(t) => {
          setHeld(t)
          onPick(t.item)
        }}
      />
    </>
  )

  // 1. pick the item
  if (!pickedAddr || (!item && !held))
    return (
      <Stack spacing={2.5}>
        <SellHeader />
        {pickedAddr && <Alert severity="warning">That item is not registered (or the link is wrong). Pick one of your items.</Alert>}
        <GlassCard padding="lg" sx={{ textAlign: { xs: 'center', sm: 'left' } }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: 'center' }}>
            <Box aria-hidden sx={{ width: 56, height: 56, flexShrink: 0, borderRadius: '50%', display: 'grid', placeItems: 'center', bgcolor: 'secondary.main', color: 'secondary.contrastText' }}>
              <NfcIcon sx={{ fontSize: 30 }} />
            </Box>
            <Box sx={{ flexGrow: 1, minWidth: 0 }}>
              <Typography sx={{ fontWeight: 700, fontSize: 19 }}>With the buyer now?</Typography>
              <Typography variant="body2" color="text.secondary">Scan the item’s chip: that picks the item and counts as your Sell scan.</Typography>
            </Box>
            <PillButton emphasis="key" startIcon={<NfcIcon />} onClick={() => setPickScan(true)} sx={{ width: { xs: '100%', sm: 'auto' }, flexShrink: 0 }}>
              Scan the item’s chip
            </PillButton>
          </Stack>
        </GlassCard>
        <Box>
          <SectionHeader variant="label" title="Or pick one of your items" />
          {mine.length ? (
            <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' } }}>
              {mine.map((it) => {
                const s = saleOf(sales, it.address)
                return (
                  <GlassCard key={it.address.toBase58()} padding="none" sx={{ overflow: 'hidden' }}>
                    <ButtonBase
                      onClick={() => onPick(it.address.toBase58())}
                      sx={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 1.5, p: 1.25, textAlign: 'left', '&:hover': { bgcolor: 'action.hover' } }}
                    >
                      <Box sx={{ width: 64, flexShrink: 0, borderRadius: '12px', overflow: 'hidden' }}>
                        <ItemPhoto item={it.address.toBase58()} category={it.category} name={it.name} iconSize={24} />
                      </Box>
                      <Box sx={{ minWidth: 0 }}>
                        <Typography sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{it.name}</Typography>
                        <Typography variant="body2" color="text.secondary">{catLabel(it.category)}</Typography>
                        {s ? <SaleCountdown createdTs={s.createdTs} windowSecs={s.windowSecs} sx={{ mt: 0.5 }} /> : <Chip size="small" variant="outlined" label="Not listed" sx={{ mt: 0.5 }} />}
                      </Box>
                    </ButtonBase>
                  </GlassCard>
                )
              })}
            </Box>
          ) : (
            <Alert severity="info" action={<Button color="inherit" onClick={() => go('shop')}>Marketplace</Button>}>
              You do not own any registered items yet. A registered shop (issuer) tags an item and registers it to you, or you buy one.
            </Alert>
          )}
        </Box>
        {tapDialogs}
      </Stack>
    )

  if (!item)
    return (
      <Stack spacing={2} sx={{ alignItems: 'center', py: 6 }}>
        <CircularProgress />
        <Typography color="text.secondary">Reading the item…</Typography>
      </Stack>
    )

  const back = (
    <Box>
      <PillButton emphasis="quiet" startIcon={<ArrowBackIcon />} onClick={() => (editing ? setEditing(false) : onPick(null))} sx={{ ml: -1 }}>
        {editing ? 'Back to the sale' : 'Pick another item'}
      </PillButton>
    </Box>
  )

  if (!isMine)
    return (
      <Stack spacing={2}>
        {back}
        <Alert severity={item.stolen ? 'error' : 'warning'}>
          {item.stolen ? `${item.name} is reported stolen: it cannot be sold until you mark it recovered.` : `${item.name} belongs to another wallet. Only its owner can sell it.`}
        </Alert>
      </Stack>
    )

  if (opening && !listed)
    return (
      <Stack spacing={2} sx={{ alignItems: 'center', py: 6 }}>
        <CircularProgress />
        <Typography color="text.secondary">Opening the sale…</Typography>
      </Stack>
    )

  // 4. the pending sale
  if (showPending && sale)
    return (
      <Stack spacing={2}>
        {back}
        <PendingSale
          item={item}
          sale={sale}
          busy={busy}
          onCancel={() => {
            setOpening(false)
            void tx('cancel', () => act.cancelSale(item.address), 'Sale cancelled.')
          }}
          onReopen={() => (reopenPrices(sale, mpesaOn) ? withSellTap({ kind: 'reopen' }) : askUsdcPrice())}
          onEdit={() => setEditing(true)}
        />
        {tapDialogs}
      </Stack>
    )

  // 2-3. terms, then the Sell tap
  return (
    <Stack spacing={2.5}>
      {back}
      <GlassCard sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
        <Box sx={{ width: 76, flexShrink: 0, borderRadius: '14px', overflow: 'hidden' }}>
          <ItemPhoto item={itemStr} category={item.category} name={item.name} iconSize={28} eager />
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="h5" component="h1" sx={{ fontWeight: 800, overflowWrap: 'anywhere', lineHeight: 1.15 }}>Sell {item.name}</Typography>
          <Typography variant="body2" color="text.secondary">{catLabel(item.category)}</Typography>
          {held && <Chip size="small" color="success" icon={<NfcIcon />} label="Chip scanned" sx={{ mt: 0.5 }} />}
        </Box>
      </GlassCard>
      <GlassCard label={listed ? 'Change the sale' : 'Sale terms'} padding="lg">
        <SellForm
          item={item}
          sale={listed ? sale : undefined}
          presetOrderId={presetOrder}
          tapHeld={!!held && held.item === itemStr}
          busy={!!busy}
          me={me}
          onBack={() => (editing ? setEditing(false) : onPick(null))}
          onSubmit={(terms) => {
            try {
              withSellTap({ kind: 'terms', terms })
            } catch (e) {
              notify(friendlyError(e), 'error')
            }
          }}
        />
      </GlassCard>
      <Typography variant="body2" color="text.secondary" sx={{ px: 0.5 }}>
        In person, the buyer has {SALE_WINDOW.long} after your scan. If nobody pays, nothing changes: the item stays yours and you can reopen the sale.
      </Typography>
      {tapDialogs}
    </Stack>
  )
}
