import { useState } from 'react'
import { Alert, Box, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material'
import SellIcon from '@mui/icons-material/Sell'
import ThreeSixtyIcon from '@mui/icons-material/ThreeSixty'
import NfcIcon from '@mui/icons-material/Nfc'
import { useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import { TapDialog } from '../components/TapDialog'
import { ConnectPrompt } from '../components/ConnectPrompt'
import { PillButton } from '../components/design'
import { ItemCard, ItemGrid } from '../components/ItemCard'
import { PhotoButton } from '../components/PhotoButton'
import { useActions } from '../hooks/useActions'
import { useData } from '../hooks/useData'
import { go, scan3dHref, sellHref } from '../hooks/useRoute'
import { useRunner } from '../hooks/useRunner'
import { useNowSec } from '../lib/clock'
import type { ItemView, SaleView } from '../lib/model'
import { SALE_WINDOW, saleOpen } from '../lib/sale'
import { issuerOf, ownedBy, saleOf as saleOfItem } from '../lib/selectors'

type Dlg = { kind: 'transfer' | 'stolen'; item: ItemView } | null

const spin = (on: boolean) => (on ? <CircularProgress size={16} color="inherit" /> : undefined)

export default function ItemsPage() {
  const { publicKey } = useWallet()
  const { items, sales, issuers, loaded } = useData()
  const act = useActions()
  const { busy, tx } = useRunner()
  const now = useNowSec()
  const [dlg, setDlg] = useState<Dlg>(null)
  const [tapOpen, setTapOpen] = useState(false)
  // dialog fields
  const [to, setTo] = useState('')
  const [ob, setOb] = useState('')

  if (!publicKey) return <ConnectPrompt what="see your items" />
  const mine = ownedBy(items, publicKey)
  const saleOf = (i: ItemView): SaleView | undefined => saleOfItem(sales, i.address)

  const close = () => { setDlg(null); setTapOpen(false) }
  const open = (kind: 'transfer' | 'stolen', item: ItemView) => {
    setTo('')
    setOb('')
    setDlg({ kind, item })
  }

  const newOwner = (): PublicKey | null => {
    try {
      const k = new PublicKey(to.trim())
      return k.equals(publicKey) ? null : k
    } catch {
      return null
    }
  }

  const actions = (it: ItemView) => {
    const s = saleOf(it)
    const k = it.address.toBase58()
    const live = !!s && saleOpen(s, now * 1000)
    const photo = (
      <>
        <PhotoButton item={k} name={it.name} />
        <PillButton startIcon={<ThreeSixtyIcon />} href={scan3dHref(k)}>3D scan</PillButton>
      </>
    )
    if (it.stolen)
      return (
        <Stack spacing={1}>
          <PillButton fullWidth color="primary" disabled={!!busy} startIcon={spin(busy === `rec-${k}`)} onClick={() => tx(`rec-${k}`, () => act.markRecovered(it.address))}>
            Mark recovered
          </PillButton>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>{photo}</Stack>
        </Stack>
      )
    if (!s)
      return (
        <Stack spacing={1}>
          <PillButton fullWidth color="secondary" startIcon={<SellIcon />} disabled={!!busy} href={sellHref(k)}>
            Sell
          </PillButton>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            {photo}
            <PillButton disabled={!!busy} startIcon={spin(busy === `xfer-${k}`)} onClick={() => open('transfer', it)}>Transfer</PillButton>
            <PillButton color="error" disabled={!!busy} startIcon={spin(busy === `stolen-${k}`)} onClick={() => open('stolen', it)}>Report stolen</PillButton>
          </Stack>
        </Stack>
      )
    return (
      <Stack spacing={1}>
        <PillButton fullWidth color="secondary" disabled={!!busy} startIcon={<NfcIcon />} href={sellHref(k)}>
          {live ? 'Open the sale screen' : 'Reopen the sale'}
        </PillButton>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
          {photo}
          <PillButton disabled={!!busy} startIcon={spin(busy === `cancel-${k}`)} onClick={() => tx(`cancel-${k}`, () => act.cancelSale(it.address))}>
            Cancel sale
          </PillButton>
          <PillButton color="error" disabled={!!busy} startIcon={spin(busy === `stolen-${k}`)} onClick={() => open('stolen', it)}>Report stolen</PillButton>
        </Stack>
        <Typography variant="caption" color="text.secondary">Cancel the sale to transfer this item.</Typography>
      </Stack>
    )
  }

  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="h3" component="h1" sx={{ fontSize: { xs: '2rem', sm: '2.5rem' } }}>My items</Typography>
        <Typography color="text.secondary" sx={{ maxWidth: 680 }}>
          Add a photo or a 3D scan, sell in person (the buyer scans and pays within {SALE_WINDOW.long}), transfer, or report an item stolen.
        </Typography>
      </Box>
      {!loaded && <Typography color="text.secondary">Loading…</Typography>}
      {loaded && !mine.length && (
        <Alert severity="info" action={<PillButton emphasis="quiet" size="small" onClick={() => go('shop')}>Marketplace</PillButton>}>
          You do not own any registered items yet. An approved issuer registers a chip to your wallet, or you buy one.
        </Alert>
      )}
      {mine.length > 0 && (
        <ItemGrid>
          {mine.map((it) => {
            const s = saleOf(it)
            return (
              <ItemCard
                key={it.address.toBase58()}
                item={it}
                sale={s}
                issuer={issuerOf(issuers, it.issuer)}
                meta={!s && !it.stolen ? <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>Not listed</Typography> : undefined}
                actions={actions(it)}
              />
            )
          })}
        </ItemGrid>
      )}

      <Dialog open={dlg?.kind === 'transfer'} onClose={close} fullWidth maxWidth="xs">
        <DialogTitle>Transfer {dlg?.item.name}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField label="New owner wallet address" value={to} onChange={(e) => setTo(e.target.value)} error={!!to && !newOwner()} helperText={to && !newOwner() ? 'Enter a valid address (not your own)' : ' '} />
            <Alert severity="info">Next you tap the item’s chip. The tap proves you hold it right now.</Alert>
          </Stack>
        </DialogContent>
        <DialogActions>
          <PillButton emphasis="quiet" onClick={close}>Cancel</PillButton>
          <PillButton emphasis="key" disabled={!newOwner()} onClick={() => setTapOpen(true)}>Tap chip</PillButton>
        </DialogActions>
      </Dialog>
      {dlg?.kind === 'transfer' && newOwner() && (
        <TapDialog
          open={tapOpen}
          title="Tap the chip to transfer"
          action="Transfer"
          actor={newOwner()!.toBase58()}
          item={dlg.item.address.toBase58()}
          fees="transfer"
          onClose={() => setTapOpen(false)}
          onTap={async (t) => {
            const item = dlg.item
            close()
            await tx(`xfer-${item.address.toBase58()}`, () => act.transferItem(item.address, newOwner()!, t))
          }}
        />
      )}

      <Dialog open={dlg?.kind === 'stolen'} onClose={close} fullWidth maxWidth="xs">
        <DialogTitle>Report {dlg?.item.name} stolen</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Alert severity="warning">Anyone who taps this chip will see a red STOLEN warning. It cannot be transferred or sold until you mark it recovered. Any open sale is cancelled.</Alert>
            <TextField label="Police OB number (optional)" value={ob} onChange={(e) => setOb(e.target.value)} helperText="Only a hash of it is stored on-chain" />
          </Stack>
        </DialogContent>
        <DialogActions>
          <PillButton emphasis="quiet" onClick={close}>Cancel</PillButton>
          <PillButton emphasis="key" color="error" onClick={() => { const item = dlg!.item; close(); void tx(`stolen-${item.address.toBase58()}`, () => act.reportStolen(item.address, ob)) }}>
            Report stolen
          </PillButton>
        </DialogActions>
      </Dialog>

    </Stack>
  )
}
