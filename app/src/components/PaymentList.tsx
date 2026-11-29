import { Box, Link, Stack, Typography } from '@mui/material'
import PhoneAndroidIcon from '@mui/icons-material/PhoneAndroid'
import TollIcon from '@mui/icons-material/Toll'
import { explorerAddressUrl } from '../lib/explorer'
import { fmtKes, fmtTs, fmtUsdc } from '../lib/format'
import type { ReceiptRef, RecordView } from '../lib/model'
import { AddrLink } from './AddrLink'
import { IconTile } from './design'

/**
 * How the last sales of an item were paid, read from its TransferRecords: USDC settles on-chain in the purchase
 * transaction itself; M-Pesa is paid off-chain and the payment oracle's signed receipt is what the program accepted
 * (its hash is kept on-chain as a ReceiptUsed account, so one receipt pays for one sale only).
 */
export function PaymentList({ records, receipts = [], max = 5 }: { records: RecordView[]; receipts?: ReceiptRef[]; max?: number }) {
  const sales = records.filter((r) => r.kind === 'SaleUsdc' || r.kind === 'SaleMpesa').sort((a, b) => b.index - a.index)
  if (!sales.length)
    return <Typography color="text.secondary">No paid sales yet. Registration and gifts are not payments.</Typography>

  // match each M-Pesa sale with a receipt spent by the same buyer (oldest sale first, each receipt once)
  const left = [...receipts]
  const receiptOf = new Map<string, ReceiptRef>()
  for (const r of [...sales].reverse()) {
    if (r.kind !== 'SaleMpesa') continue
    const i = left.findIndex((x) => x.buyer.equals(r.to))
    if (i >= 0) receiptOf.set(r.address.toBase58(), left.splice(i, 1)[0])
  }

  return (
    <Stack spacing={1.5}>
      {sales.slice(0, max).map((r) => {
        const usdc = r.kind === 'SaleUsdc'
        const receipt = receiptOf.get(r.address.toBase58())
        return (
          <Stack key={r.address.toBase58()} direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
            <IconTile sx={{ color: usdc ? 'primary.main' : 'secondary.main' }}>{usdc ? <TollIcon /> : <PhoneAndroidIcon />}</IconTile>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography sx={{ fontWeight: 600 }}>
                {usdc ? `Paid ${fmtUsdc(r.priceUsdc)} USDC` : `Paid ${fmtKes(r.priceKes)} with M-Pesa`}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {usdc ? 'On-chain, in the same transaction as the ownership change.' : 'Off-chain; the payment oracle signed the receipt.'}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {fmtTs(r.ts)} · buyer <AddrLink address={r.to.toBase58()} /> ·{' '}
                <Link href={explorerAddressUrl(r.address.toBase58())} target="_blank" rel="noreferrer">sale record</Link>
                {receipt && (
                  <>
                    {' · '}
                    <Link href={explorerAddressUrl(receipt.address.toBase58())} target="_blank" rel="noreferrer">receipt (hashed)</Link>
                  </>
                )}
              </Typography>
            </Box>
          </Stack>
        )
      })}
    </Stack>
  )
}
