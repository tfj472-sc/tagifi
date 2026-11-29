import { useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Avatar, Badge, Box, ButtonBase, CircularProgress, Divider, ListItemIcon, ListItemText, Menu, MenuItem, Typography } from '@mui/material'
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet'
import AdminPanelSettingsIcon from '@mui/icons-material/AdminPanelSettings'
import BusinessIcon from '@mui/icons-material/Business'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import KeyIcon from '@mui/icons-material/Key'
import LocalGasStationIcon from '@mui/icons-material/LocalGasStation'
import LocalShippingIcon from '@mui/icons-material/LocalShipping'
import LoginIcon from '@mui/icons-material/Login'
import LogoutIcon from '@mui/icons-material/Logout'
import ManageAccountsIcon from '@mui/icons-material/ManageAccounts'
import OpenInNewIcon from '@mui/icons-material/OpenInNew'
import PaidIcon from '@mui/icons-material/Paid'
import SwapHorizIcon from '@mui/icons-material/SwapHoriz'
import VerifiedUserIcon from '@mui/icons-material/VerifiedUser'
import { useLogout, useMfaEnrollment, usePrivy } from '@privy-io/react-auth'
import { useExportWallet, useWallets } from '@privy-io/react-auth/solana'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import { WalletMultiButton, useWalletModal } from '@solana/wallet-adapter-react-ui'
import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'
import { PRIVY_BRIDGE_NAME } from '../auth/PrivyBridgeAdapter'
import { isEmbeddedAddress, pickPrivyWallet } from '../auth/privyConfig'
import { openAuth, useSession } from '../auth/session'
import { useData } from '../hooks/useData'
import { useNotify } from '../hooks/useNotify'
import { go } from '../hooks/useRoute'
import type { Route } from '../hooks/useRoute'
import { SOL_FAUCET_URL, USDC_FAUCET_URL, friendlyError } from '../lib/errors'
import { cluster, shorten } from '../lib/explorer'
import { fmtSol, fmtUsdc } from '../lib/format'
import { accountButtonSx } from './accountStyles'
import { HeaderAuthButtons } from './AuthButtons'
import { NEW_TAB } from './buy/links'
import { useWalletFunds } from './buy/useUsdcBalance'
import type { WalletFunds } from './buy/useUsdcBalance'

/** The first letter or digit of a name, for the avatar ("towa@x.io" -> "T"); null without one. */
const initialOf = (name: string | null | undefined): string | null => name?.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? null

/**
 * A group of the menu ("Wallet", "Account"): role="group" named by its caption, so a screen reader hears the group
 * and only menu items inside it. The visible caption is hidden from it (the group's name already says it). The items
 * stay in the menu's arrow-key order: MUI's MenuList orders them by their place in the page, not by DOM siblings.
 */
function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box component="li" role="none" sx={{ display: 'block' }}>
      <Box component="ul" role="group" aria-label={label} sx={{ listStyle: 'none', m: 0, p: 0 }}>
        <Box
          component="li"
          aria-hidden
          sx={{ lineHeight: '30px', px: 1.5, pt: 0.5, fontSize: '0.85rem', fontWeight: 600, letterSpacing: '0.02em', color: 'text.secondary', userSelect: 'none' }}
        >
          {label}
        </Box>
        {children}
      </Box>
    </Box>
  )
}

/** One balance in the wallet card: the amount, a spinner while it is read, a dash when it could not be read. */
function Amount({ value, unit, funds }: { value: string | null; unit: string; funds: WalletFunds }) {
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'baseline', gap: 0.5, fontVariantNumeric: 'tabular-nums' }}>
      <Box component="span" sx={{ fontWeight: 700, fontSize: '1.05rem' }}>
        {value ?? (funds.loading ? <CircularProgress size={12} aria-label={`Reading your ${unit} balance`} /> : '–')}
      </Box>
      <Box component="span" sx={{ color: 'text.secondary', fontSize: '0.85rem' }}>
        {unit}
      </Box>
    </Box>
  )
}

