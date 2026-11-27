import { MenuItem, TextField } from '@mui/material'
import type { CampaignView } from '../lib/model'
import { shorten } from '../lib/explorer'

export function CampaignSelect({
  campaigns,
  value,
  onChange,
  label = 'Campaign',
}: {
  campaigns: CampaignView[]
  value: CampaignView | null
  onChange: (key: string) => void
  label?: string
}) {
  return (
    <TextField select fullWidth size="small" label={label} value={value?.address.toBase58() ?? ''} onChange={(e) => onChange(e.target.value)}>
      {campaigns.map((c) => (
        <MenuItem key={c.address.toBase58()} value={c.address.toBase58()}>
          {c.name || 'Untitled'} · {shorten(c.address.toBase58(), 4)}
        </MenuItem>
      ))}
    </TextField>
  )
}
