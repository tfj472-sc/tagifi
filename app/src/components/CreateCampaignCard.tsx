import { useMemo, useState } from 'react'
import { Alert, Button, Chip, MenuItem, Stack, TextField, Typography } from '@mui/material'
import RocketLaunchIcon from '@mui/icons-material/RocketLaunch'
import { useWallet } from '@solana/wallet-adapter-react'
import { PublicKey } from '@solana/web3.js'
import { CardShell } from './CardShell'
import { ConnectPrompt } from './ConnectPrompt'
import { useActions } from '../hooks/useActions'
import { useData } from '../hooks/useData'
import { useHealth } from '../hooks/useHealth'
import { useRunner } from '../hooks/useRunner'
import { bytesToHex } from '../lib/attestation'
import { parseUsdc } from '../lib/format'
import { sha256Text } from '../lib/sha256'
import { lsSet } from '../lib/store'
import { registerSpec, specJson } from '../lib/verifier'

export function CreateCampaignCard({ mint }: { mint: PublicKey | null }) {
  const { publicKey } = useWallet()
  const { setSelectedKey } = useData()
  const actions = useActions()
  const { health, error: healthError, loading: healthLoading, refresh: refreshHealth } = useHealth()
  const { busy, run } = useRunner()

  const [name, setName] = useState('Fizz Cola cooler pact')
  const [brands, setBrands] = useState('Coca-Cola, Fanta, Sprite, Stoney, Krest, Minute Maid, Dasani, Novida')
  const [share, setShare] = useState('20')
  const [reward, setReward] = useState('5')
  const [periodSecs, setPeriodSecs] = useState('120')
  const [numPeriods, setNumPeriods] = useState('30')
  const [challenge, setChallenge] = useState('20')
  const [ttl, setTtl] = useState('600')
  const [threshold, setThreshold] = useState('2')
  const [manual, setManual] = useState<string[]>(['', '', ''])

  const fromHealth = useMemo(() => {
    const find = (r: string) => health?.verifiers.find((v) => v.role === r)?.pubkey ?? ''
    return [find('modelA'), find('modelB'), find('auditor')]
  }, [health])
  const keys = [0, 1, 2].map((i) => manual[i] || fromHealth[i])
  const labels = ['Model A key', 'Model B key', 'Human auditor key']

  const create = () =>
    run('create', async () => {
      if (!mint) throw new Error('Create or choose a test USDC mint first (Demo setup)')
      const brandList = brands.split(',').map((b) => b.trim()).filter(Boolean)
      if (!brandList.length) throw new Error('List at least one incumbent brand')
      const minBps = Math.round(Number(share) * 100)
      const verifiers = keys.map((k, i) => {
        try {
          return new PublicKey(k)
        } catch {
          throw new Error(`${labels[i]} is missing or invalid`)
        }
      })
      const spec = { minRivalShareBps: minBps, incumbentBrands: brandList }
      const json = specJson(spec)
      const specHash = sha256Text(json)
      lsSet(`cp.spec.${bytesToHex(specHash)}`, json)
      // Publish by hash so a duka on another device can fetch it (best effort; they re-check the hash on-chain).
      await registerSpec(spec).catch(() => undefined)
      const { campaign } = await actions.createCampaign({
        name: name.trim(),
        mint,
        specHash,
        verifiers,
        threshold: Number(threshold),
        rewardPerClaim: parseUsdc(reward),
        minRivalShareBps: minBps,
        startTs: Math.floor(Date.now() / 1000) - 60,
        periodSecs: Number(periodSecs),
        numPeriods: Number(numPeriods),
        challengeSecs: Number(challenge),
        captureTtlSlots: Number(ttl),
      })
      setSelectedKey(campaign.toBase58())
    }, 'Campaign created. Next: fund it and enroll an outlet.')

  return (
    <CardShell title="Create campaign" icon={<RocketLaunchIcon color="primary" />}>
      {!publicKey ? (
        <ConnectPrompt />
      ) : (
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">
            Pay a duka each period its cooler gives rival drinks at least the minimum share of facings. Kenya requires 20% rival space in company-lent coolers.
          </Typography>
          <TextField size="small" label="Campaign name (max 32)" value={name} onChange={(e) => setName(e.target.value)} slotProps={{ htmlInput: { maxLength: 32 } }} />
          <TextField size="small" label="Incumbent brands (comma separated)" value={brands} onChange={(e) => setBrands(e.target.value)} helperText="Everything else counts as rival share." />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField size="small" fullWidth label="Min rival share (%)" value={share} onChange={(e) => setShare(e.target.value)} type="number" />
            <TextField size="small" fullWidth label="Reward per period (USDC)" value={reward} onChange={(e) => setReward(e.target.value)} />
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField size="small" fullWidth label="Period length (seconds)" value={periodSecs} onChange={(e) => setPeriodSecs(e.target.value)} type="number" />
            <TextField size="small" fullWidth label="Number of periods" value={numPeriods} onChange={(e) => setNumPeriods(e.target.value)} type="number" />
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField size="small" fullWidth label="Challenge window (seconds)" value={challenge} onChange={(e) => setChallenge(e.target.value)} type="number" />
            <TextField size="small" fullWidth label="Code lifetime (slots, ~0.4s each)" value={ttl} onChange={(e) => setTtl(e.target.value)} type="number" />
          </Stack>
          <TextField select size="small" label="Signatures needed (of 3)" value={threshold} onChange={(e) => setThreshold(e.target.value)}>
            {[1, 2, 3].map((n) => (
              <MenuItem key={n} value={String(n)}>
                {n} of 3
              </MenuItem>
            ))}
          </TextField>
          <Stack spacing={1}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
              <Typography variant="subtitle2">Verifier keys</Typography>
              {healthLoading ? (
                <Chip size="small" label="checking verifier…" />
              ) : health ? (
                <Chip size="small" color="success" label={`verifier online (${health.mode})`} />
              ) : (
                <Chip size="small" color="error" label="verifier offline" />
              )}
              <Button size="small" onClick={() => void refreshHealth()}>
                Reload
              </Button>
            </Stack>
            {healthError && <Alert severity="warning">{healthError} You can paste the three keys manually.</Alert>}
            {[0, 1, 2].map((i) => (
              <TextField
                key={i}
                size="small"
                label={labels[i]}
                value={manual[i] || fromHealth[i]}
                onChange={(e) => setManual((m) => m.map((x, j) => (j === i ? e.target.value : x)))}
                slotProps={{ htmlInput: { style: { fontFamily: 'monospace', fontSize: 12 } } }}
              />
            ))}
          </Stack>
          <Button variant="contained" onClick={() => void create()} disabled={!!busy} sx={{ alignSelf: 'flex-start' }}>
            {busy === 'create' ? 'Creating…' : 'Create campaign'}
          </Button>
        </Stack>
      )}
    </CardShell>
  )
}
