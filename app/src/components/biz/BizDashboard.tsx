import { useState } from 'react'
import { Alert, Badge, Box, Chip, Stack, Tab, Tabs, Typography } from '@mui/material'
import VerifiedIcon from '@mui/icons-material/Verified'
import type { PublicKey } from '@solana/web3.js'
import { AddrLink } from '../AddrLink'
import { apiBizPublic } from '../../lib/api'
import type { IssuerView } from '../../lib/model'
import { AlertsTab } from './AlertsTab'
import { LoadingRows } from './BizUi'
import { ChipsTab } from './ChipsTab'
import type { ChipsView } from './ChipsTab'
import { DeliveriesTab } from './DeliveriesTab'
import { InventoryTab } from './InventoryTab'
import { OverviewTab } from './OverviewTab'
import { SalesTab } from './SalesTab'
import { BIZ_TABS, isBizTab, isInventoryFilter, writeTabToHash } from './tabs'
import type { BizTab, InventoryFilter } from './tabs'
import { useBizData } from './useBizData'
import { useRemote } from './useRemote'

/** The approved issuer's dashboard: overview, chip registration, inventory, sales, deliveries and stolen alerts. */
export function BizDashboard({ wallet, issuer, params, route }: { wallet: PublicKey; issuer: IssuerView; params: URLSearchParams; route: string }) {
  const me = wallet.toBase58()
  const biz = useBizData(wallet)
  const kyb = useRemote(`biz-public:${me}`, () => apiBizPublic(me))
  const initialTab = params.get('tab')
  const initialView = params.get('view')
  const [tab, setTab] = useState<BizTab>(isBizTab(initialTab) ? initialTab : 'overview')
  const [chipsView, setChipsView] = useState<ChipsView>(initialView === 'batch' ? 'batch' : 'one')
  const [filter, setFilter] = useState<InventoryFilter>(isInventoryFilter(initialView) ? initialView : 'all')
  // the Chips tab stays mounted once opened, so a batch queue survives a look at another tab
  const [chipsSeen, setChipsSeen] = useState(tab === 'chips')

  const open = (t: BizTab, sub?: string) => {
    setTab(t)
    if (t === 'chips') setChipsSeen(true)
    if (t === 'chips' && (sub === 'one' || sub === 'batch')) setChipsView(sub)
    if (t === 'inventory') setFilter(isInventoryFilter(sub) ? sub : 'all')
    writeTabToHash(route, t, t === 'chips' ? sub ?? chipsView : t === 'inventory' && sub && sub !== 'all' ? sub : undefined)
    window.scrollTo({ top: 0 })
  }

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="overline" color="text.secondary" sx={{ letterSpacing: 1.5 }}>Business dashboard</Typography>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 900, fontSize: { xs: 28, sm: 34 }, lineHeight: 1.15, overflowWrap: 'anywhere' }}>{issuer.name}</Typography>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 0.75 }}>
          <Chip size="small" color="success" icon={<VerifiedIcon />} label="Approved issuer" sx={{ fontWeight: 800 }} />
          {kyb.data && <Chip size="small" color="secondary" variant="outlined" label={`KYB verified: ${kyb.data.companyName}`} sx={{ maxWidth: '100%' }} />}
          <Typography variant="body2" color="text.secondary">Wallet <AddrLink address={me} /></Typography>
        </Stack>
      </Box>

      <Tabs
        value={tab}
        onChange={(_, v: BizTab) => open(v)}
        variant="scrollable"
        scrollButtons="auto"
        allowScrollButtonsMobile
        aria-label="Dashboard sections"
        sx={{ borderBottom: 1, borderColor: 'divider', mx: { xs: -2, sm: 0 } }}
      >
        {BIZ_TABS.map((t) => (
          <Tab
            key={t.id}
            value={t.id}
            label={
              t.id === 'alerts' && biz.stolen.length ? (
                <Badge color="error" badgeContent={biz.stolen.length} sx={{ '& .MuiBadge-badge': { right: -10 } }}>{t.label}</Badge>
              ) : (
                t.label
              )
            }
            sx={{ minWidth: 0, px: 1.75, textTransform: 'none', fontWeight: 800, fontSize: 16 }}
          />
        ))}
      </Tabs>

      {biz.error && <Alert severity="warning">Could not read the chain: {biz.error}</Alert>}
      {!biz.loaded ? (
        <LoadingRows rows={3} />
      ) : (
        <Box role="tabpanel" aria-label={BIZ_TABS.find((t) => t.id === tab)?.label}>
          {tab === 'overview' && <OverviewTab biz={biz} wallet={me} go={open} />}
          {chipsSeen && (
            <Box hidden={tab !== 'chips'}>
              <ChipsTab biz={biz} wallet={me} view={chipsView} onView={(v) => open('chips', v)} />
            </Box>
          )}
          {tab === 'inventory' && <InventoryTab biz={biz} wallet={me} issuer={issuer} filter={filter} onFilter={(f) => open('inventory', f)} onRegister={() => open('chips', 'one')} />}
          {tab === 'sales' && <SalesTab biz={biz} wallet={me} />}
          {tab === 'deliveries' && <DeliveriesTab wallet={me} />}
          {tab === 'alerts' && <AlertsTab biz={biz} wallet={me} />}
        </Box>
      )}
    </Stack>
  )
}
