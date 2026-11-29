import { Link } from '@mui/material'
import { explorerAddressUrl, explorerTxUrl, shorten } from '../lib/explorer'

export function AddrLink({ address, n = 4 }: { address: string; n?: number }) {
  return (
    <Link href={explorerAddressUrl(address)} target="_blank" rel="noreferrer" sx={{ fontFamily: 'monospace' }}>
      {shorten(address, n)}
    </Link>
  )
}

export function TxLink({ signature, label = 'View transaction' }: { signature: string; label?: string }) {
  return (
    <Link href={explorerTxUrl(signature)} target="_blank" rel="noreferrer" color="inherit" sx={{ fontWeight: 700 }}>
      {label}
    </Link>
  )
}