/**
 * The wallet and account control at the top right (Privy mode). Logged out (and no wallet picked directly): "Log in"
 * and "Sign up". Otherwise a pill with the account (avatar, name) and the wallet (short address) that opens a menu:
 * - Wallet: the address and its USDC and SOL (read when the menu opens), copy the address, get devnet USDC (Circle's
 *   faucet) and SOL (Solana's faucet; test SOL from the local validator on localnet), export the key of a Privy
 *   embedded wallet (Privy's own screen), switch between the TagiFi account and a wallet used directly.
 * - Account: profile (name, phone, the WhatsApp switch), orders, business, admin review (admin wallet only),
 *   2-step verification, log out.
 * Inside PrivyAuthProvider, WalletProvider and WalletModalProvider.
 */
export function PrivyAccountMenu() {
  const { ready, authenticated, user } = usePrivy()
  const { wallets } = useWallets()
  const { logout } = useLogout()
  const { exportWallet } = useExportWallet()
  const session = useSession()
  const { config } = useData()
  const { showMfaEnrollmentModal } = useMfaEnrollment()
  const { connection } = useConnection()
  const { publicKey, connected, wallet, select, disconnect } = useWallet()
  const { setVisible } = useWalletModal()
  const notify = useNotify()
  const buttonId = useId()
  const menuId = useId()
  const whoId = useId()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const open = Boolean(anchor)
  const close = () => setAnchor(null)

  const privyAddress = authenticated ? pickPrivyWallet(user, wallets)?.address ?? null : null
  const usingAccount = wallet?.adapter.name === PRIVY_BRIDGE_NAME
  /** the address that signs right now: the connected wallet, else (still connecting) the account's own */
  const address = (connected ? publicKey?.toBase58() : undefined) ?? privyAddress
  const owner = useMemo(() => (address ? new PublicKey(address) : null), [address])
  // balances only while the menu is open: one read per opening (and again on coming back from a faucet tab)
  const funds = useWalletFunds(open ? owner : null, config?.usdcMint ?? null)

  const copy = async () => {
    close()
    if (!address) return
    try {
      await navigator.clipboard.writeText(address)
      notify('Wallet address copied', 'success')
    } catch {
      notify(`Copy failed. Your address: ${address}`, 'warning')
    }
  }
  const testSol = async () => {
    close()
    if (!owner) return
    try {
      await connection.requestAirdrop(owner, LAMPORTS_PER_SOL)
      notify('1 test SOL is on its way to your wallet.', 'success')
    } catch (e) {
      notify(`Could not get test SOL: ${friendlyError(e)}`, 'error')
    }
  }
  const exportKey = async () => {
    close()
    if (!privyAddress) return
    try {
      await exportWallet({ address: privyAddress }) // Privy's own screen: the key never reaches this page
    } catch (e) {
      notify(`Export: ${friendlyError(e)}`, 'error')
    }
  }
  const twoStep = async () => {
    close()
    try {
      await showMfaEnrollmentModal()
    } catch (e) {
      notify(`2-step verification: ${friendlyError(e)}`, 'error')
    }
  }
  const openWalletList = () => {
    close()
    setVisible(true)
  }
  const switchToAccount = () => {
    close()
    select(PRIVY_BRIDGE_NAME)
  }
  const logOut = async () => {
    close()
    try {
      await logout() // PrivyWalletBridge then disconnects the account; App shows the sign-up screen again
      // a wallet picked directly goes too: "Log out" means nobody is signed in. After the logout: while logged in, a
      // user left with no wallet is given the account again (auth/accountWallet.ts)
      if (wallet && !usingAccount) await disconnect()
    } catch (e) {
      notify(`Log out failed: ${friendlyError(e)}`, 'error')
    }
  }

  const goTo = (r: Route, q?: string) => {
    close()
    go(r, q)
  }

  // clickable before Privy is ready: openAuth waits for it. Once the app stopped waiting for Privy (unreachable, a
  // very slow network), the plain wallet button instead, until Privy answers.
  if (!authenticated && !connected) return session.timedOut && !ready ? <WalletMultiButton /> : <HeaderAuthButtons />

  const account = session.account
  const walletName = wallet?.adapter.name
  const contact = user?.email?.address || user?.google?.email || null
  const name = authenticated ? account?.displayName || user?.google?.name || contact || 'My account' : walletName ?? 'Wallet'
  const initial = authenticated ? initialOf(name === 'My account' ? null : name) : null
  const shortAddr = address ? shorten(address) : 'Preparing wallet…'
  const needsProfile = authenticated && account === null && !session.accountError
  const isAdmin = !!config && connected && !!publicKey && config.admin.equals(publicKey)
  const mfaOn = (user?.mfaMethods.length ?? 0) > 0
  const canExport = authenticated && isEmbeddedAddress(user, privyAddress)
  const usdc = funds.usdc !== null ? fmtUsdc(funds.usdc) : null
  const sol = funds.lamports !== null ? fmtSol(funds.lamports) : null
  const balanceText = [usdc !== null && `${usdc} USDC`, sol !== null && `${sol} SOL`].filter(Boolean).join(', ')

  const avatar = (size: number) => (
    <Avatar
      src={!authenticated ? wallet?.adapter.icon : undefined}
      alt=""
      sx={{ width: size, height: size, fontSize: size * 0.48, fontWeight: 700, bgcolor: authenticated ? 'primary.main' : 'transparent', color: 'primary.contrastText' }}
    >
      {initial ?? <AccountBalanceWalletIcon sx={{ fontSize: size * 0.55 }} />}
    </Avatar>
  )

  return (
    <>
      <ButtonBase
        id={buttonId}
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
        aria-expanded={open ? 'true' : undefined}
        aria-label={`Wallet and account: ${name}, wallet ${shortAddr}${needsProfile ? ' (profile not complete)' : ''}`}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={accountButtonSx}
      >
        <Badge color="warning" variant="dot" invisible={!needsProfile} overlap="circular">
          {avatar(34)}
        </Badge>
        <Box component="span" sx={{ minWidth: 0, textAlign: 'left', display: 'flex', flexDirection: 'column' }}>
          <Box component="span" sx={{ fontWeight: 700, fontSize: '0.95rem', lineHeight: 1.15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {name}
          </Box>
          <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 0.4, fontSize: '0.8rem', lineHeight: 1.2, color: 'text.secondary', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
            <AccountBalanceWalletIcon aria-hidden sx={{ fontSize: 13 }} />
            {shortAddr}
          </Box>
        </Box>
        <ExpandMoreIcon aria-hidden sx={{ fontSize: 18, color: 'text.secondary', flexShrink: 0, display: { xs: 'none', sm: 'block' } }} />
      </ButtonBase>
      <Menu
        anchorEl={anchor}
        open={open}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{
          paper: { sx: { width: 300, maxWidth: 'calc(100vw - 32px)', mt: 0.75, '& .MuiMenuItem-root': { whiteSpace: 'normal' } } },
          list: { id: menuId, 'aria-labelledby': buttonId, 'aria-describedby': whoId },
        }}
      >
        {/* who is signed in: not a menu child for screen readers, it is the menu's description instead */}
        <Box component="li" id={whoId} aria-hidden sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 1.5, pt: 0.75, pb: 1 }}>
          {avatar(36)}
          <Box component="span" sx={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            <Typography component="span" variant="subtitle1" noWrap sx={{ fontWeight: 700, lineHeight: 1.2 }}>
              {name}
            </Typography>
            <Typography component="span" variant="body2" color="text.secondary" noWrap>
              {authenticated ? (contact && contact !== name ? contact : 'TagiFi account') : 'Wallet connected, not logged in'}
            </Typography>
          </Box>
        </Box>
        <Divider />

        <MenuGroup label="Wallet">
          {/* the address and its balances; choosing it copies the address */}
          <MenuItem onClick={() => void copy()} disabled={!address} aria-label={`Copy wallet address${balanceText ? `. Balance: ${balanceText}` : ''}`} sx={{ alignItems: 'flex-start', py: 1 }}>
            <ListItemIcon sx={{ mt: 0.5 }}>
              <AccountBalanceWalletIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText
              primary={
                <>
                  <Box component="span" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                    {address ? shorten(address, 6) : 'Preparing your wallet…'}
                  </Box>
                  <Box component="span" sx={{ color: 'text.secondary' }}>
                    {walletName ? ` · ${usingAccount ? 'TagiFi account' : walletName}` : ''}
                  </Box>
                </>
              }
              secondary={
                <Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, mt: 0.25, color: 'text.primary' }}>
                  <Amount value={usdc} unit="USDC" funds={funds} />
                  <Amount value={sol} unit="SOL" funds={funds} />
                  {funds.failed && (
                    <Box component="span" sx={{ color: 'text.secondary', fontSize: '0.8rem', width: '100%' }}>
                      Could not read the balance right now
                    </Box>
                  )}
                </Box>
              }
            />
            <ContentCopyIcon aria-hidden fontSize="small" sx={{ color: 'text.secondary', ml: 1, mt: 0.25 }} />
          </MenuItem>
          {cluster === 'devnet' && (
            <MenuItem component="a" href={USDC_FAUCET_URL} {...NEW_TAB} onClick={close}>
              <ListItemIcon>
                <PaidIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText secondary="Pick Solana Devnet, paste your address">Get devnet USDC</ListItemText>
              <OpenInNewIcon aria-hidden sx={{ fontSize: 16, color: 'text.secondary', ml: 1 }} />
            </MenuItem>
          )}
          {cluster === 'devnet' ? (
            <MenuItem component="a" href={SOL_FAUCET_URL} {...NEW_TAB} onClick={close}>
              <ListItemIcon>
                <LocalGasStationIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText secondary="For network fees">Get devnet SOL</ListItemText>
              <OpenInNewIcon aria-hidden sx={{ fontSize: 16, color: 'text.secondary', ml: 1 }} />
            </MenuItem>
          ) : (
            <MenuItem onClick={() => void testSol()} disabled={!owner}>
              <ListItemIcon>
                <LocalGasStationIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>Get test SOL</ListItemText>
            </MenuItem>
          )}
          {canExport && (
            <MenuItem onClick={() => void exportKey()}>
              <ListItemIcon>
                <KeyIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText secondary="Move it to another wallet app">Export private key</ListItemText>
            </MenuItem>
          )}
          {authenticated && !usingAccount && privyAddress && (
            <MenuItem onClick={switchToAccount}>
              <ListItemIcon>
                <SwapHorizIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>Use my TagiFi account</ListItemText>
            </MenuItem>
          )}
          <MenuItem onClick={openWalletList}>
            <ListItemIcon>
              <AccountBalanceWalletIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{authenticated ? 'Use a wallet directly' : 'Change wallet'}</ListItemText>
          </MenuItem>
        </MenuGroup>
        <Divider />

        <MenuGroup label="Account">
          {!authenticated && (
            <MenuItem
              onClick={() => {
                close()
                openAuth('login', { onboard: true })
              }}
            >
              <ListItemIcon>
                <LoginIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText secondary="Google, email or wallet">Sign up or log in</ListItemText>
            </MenuItem>
          )}
          {authenticated && (
            <MenuItem onClick={() => goTo('account')}>
              <ListItemIcon>
                <ManageAccountsIcon fontSize="small" color={needsProfile ? 'warning' : undefined} />
              </ListItemIcon>
              <ListItemText secondary={needsProfile ? 'Your name and phone' : 'Name, phone and WhatsApp'}>{needsProfile ? 'Complete your profile' : 'My profile'}</ListItemText>
            </MenuItem>
          )}
          {authenticated && (
            <MenuItem onClick={() => goTo('orders')}>
              <ListItemIcon>
                <LocalShippingIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>My orders</ListItemText>
            </MenuItem>
          )}
          <MenuItem onClick={() => goTo('biz')}>
            <ListItemIcon>
              <BusinessIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>Business</ListItemText>
          </MenuItem>
          {isAdmin && (
            <MenuItem onClick={() => goTo('admin')}>
              <ListItemIcon>
                <AdminPanelSettingsIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>Admin review</ListItemText>
            </MenuItem>
          )}
          {authenticated && (
            <MenuItem onClick={() => void twoStep()}>
              <ListItemIcon>
                <VerifiedUserIcon fontSize="small" color={mfaOn ? 'success' : undefined} />
              </ListItemIcon>
              <ListItemText>2-step verification</ListItemText>
              <Typography variant="body2" sx={{ ml: 1, color: mfaOn ? 'success.main' : 'text.secondary', fontWeight: mfaOn ? 600 : 400 }}>
                {mfaOn ? 'On' : 'Set up'}
              </Typography>
            </MenuItem>
          )}
        </MenuGroup>
        <Divider />
        {authenticated ? (
          <MenuItem onClick={() => void logOut()}>
            <ListItemIcon>
              <LogoutIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>Log out</ListItemText>
          </MenuItem>
        ) : (
          <MenuItem
            onClick={() => {
              close()
              void disconnect().catch((e: unknown) => notify(friendlyError(e), 'error'))
            }}
          >
            <ListItemIcon>
              <LogoutIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>Disconnect</ListItemText>
          </MenuItem>
        )}
      </Menu>
    </>
  )
}
