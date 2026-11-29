import { useState } from 'react'
import { Alert, Box, Link, Stack, Typography } from '@mui/material'
import { useWallet } from '@solana/wallet-adapter-react'
import type { BizApplication } from '../../../shared/api-contract'
import { ConnectPrompt } from '../../components/ConnectPrompt'
import { AdminIssuerList } from '../../components/biz/AdminIssuers'
import { AdminReviewQueue } from '../../components/biz/AdminReview'
import { LoadingRows } from '../../components/biz/BizUi'
import { useData } from '../../hooks/useData'
import { hrefTo } from '../../hooks/useRoute'
import { shorten } from '../../lib/explorer'

/**
 * #/admin: only for the config admin (Config.admin on chain). The business review queue (KYB result and details;
 * approve sends approve_issuer and records the review, reject records it with a note) and every issuer account.
 * `?show=` picks the queue's first filter (pending_review, approved, rejected, all).
 */
export default function AdminPage({ params }: { params: URLSearchParams }) {
  const { publicKey } = useWallet()
  const { config, issuers, loaded, error } = useData()
  const [apps, setApps] = useState<BizApplication[] | null>(null)

  if (!publicKey) return <ConnectPrompt what="open the admin page (admin wallet only)" />
  if (!loaded) return error ? <Alert severity="warning">Could not read the chain: {error}</Alert> : <LoadingRows rows={3} />
  if (!config)
    return (
      <Alert severity="info">
        TagiFi is not initialised on this network yet. The program's upgrade authority initialises it on the <Link href={hrefTo('issuer')}>Issuer page</Link>.
      </Alert>
    )
  if (!config.admin.equals(publicKey))
    return (
      <Alert severity="warning">
        This page is for the TagiFi admin only. The connected wallet ({shorten(publicKey.toBase58())}) is not the admin ({shorten(config.admin.toBase58())}).
      </Alert>
    )

  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="overline" color="text.secondary" sx={{ letterSpacing: 1.5 }}>Admin</Typography>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 28, sm: 34 } }}>Business review</Typography>
        <Typography color="text.secondary">
          Check each business's registry result, then approve it on-chain so its chips show as genuine. Key rotation stays on the <Link href={hrefTo('issuer')}>Issuer page</Link>.
        </Typography>
      </Box>
      <AdminReviewQueue issuers={issuers} apps={apps} onApps={setApps} initialFilter={params.get('show')} />
      <AdminIssuerList issuers={issuers} apps={apps} />
    </Stack>
  )
}
