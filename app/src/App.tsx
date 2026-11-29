import { Suspense, lazy, useEffect } from 'react'
import { AppBar, Box, Button, Chip, CircularProgress, Container, GlobalStyles, IconButton, Tab, Tabs, Toolbar, Tooltip, Typography } from '@mui/material'
import InstallMobileIcon from '@mui/icons-material/InstallMobile'
import { MAIN_ID } from './auth/gate'
import { privyMounted, useSession } from './auth/session'
import { useAppView } from './auth/useAppView'
import { AccountButton } from './components/AccountButton'
import { AuthGate, AuthSplash } from './components/AuthGate'
import { cluster } from './lib/explorer'
import { go, hrefTo, useRoute } from './hooks/useRoute'
import { useInstallPrompt } from './hooks/useInstallPrompt'
import { useIsAdmin } from './hooks/useIsAdmin'
import { tabOf, visibleTabs } from './navTabs'
import type { Route } from './hooks/useRoute'
import { DataProvider } from './providers/DataProvider'
import { ThemeToggle } from './providers/ThemeModeProvider'

/** Each route's page, a lazy chunk. A map, so the splash can fetch the page's code while Privy starts (see App). */
const PAGES = {
  shop: () => import('./pages/ShopPage'),
  item: () => import('./pages/ItemPage'),
  scan: () => import('./pages/ScanPage'),
  sell: () => import('./pages/SellPage'),
  t: () => import('./pages/CheckPage'),
  items: () => import('./pages/ItemsPage'),
  buy: () => import('./pages/BuyPage'),
  issuer: () => import('./pages/IssuerPage'),
  sim: () => import('./pages/SimPage'),
  ledger: () => import('./pages/LedgerPage'),
  account: () => import('./pages/AccountPage'),
  orders: () => import('./pages/OrdersPage'),
  order: () => import('./pages/OrderPage'),
  courier: () => import('./pages/CourierPage'),
  biz: () => import('./pages/biz/BizPage'),
  admin: () => import('./pages/biz/AdminPage'),
  short: () => import('./pages/ShortPage'),
  u: () => import('./pages/ProfilePage'),
} satisfies Record<Route, () => Promise<unknown>>

const ShopPage = lazy(PAGES.shop)
const ItemPage = lazy(PAGES.item)
const ScanPage = lazy(PAGES.scan)
const SellPage = lazy(PAGES.sell)
const CheckPage = lazy(PAGES.t)
const ItemsPage = lazy(PAGES.items)
const BuyPage = lazy(PAGES.buy)
const IssuerPage = lazy(PAGES.issuer)
const SimPage = lazy(PAGES.sim)
const LedgerPage = lazy(PAGES.ledger)
const AccountPage = lazy(PAGES.account)
const OrdersPage = lazy(PAGES.orders)
const OrderPage = lazy(PAGES.order)
const CourierPage = lazy(PAGES.courier)
const BizPage = lazy(PAGES.biz)
const AdminPage = lazy(PAGES.admin)
const ShortPage = lazy(PAGES.short)
const ProfilePage = lazy(PAGES.u)

/**
 * The section tabs (navTabs.ts): the business tab for business accounts, the ledger for the admin wallet only.
 * Inside DataProvider, which tells whether the connected wallet is the admin.
 * Navigates on click, not onChange: MUI skips onChange for the selected tab, which would leave Marketplace dead on
 * #/item and Scan dead on #/t.
 */
function SectionTabs({ route, business }: { route: Route; business: boolean }) {
  const admin = useIsAdmin()
  const tabs = visibleTabs({ business, admin })
  return (
    <Tabs value={tabOf(route, tabs)} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile aria-label="Sections" sx={{ px: { xs: 0, sm: 2 } }}>
      {tabs.map((t) => (
        <Tab key={t.route} value={t.route} label={t.label} onClick={() => go(t.route)} />
      ))}
    </Tabs>
  )
}

/** Product grids and dashboards get the wide layout; forms, the tap result and the promo video maker stay readable at md. */
const WIDE: readonly Route[] = ['shop', 'items', 'item', 'biz', 'admin', 'u']

// Touch screens and narrow windows: every button, icon button and clickable chip is at least 44 px tall.
const tapTargets = (
  <GlobalStyles
    styles={{
      '@media (pointer: coarse), (max-width: 599.95px)': {
        '.MuiButton-root, .MuiToggleButton-root': { minHeight: 44 },
        '.MuiIconButton-root': { minWidth: 44, minHeight: 44 },
        '.MuiChip-root.MuiChip-clickable': { minHeight: 44, borderRadius: 22 },
        '.MuiMenuItem-root': { minHeight: 48 },
        ':root body .wallet-adapter-button-trigger': { height: 44, lineHeight: '44px' },
      },
      // phones: keep logo, cluster, theme and wallet on one header row
      '@media (max-width: 599.95px)': {
        ':root body .wallet-adapter-button-trigger': { padding: '0 12px', fontSize: 14 },
      },
    }}
  />
)

