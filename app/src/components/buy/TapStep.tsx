import { Alert, Chip, Stack, Typography } from '@mui/material'
import NfcIcon from '@mui/icons-material/Nfc'
import type { TapResult } from '../../lib/api'
import { PillButton } from '../design'
import { ChipSecurity } from '../StatusBits'

interface Props {
  /** The Buy tap already held, if any. */
  tap: TapResult | null
  /** The Check tap that opened the page can still be used (no need to tap again). */
  checkUsable: boolean
  working: boolean
  /** A payment is under way: the tap is settled, no "Scan again". */
  locked?: boolean
  /** Another step comes first (getting USDC): the scan button is not the key action then. */
  quiet?: boolean
  onTap: () => void
}

/** Step 1 of buying: the chip tap that proves the item is in front of the buyer. */
export function TapStep({ tap, checkUsable, working, locked, quiet, onTap }: Props) {
  if (tap)
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
        <Chip color="success" icon={<NfcIcon />} label="Chip verified" />
        <ChipSecurity secure={tap.secure} virtual={tap.virtual} />
        {!locked && <PillButton emphasis="quiet" size="small" disabled={working} onClick={onTap}>Scan again</PillButton>}
      </Stack>
    )
  if (checkUsable)
    return (
      <Alert severity="success" icon={<NfcIcon />}>
        You just scanned this chip. Choose how to pay below - no need to scan again.
      </Alert>
    )
  return (
    <Stack spacing={1}>
      <PillButton emphasis={quiet ? 'normal' : 'key'} startIcon={<NfcIcon />} disabled={working} onClick={onTap} fullWidth>
        Scan the item’s chip to pay
      </PillButton>
      <Typography variant="body2" color="text.secondary">
        Hold your phone to the chip. The scan proves the item is in front of you and checks again that it is genuine.
      </Typography>
    </Stack>
  )
}
