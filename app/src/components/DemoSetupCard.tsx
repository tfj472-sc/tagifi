import { useState } from 'react'
import { Alert, Button, Link, Stack, TextField, Typography } from '@mui/material'
import SettingsIcon from '@mui/icons-material/Settings'
import { useConnection, useWallet } from '@solana/wallet-adapter-react'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToCheckedInstruction,
  getAssociatedTokenAddressSync,
  getMinimumBalanceForRentExemptMint,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token'
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from '@solana/web3.js'
import { CardShell } from './CardShell'
import { ConnectPrompt } from './ConnectPrompt'
import { useBalance } from '../hooks/useBalance'
import { useRunner } from '../hooks/useRunner'
import { useSendTx } from '../hooks/useSendTx'
import { useTokenBalance } from '../hooks/useTokenBalance'
import { cluster } from '../lib/explorer'
import { fmtUsdc } from '../lib/format'
import { AddrLink } from './AddrLink'

const FAUCET = 'https://faucet.solana.com'

export function DemoSetupCard({ mint, onMint }: { mint: PublicKey | null; onMint: (m: PublicKey) => void }) {
  const { connection } = useConnection()
  const { publicKey } = useWallet()
  const { lamports, refresh: refreshSol } = useBalance()
  const usdc = useTokenBalance(mint, publicKey)
  const send = useSendTx()
  const { busy, run } = useRunner()
  const [mintText, setMintText] = useState('')
  const [faucetHint, setFaucetHint] = useState(false)

  const airdrop = () =>
    run('airdrop', async () => {
      if (!publicKey) return
      try {
        const sig = await connection.requestAirdrop(publicKey, LAMPORTS_PER_SOL)
        const latest = await connection.getLatestBlockhash()
        const res = await connection.confirmTransaction({ signature: sig, ...latest }, 'confirmed')
        if (res.value.err) throw new Error(`Airdrop failed: ${JSON.stringify(res.value.err)}`)
        setFaucetHint(false)
        void refreshSol()
      } catch (e) {
        if (cluster === 'devnet') setFaucetHint(true)
        throw e
      }
    }, 'Airdropped 1 SOL')

  const createMint = () =>
    run('mint', async () => {
      if (!publicKey) return
      const kp = Keypair.generate()
      const ata = getAssociatedTokenAddressSync(kp.publicKey, publicKey)
      const rent = await getMinimumBalanceForRentExemptMint(connection)
      await send(
        [
          SystemProgram.createAccount({ fromPubkey: publicKey, newAccountPubkey: kp.publicKey, space: MINT_SIZE, lamports: rent, programId: TOKEN_PROGRAM_ID }),
          createInitializeMint2Instruction(kp.publicKey, 6, publicKey, null),
          createAssociatedTokenAccountIdempotentInstruction(publicKey, ata, publicKey, kp.publicKey),
          createMintToCheckedInstruction(kp.publicKey, ata, publicKey, 1_000_000_000n, 6),
        ],
        [kp],
      )
      onMint(kp.publicKey)
      void usdc.refresh()
    }, 'Created a test USDC mint and minted 1,000 to you')

  const mintMore = () =>
    run('mintmore', async () => {
      if (!publicKey || !mint) return
      const ata = getAssociatedTokenAddressSync(mint, publicKey)
      await send([
        createAssociatedTokenAccountIdempotentInstruction(publicKey, ata, publicKey, mint),
        createMintToCheckedInstruction(mint, ata, publicKey, 1_000_000_000n, 6),
      ])
      void usdc.refresh()
    }, 'Minted 1,000 test USDC (only works if you are the mint authority)')

  const useExisting = () => {
    try {
      onMint(new PublicKey(mintText.trim()))
      setMintText('')
    } catch {
      run('badmint', async () => {
        throw new Error('That is not a valid mint address')
      })
    }
  }

  return (
    <CardShell title="Demo setup" icon={<SettingsIcon color="primary" />}>
      {!publicKey ? (
        <ConnectPrompt />
      ) : (
        <Stack spacing={2}>
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
            <Typography variant="h5" sx={{ fontWeight: 700 }}>
              {lamports === null ? '…' : (lamports / LAMPORTS_PER_SOL).toLocaleString(undefined, { maximumFractionDigits: 4 })} SOL
            </Typography>
            <Button variant="outlined" size="small" onClick={() => void airdrop()} disabled={busy === 'airdrop'}>
              {busy === 'airdrop' ? 'Requesting…' : 'Airdrop 1 SOL'}
            </Button>
          </Stack>
          {faucetHint && (
            <Alert severity="warning">
              Airdrop rate-limited. Use the{' '}
              <Link href={FAUCET} target="_blank" rel="noreferrer">
                web faucet
              </Link>{' '}
              instead.
            </Alert>
          )}
          {mint ? (
            <Stack spacing={1}>
              <Typography variant="body2" color="text.secondary">
                Test USDC mint (6 decimals): <AddrLink address={mint.toBase58()} />
              </Typography>
              <Typography variant="h5" sx={{ fontWeight: 700 }}>
                {usdc.amount === null ? '…' : fmtUsdc(usdc.amount)} USDC
              </Typography>
              <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
                <Button variant="outlined" size="small" onClick={() => void mintMore()} disabled={!!busy}>
                  Mint 1,000 more
                </Button>
                <Button size="small" onClick={() => void createMint()} disabled={!!busy}>
                  Create a new mint
                </Button>
              </Stack>
            </Stack>
          ) : (
            <Stack spacing={1}>
              <Typography color="text.secondary">
                Campaigns are funded in USDC. For the demo, create your own 6-decimal test mint (you become its mint authority) and get 1,000 test USDC.
              </Typography>
              <Button variant="contained" onClick={() => void createMint()} disabled={!!busy} sx={{ alignSelf: 'flex-start' }}>
                {busy === 'mint' ? 'Creating…' : 'Create test USDC + mint 1,000'}
              </Button>
            </Stack>
          )}
          <Stack direction="row" spacing={1}>
            <TextField size="small" fullWidth label="Or use an existing mint address" value={mintText} onChange={(e) => setMintText(e.target.value)} />
            <Button onClick={useExisting} disabled={!mintText.trim()}>
              Use
            </Button>
          </Stack>
        </Stack>
      )}
    </CardShell>
  )
}
