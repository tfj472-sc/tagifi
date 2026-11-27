import { Suspense, lazy } from 'react'
import { AppBar, Box, Chip, CircularProgress, Container, Tab, Tabs, Toolbar, Typography } from '@mui/material'
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui'
import { cluster } from './lib/explorer'
import { TABS, useHashTab } from './hooks/useHashTab'
import type { Tab as TabKey } from './hooks/useHashTab'
import { DataProvider } from './providers/DataProvider'

const BrandTab = lazy(() => import('./pages/BrandTab'))
const DukaTab = lazy(() => import('./pages/DukaTab'))
const AuditorTab = lazy(() => import('./pages/AuditorTab'))
const LedgerTab = lazy(() => import('./pages/LedgerTab'))

const LABELS: Record<TabKey, string> = { brand: 'Brand', duka: 'Duka', auditor: 'Auditor', ledger: 'Ledger' }

export default function App() {
  const [tab, setTab] = useHashTab()
  return (
    <DataProvider>
      <AppBar position="sticky" color="default" elevation={0} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar sx={{ gap: 1, flexWrap: 'wrap', py: { xs: 1, sm: 0 } }}>
          <Typography variant="h6" sx={{ flexGrow: 1, fontWeight: 800 }}>
            CoolerPact
          </Typography>
          <Chip label={cluster} color="secondary" size="small" />
          <WalletMultiButton />
        </Toolbar>
        <Tabs value={tab} onChange={(_, v: TabKey) => setTab(v)} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile sx={{ px: { xs: 0, sm: 2 } }}>
          {TABS.map((t) => (
            <Tab key={t} value={t} label={LABELS[t]} />
          ))}
        </Tabs>
      </AppBar>
      <Container maxWidth="md" sx={{ py: 3, px: { xs: 2, sm: 3 } }}>
        <Suspense fallback={<Box sx={{ textAlign: 'center', py: 6 }}><CircularProgress /></Box>}>
          {tab === 'brand' && <BrandTab />}
          {tab === 'duka' && <DukaTab />}
          {tab === 'auditor' && <AuditorTab />}
          {tab === 'ledger' && <LedgerTab />}
        </Suspense>
      </Container>
    </DataProvider>
  )
}
