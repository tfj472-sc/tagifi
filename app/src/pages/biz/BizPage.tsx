import { useWallet } from '@solana/wallet-adapter-react'
import { Alert, Stack, Typography } from '@mui/material'
import { ConnectPrompt } from '../../components/ConnectPrompt'
import { BizDashboard } from '../../components/biz/BizDashboard'
import { BizOnboarding } from '../../components/biz/BizOnboarding'
import { LoadingRows } from '../../components/biz/BizUi'
import { useData } from '../../hooks/useData'
import { issuerOf } from '../../lib/selectors'

/**
 * #/biz: TagiFi for business. An approved issuer (on-chain Issuer account approved by the admin) gets the dashboard;
 * anyone else gets onboarding: the application with its registry (KYB) check, the on-chain issuer account, and the
 * admin's approval. `?tab=` opens a dashboard tab (overview, chips, inventory, sales, deliveries, alerts).
 */
export default function BizPage({ params }: { params: URLSearchParams }) {
  const { publicKey } = useWallet()
  const { issuers, config, loaded, error } = useData()

  if (!publicKey)
    return (
      <Stack spacing={2}>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 28, sm: 34 } }}>TagiFi for business</Typography>
        <Typography color="text.secondary">
          Register NFC chips on the items you sell, see your stock, sales and deliveries, and get alerts when an item is reported stolen.
        </Typography>
        <ConnectPrompt what="apply as a business or open your dashboard" />
      </Stack>
    )
  if (!loaded)
    return error ? <Alert severity="warning">Could not read the chain: {error}</Alert> : <LoadingRows rows={3} />
  if (!config) return <Alert severity="info">TagiFi is not set up on this network yet. The admin initialises it on the Issuer page first.</Alert>

  const me = issuerOf(issuers, publicKey)
  const wallet = publicKey.toBase58()
  if (me?.approved) return <BizDashboard key={wallet} wallet={publicKey} issuer={me} params={params} route="biz" />
  return <BizOnboarding key={wallet} wallet={wallet} issuer={me} />
}
