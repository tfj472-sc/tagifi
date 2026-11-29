import { useState } from 'react'
import { Alert, Autocomplete, Button, Card, CardContent, Chip, Stack, TextField, Typography } from '@mui/material'
import { useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import { AddrLink } from '../components/AddrLink'
import { ConnectPrompt } from '../components/ConnectPrompt'
import { TapDialog } from '../components/TapDialog'
import { useActions } from '../hooks/useActions'
import { useData } from '../hooks/useData'
import { useHealth } from '../hooks/useHealth'
import { useRunner } from '../hooks/useRunner'
import { cluster } from '../lib/explorer'
import { parseKey } from '../lib/pubkey'
import { issuerOf } from '../lib/selectors'

const DEVNET_USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'
const CATEGORIES = ['phone', 'laptop', 'bicycle', 'motorbike', 'tools', 'luxury', 'other']

/** A typed or pasted address (surrounding spaces ignored), or null. */
const keyOf = (s: string) => parseKey(s.trim())

export default function IssuerPage() {
  const { publicKey } = useWallet()
  const { config, issuers, loaded } = useData()
  const act = useActions()
  const { busy, tx } = useRunner()
  const health = useHealth()

  // forms
  const [issuerName, setIssuerName] = useState('')
  const [mint, setMint] = useState(cluster === 'devnet' ? DEVNET_USDC : '')
  const [maxAge, setMaxAge] = useState('900')
  const [name, setName] = useState('')
  const [category, setCategory] = useState('phone')
  const [serial, setSerial] = useState('')
  const [owner, setOwner] = useState('')
  const [tapOpen, setTapOpen] = useState(false)

  if (!publicKey) return <ConnectPrompt what="register as an issuer or manage chips" />
  if (!loaded) return <Typography color="text.secondary">Loading…</Typography>

  const me = issuerOf(issuers, publicKey)
  const isAdmin = !!config && config.admin.equals(publicKey)
  const ownerKey = keyOf(owner || publicKey.toBase58())
  const formOk = name.trim().length > 0 && name.length <= 40 && category.trim().length > 0 && category.length <= 16 && !!ownerKey

  return (
    <Stack spacing={2}>
      <Typography variant="h4" component="h1" sx={{ fontWeight: 800 }}>Issuer</Typography>

      {!config && (
        <Card>
          <CardContent>
            <Typography variant="h6" sx={{ mb: 1 }}>Set up TagiFi on this cluster</Typography>
            <Alert severity="info" sx={{ mb: 2 }}>Not initialised yet. Only the program's upgrade authority (the wallet that deployed it) can initialise, and it becomes the admin.</Alert>
            <Stack spacing={2}>
              <TextField label="Tap verifier (from API)" value={health?.tapVerifier ?? ''} slotProps={{ input: { readOnly: true } }} />
              <TextField label="Payment oracle (from API)" value={health?.paymentOracle ?? ''} slotProps={{ input: { readOnly: true } }} />
              <TextField label="USDC mint" value={mint} onChange={(e) => setMint(e.target.value)} error={!!mint && !keyOf(mint)} />
              <TextField label="Max attestation age (slots)" value={maxAge} onChange={(e) => setMaxAge(e.target.value.replace(/\D/g, ''))} />
              <Button
                variant="contained"
                disabled={!!busy || !health?.tapVerifier || !health.paymentOracle || !keyOf(mint) || !maxAge}
                onClick={() => tx('init', () => act.initConfig({ tapVerifier: new PublicKey(health!.tapVerifier!), paymentOracle: new PublicKey(health!.paymentOracle!), usdcMint: keyOf(mint)!, maxAge: Number(maxAge) }), 'TagiFi initialised.')}
              >
                Initialise
              </Button>
            </Stack>
          </CardContent>
        </Card>
      )}

      {!!health?.problems.length && (
        <Alert severity="error">Server settings missing: {health.problems.join('; ')}</Alert>
      )}

      {config && isAdmin && health?.tapVerifier && health.paymentOracle && (!config.tapVerifier.equals(new PublicKey(health.tapVerifier)) || !config.paymentOracle.equals(new PublicKey(health.paymentOracle))) && (
        <Card>
          <CardContent>
            <Typography variant="h6" sx={{ mb: 1 }}>Admin: keys</Typography>
            <Alert severity="warning" sx={{ mb: 2 }}>The API signs with keys that differ from the on-chain config, so its taps and payments are rejected. Rotate the config to the API's keys (for example after replacing a leaked key).</Alert>
            <Button
              variant="contained"
              disabled={!!busy}
              onClick={() => tx('rotate', () => act.updateConfig({ tapVerifier: new PublicKey(health.tapVerifier!), paymentOracle: new PublicKey(health.paymentOracle!), usdcMint: config.usdcMint, maxAge: config.maxAge }), 'Keys rotated.')}
            >
              Use the API's keys
            </Button>
          </CardContent>
        </Card>
      )}

      {config && isAdmin && (
        <Card>
          <CardContent>
            <Typography variant="h6" sx={{ mb: 1 }}>Admin: issuers</Typography>
            {!issuers.length && <Typography color="text.secondary">No issuers yet.</Typography>}
            <Stack spacing={1.5}>
              {issuers.map((i) => (
                <Stack key={i.address.toBase58()} direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                  <Typography sx={{ fontWeight: 700 }}>{i.name}</Typography>
                  <AddrLink address={i.authority.toBase58()} />
                  <Chip size="small" label={`${i.items} items`} />
                  <Chip size="small" color={i.approved ? 'success' : 'warning'} label={i.approved ? 'approved' : 'pending'} />
                  <Button size="small" variant="outlined" disabled={!!busy} onClick={() => tx(`appr-${i.address.toBase58()}`, () => act.approveIssuer(i.authority, !i.approved))}>
                    {i.approved ? 'Revoke' : 'Approve'}
                  </Button>
                </Stack>
              ))}
            </Stack>
          </CardContent>
        </Card>
      )}

      {config && !me && (
        <Card>
          <CardContent>
            <Typography variant="h6" sx={{ mb: 1 }}>Register as an issuer</Typography>
            <Typography color="text.secondary" sx={{ mb: 2 }}>Manufacturers and shops that put chips on items. The admin must approve you before you can register chips.</Typography>
            <Stack direction="row" spacing={1}>
              <TextField size="small" fullWidth label="Issuer name" value={issuerName} onChange={(e) => setIssuerName(e.target.value)} slotProps={{ htmlInput: { maxLength: 32 } }} />
              <Button variant="contained" disabled={!!busy || !issuerName.trim()} onClick={() => tx('reg-issuer', () => act.registerIssuer(issuerName.trim()), 'Registered. Waiting for admin approval.')}>Register</Button>
            </Stack>
          </CardContent>
        </Card>
      )}

      {config && me && !me.approved && <Alert severity="warning">{me.name}: pending admin approval. You can register chips once approved.</Alert>}

      {config && me?.approved && (
        <Card>
          <CardContent>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
              <Typography variant="h6">Register a new chip</Typography>
              <Chip size="small" color="success" label={me.name} />
            </Stack>
            <Typography color="text.secondary" sx={{ mb: 2 }}>Fill in the item, then tap the new chip (or mint a virtual one) to bind it to the owner.</Typography>
            <Stack spacing={2}>
              <TextField label="Item name" value={name} onChange={(e) => setName(e.target.value)} slotProps={{ htmlInput: { maxLength: 40 } }} placeholder="e.g. Tecno Spark 20" />
              <Autocomplete freeSolo options={CATEGORIES} value={category} onInputChange={(_, v) => setCategory(v)} renderInput={(p) => <TextField {...p} label="Category" error={category.length > 16} helperText={category.length > 16 ? 'Max 16 characters' : ' '} />} />
              <TextField label="Serial / IMEI (optional, stored as a hash)" value={serial} onChange={(e) => setSerial(e.target.value)} />
              <TextField label="Initial owner wallet" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder={publicKey.toBase58()} error={!!owner && !ownerKey} />
              <Button variant="contained" disabled={!formOk || !!busy} onClick={() => setTapOpen(true)}>Tap chip &amp; register</Button>
            </Stack>
          </CardContent>
        </Card>
      )}

      <TapDialog
        open={tapOpen}
        title="Tap the new chip"
        hint="Tap the new chip (or mint a virtual chip below). It will be registered to the owner above."
        action="Register"
        actor={ownerKey?.toBase58()}
        fees="register"
        onClose={() => setTapOpen(false)}
        onTap={async (t) => {
          setTapOpen(false)
          const sig = await tx('register', () => act.registerItem({ tap: t, name: name.trim(), category: category.trim(), serial, owner: ownerKey! }), 'Chip registered.')
          if (sig) { setName(''); setSerial('') }
        }}
      />
    </Stack>
  )
}
