import { useMemo, useState } from 'react'
import { MenuItem, Stack, TextField, Typography } from '@mui/material'
import { useData } from '../hooks/useData'
import { useSimChips } from '../hooks/useSimChips'
import { apiSimTap } from '../lib/api'
import { friendlyError } from '../lib/errors'
import { issuerOf, itemAt } from '../lib/selectors'
import { defaultSimChip } from '../lib/simChips'
import { verdictOf } from '../lib/verdict'
import { useNotify } from '../hooks/useNotify'
import { PillButton } from './design'

/**
 * Pick or mint a virtual chip and "tap" it (server returns the next valid SUN URL). `item`: the item a tap dialog is
 * bound to, whose chip is selected first. Otherwise the first choice is a chip minted here or a GENUINE item's chip,
 * never simply the newest chip someone minted (lib/simChips.ts).
 */
export function SimChipPicker({ onUrl, disabled, item, mintLabel = 'Mint virtual chip' }: { onUrl: (url: string) => void; disabled?: boolean; item?: string; mintLabel?: string }) {
  const { chips, mine, enabled, mint } = useSimChips()
  const { items, issuers } = useData()
  const notify = useNotify()
  const [uid, setUid] = useState('')
  const [busy, setBusy] = useState(false)
  const fallback = useMemo(() => {
    const genuine = new Set(items.filter((i) => verdictOf(i, issuerOf(issuers, i.issuer)) === 'genuine').map((i) => i.chipHash.toLowerCase()))
    const bound = item ? itemAt(items, item) : undefined
    return defaultSimChip(chips, { itemChipHash: bound?.chipHash, mine, genuineChipHashes: genuine })
  }, [chips, mine, items, issuers, item])
  const selected = uid || fallback

  if (!enabled) return <Typography variant="body2" color="text.secondary">Virtual chips are disabled on this server.</Typography>

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      notify(friendlyError(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Stack spacing={1.5}>
      <TextField select size="small" label="Virtual chip" value={selected} onChange={(e) => setUid(e.target.value)} disabled={!chips.length}
        helperText={!chips.length ? 'No virtual chips yet' : selected ? 'Demo chip simulated by the server (same crypto as a real NTAG 424 DNA)' : 'Choose a chip, or mint your own'}>
        {chips.map((c) => (
          <MenuItem key={c.uid} value={c.uid}>
            {c.label} · {c.uid.slice(0, 8)}…
          </MenuItem>
        ))}
      </TextField>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        <PillButton emphasis="key" size="medium" disabled={disabled || busy || !selected} onClick={() => run(async () => onUrl((await apiSimTap(selected)).url))} sx={{ minHeight: 44, fontSize: '1rem' }}>
          Tap virtual chip
        </PillButton>
        <PillButton disabled={disabled || busy} onClick={() => run(async () => { const c = await mint(''); setUid(c.uid) })}>
          {mintLabel}
        </PillButton>
      </Stack>
    </Stack>
  )
}
