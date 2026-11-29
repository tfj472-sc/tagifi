import { Box, Card, CardContent, Chip, Link, Stack, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import PhoneAndroidIcon from '@mui/icons-material/PhoneAndroid'
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong'
import TollIcon from '@mui/icons-material/Toll'
import { AddrLink } from '../AddrLink'
import { useData } from '../../hooks/useData'
import { useMpesaEnabled } from '../../hooks/useHealth'
import { itemHref } from '../../hooks/useRoute'
import { explorerAddressUrl, shorten } from '../../lib/explorer'
import { fmtKes, fmtTs, fmtUsdc } from '../../lib/format'
import type { RecordView } from '../../lib/model'
import { EmptyState, LoadingRows, SectionHead } from './BizUi'
import type { BizData } from './useBizData'
import { useRemote } from './useRemote'

interface Receipt {
  address: string
  buyer: string
  item: string
}

/**
 * Paid sales of the business's items: its own first sales and later resales by owners. USDC settles on-chain in the
 * purchase itself; an M-Pesa sale shows the ReceiptUsed account that holds the hash of the oracle-signed receipt.
 */
export function SalesTab({ biz, wallet }: { biz: BizData; wallet: string }) {
  const { program } = useData()
  const hasMpesa = biz.sales.some((r) => r.kind === 'SaleMpesa')
  // wallet-only payments (the default): the M-Pesa total shows only for a server with M-Pesa on, or past M-Pesa sales
  const showMpesa = useMpesaEnabled() || hasMpesa
  // one RPC for every ReceiptUsed account, matched to sales locally (devnet holds few)
  const receipts = useRemote<Receipt[]>(hasMpesa ? `receipts:${wallet}:${biz.sales.length}` : null, async () =>
    (await program.account.receiptUsed.all()).map((r) => ({ address: r.publicKey.toBase58(), buyer: r.account.buyer.toBase58(), item: r.account.saleItem.toBase58() })),
  )

  if (!biz.sales.length)
    return <EmptyState icon={ReceiptLongIcon} title="No sales yet" text={`When a buyer taps one of your items and pays ${showMpesa ? 'with M-Pesa or USDC' : 'in USDC'}, the sale shows here with its payment details.`} />

  // pair each M-Pesa sale with one receipt of the same item and buyer (oldest first, each receipt once)
  const left = [...(receipts.data ?? [])]
  const receiptOf = new Map<string, Receipt>()
  for (const r of [...biz.sales].reverse()) {
    if (r.kind !== 'SaleMpesa') continue
    const i = left.findIndex((x) => x.item === r.item.toBase58() && x.buyer === r.to.toBase58())
    if (i >= 0) receiptOf.set(r.address.toBase58(), left.splice(i, 1)[0])
  }
  const mpesa = biz.soldByMe.filter((r) => r.kind === 'SaleMpesa').length

  return (
    <Stack spacing={2}>
      <Card>
        <CardContent>
          <SectionHead title="Totals of your own sales" sub={`${biz.soldByMe.length} sold by you · ${biz.sales.length - biz.soldByMe.length} resales by later owners`} />
          <Stack direction="row" spacing={3} useFlexGap sx={{ mt: 1.5, flexWrap: 'wrap' }}>
            {showMpesa && (
              <Box>
                <Typography variant="caption" color="text.secondary">M-Pesa ({mpesa})</Typography>
                <Typography variant="h5" component="p" sx={{ fontWeight: 900 }}>{fmtKes(biz.totals.kes)}</Typography>
              </Box>
            )}
            <Box>
              <Typography variant="caption" color="text.secondary">USDC ({biz.soldByMe.length - mpesa})</Typography>
              <Typography variant="h5" component="p" sx={{ fontWeight: 900 }}>{fmtUsdc(biz.totals.usdc)} USDC</Typography>
            </Box>
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
            {showMpesa
              ? "USDC is paid wallet to wallet. M-Pesa payments go to the platform's paybill; payouts to sellers are handled off-chain."
              : 'USDC is paid wallet to wallet, in the same Solana transaction that moves ownership.'}
          </Typography>
        </CardContent>
      </Card>

      {hasMpesa && receipts.loading && <LoadingRows rows={1} height={40} />}
      <Stack spacing={1.25}>
        {biz.sales.map((r) => (
          <SaleRow key={r.address.toBase58()} r={r} name={biz.byAddress.get(r.item.toBase58())?.name} wallet={wallet} receipt={receiptOf.get(r.address.toBase58())} />
        ))}
      </Stack>
    </Stack>
  )
}

function SaleRow({ r, name, wallet, receipt }: { r: RecordView; name?: string; wallet: string; receipt?: Receipt }) {
  const usdc = r.kind === 'SaleUsdc'
  const first = r.from.toBase58() === wallet
  return (
    <Card>
      <Stack direction="row" spacing={1.5} sx={{ p: { xs: 1.5, sm: 2 }, alignItems: 'flex-start' }}>
        <Box
          sx={(t) => ({ width: 40, height: 40, flexShrink: 0, borderRadius: 2, display: 'grid', placeItems: 'center', color: usdc ? 'primary.main' : 'secondary.main', bgcolor: alpha(usdc ? t.palette.primary.main : t.palette.secondary.main, 0.14) })}
          aria-hidden
        >
          {usdc ? <TollIcon /> : <PhoneAndroidIcon />}
        </Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
            <Typography sx={{ fontWeight: 900, fontSize: 18 }}>{usdc ? `${fmtUsdc(r.priceUsdc)} USDC` : fmtKes(r.priceKes)}</Typography>
            <Chip size="small" label={usdc ? 'USDC' : 'M-Pesa'} color={usdc ? 'primary' : 'secondary'} variant="outlined" />
            <Chip size="small" label={first ? 'Your sale' : 'Resale'} variant={first ? 'filled' : 'outlined'} />
          </Stack>
          <Link href={itemHref(r.item.toBase58())} underline="hover" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{name ?? shorten(r.item.toBase58())}</Link>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {first ? 'You' : <AddrLink address={r.from.toBase58()} />} → <AddrLink address={r.to.toBase58()} /> · {fmtTs(r.ts)}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
            {usdc ? (
              'Paid on-chain in the same transaction that moved ownership.'
            ) : receipt ? (
              <>
                Paid by M-Pesa; the oracle's signed receipt is spent on-chain:{' '}
                <Link href={explorerAddressUrl(receipt.address)} target="_blank" rel="noreferrer">receipt {shorten(receipt.address)}</Link>
              </>
            ) : (
              'Paid by M-Pesa; ownership moved once the payment oracle signed the receipt.'
            )}{' '}
            · <Link href={explorerAddressUrl(r.address.toBase58())} target="_blank" rel="noreferrer">record #{r.index}</Link>
          </Typography>
        </Box>
      </Stack>
    </Card>
  )
}