export default function App() {
  const { route, params, key } = useRoute()
  const { canInstall, install } = useInstallPrompt()
  const session = useSession()
  // accounts on and nobody signed in (Privy or a wallet used directly): the sign-up screen (or the splash while a
  // session may be coming back) instead of the app; never on the public routes (the chip tap, the courier's link),
  // never without Privy (auth/gate.ts). `open`: the whole app is open to the visitor, not only the public routes.
  const { view, open } = useAppView(route)
  const inApp = view === 'app'
  const business = !!session.account?.roles.includes('business')
  // the courier's link is a single-purpose screen: no navigation to get lost in, no account (couriers have none)
  const focused = route === 'courier'
  // a signed-out visitor on a public route (the chip page) gets no tabs: every one would lead to the sign-up screen
  const showTabs = open && !focused
  const itemParam = params.get('a') ?? params.get('item') ?? ''
  const walletParam = params.get('w') ?? ''

  // a new page starts at the top (hash navigation keeps the old scroll position otherwise)
  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [route, itemParam, walletParam])

  // a visitor who may be signed in waits behind the splash for Privy: fetch the page's code meanwhile, not after
  useEffect(() => {
    if (view === 'splash') PAGES[route]().catch(() => {}) // a failure shows when the page itself loads
  }, [view, route])

  return (
    <DataProvider>
      {tapTargets}
      {/* glass look (translucent, blur, hairline bottom border) comes from the theme's MuiAppBar override. Always mounted,
          the sign-up screen included: the account control in it holds Privy, which must outlive the switch to the app. */}
      <AppBar position="sticky" color="default" elevation={0}>
        <Toolbar sx={{ gap: { xs: 0.75, sm: 1 }, flexWrap: 'wrap', py: { xs: 1, sm: 0 } }}>
          {/* on the courier's screen the logo is not a link: there is nowhere else for a courier to go */}
          <Typography
            variant="h6"
            component={focused ? 'span' : 'a'}
            {...(focused ? {} : { href: hrefTo('scan'), 'aria-label': 'TagiFi home' })}
            sx={{ flexGrow: 1, fontWeight: 900, color: 'inherit', textDecoration: 'none', minHeight: 44, display: 'flex', alignItems: 'center', gap: 0.75, letterSpacing: 0.2 }}
          >
            {/* on a phone with the install icon, the logo mark gives way so the header stays one row */}
            <Box component="img" src="/icons/icon.svg" alt="" sx={{ width: 26, height: 26, borderRadius: '7px', display: { xs: canInstall ? 'none' : 'block', sm: 'block' } }} />
            TagiFi
            <Typography component="span" variant="caption" color="text.secondary" sx={{ display: { xs: 'none', sm: 'inline' }, fontStyle: 'italic' }}>know it’s genuine</Typography>
          </Typography>
          {/* phones keep one header row: the cluster shows from sm up, the install button is an icon */}
          {inApp && <Chip label={cluster} color="secondary" size="small" sx={{ display: { xs: 'none', sm: 'inline-flex' } }} />}
          {canInstall && (
            <>
              <Button size="small" variant="outlined" startIcon={<InstallMobileIcon />} onClick={() => void install()} sx={{ display: { xs: 'none', sm: 'inline-flex' } }}>
                Install app
              </Button>
              <Tooltip title="Install app">
                <IconButton aria-label="Install app" color="primary" onClick={() => void install()} sx={{ display: { xs: 'inline-flex', sm: 'none' } }}>
                  <InstallMobileIcon />
                </IconButton>
              </Tooltip>
            </>
          )}
          <ThemeToggle />
          {/* top right: Log in / Sign up, then the wallet and account menu; nothing of its own on the sign-up screen or
              the courier's screen. A courier's page load never fetches Privy; once Privy runs in this tab it stays. */}
          {!focused ? <AccountButton gated={!inApp} /> : privyMounted() ? <AccountButton gated /> : null}
        </Toolbar>
        {showTabs && <SectionTabs route={route} business={business} />}
      </AppBar>
      {view === 'gate' && <AuthGate route={route} params={params} />}
      {view === 'splash' && <AuthSplash />}
      {inApp && (
        <Container component="main" id={MAIN_ID} tabIndex={-1} maxWidth={WIDE.includes(route) ? 'lg' : 'md'} sx={{ py: 3, px: { xs: 2, sm: 3 }, outline: 'none' }}>
          <Suspense fallback={<Box sx={{ textAlign: 'center', py: 6 }}><CircularProgress /></Box>}>
            {route === 'scan' && <ScanPage />}
            {route === 'sell' && <SellPage key={key} params={params} />}
            {route === 'shop' && <ShopPage />}
            {route === 'item' && <ItemPage key={itemParam} params={params} />}
            {route === 't' && <CheckPage key={key} params={params} />}
            {route === 'items' && <ItemsPage />}
            {route === 'buy' && <BuyPage key={key} params={params} />}
            {route === 'issuer' && <IssuerPage />}
            {route === 'sim' && <SimPage />}
            {route === 'ledger' && <LedgerPage />}
            {route === 'account' && <AccountPage key={key} params={params} />}
            {route === 'orders' && <OrdersPage />}
            {route === 'order' && <OrderPage key={params.get('id') ?? ''} params={params} />}
            {route === 'courier' && <CourierPage key={params.get('t') ?? ''} params={params} />}
            {route === 'biz' && <BizPage params={params} />}
            {route === 'admin' && <AdminPage params={params} />}
            {route === 'short' && <ShortPage key={itemParam} params={params} />}
            {route === 'u' && <ProfilePage key={walletParam} params={params} />}
          </Suspense>
        </Container>
      )}
    </DataProvider>
  )
}
