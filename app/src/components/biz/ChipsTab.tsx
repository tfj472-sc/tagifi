import { useMemo } from 'react'
import { Accordion, AccordionDetails, AccordionSummary, Box, Link, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import MemoryIcon from '@mui/icons-material/Memory'
import NfcIcon from '@mui/icons-material/Nfc'
import PlaylistAddIcon from '@mui/icons-material/PlaylistAdd'
import { hrefTo } from '../../hooks/useRoute'
import { BatchRegister } from './BatchRegister'
import { serialSet } from './batch'
import { RegisterOneChip } from './RegisterOneChip'
import type { BizData } from './useBizData'

export type ChipsView = 'one' | 'batch'

export function ChipsTab({ biz, wallet, view, onView }: { biz: BizData; wallet: string; view: ChipsView; onView: (v: ChipsView) => void }) {
  const known = useMemo(() => serialSet(biz.items), [biz.items])
  return (
    <Stack spacing={2}>
      <ToggleButtonGroup
        exclusive
        color="primary"
        value={view}
        onChange={(_, v: ChipsView | null) => v && onView(v)}
        aria-label="Register one chip or a batch"
        sx={{ alignSelf: { xs: 'stretch', sm: 'flex-start' }, '& .MuiToggleButton-root': { flex: { xs: 1, sm: 'none' }, px: 2, gap: 0.75, textTransform: 'none', fontWeight: 700 } }}
      >
        <ToggleButton value="one"><NfcIcon fontSize="small" /> One chip</ToggleButton>
        <ToggleButton value="batch"><PlaylistAddIcon fontSize="small" /> Batch</ToggleButton>
      </ToggleButtonGroup>

      {/* both stay mounted, so switching does not drop a half-filled form or a running batch */}
      <Box hidden={view !== 'one'}>
        <RegisterOneChip wallet={wallet} knownSerials={known} />
      </Box>
      <Box hidden={view !== 'batch'}>
        <BatchRegister wallet={wallet} knownSerials={known} />
      </Box>

      <HardwareGuide />
    </Stack>
  )
}

/** What a real chip needs before it can be registered (no secrets: the keys are made by the operator's own machine). */
function HardwareGuide() {
  return (
    <Accordion disableGutters>
      <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls="hw-guide" id="hw-guide-head">
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <MemoryIcon color="primary" />
          <Typography sx={{ fontWeight: 800 }}>Chips, keys and the hardware guide</Typography>
        </Stack>
      </AccordionSummary>
      <AccordionDetails id="hw-guide">
        <Stack spacing={1.5}>
          <Typography variant="body2">
            Use <b>NXP NTAG 424 DNA</b> chips (stickers, tags or cards). Every tap makes a fresh cryptographic code, so a photo or copy of a tap
            link works only once. Plain NTAG213/215 stickers can be copied and are for demos only.
          </Typography>
          <Typography variant="body2">
            <b>Each chip has its own key.</b> Before a chip can be registered, the TagiFi operator personalises it: one key shared by all chips, plus
            a per-chip key derived from the server's master key and the chip's UID. If one chip's key is ever read out, only that chip can be
            forged. Keys are secret: never paste them into chats, emails or screenshots.
          </Typography>
          <Box component="ol" sx={{ pl: 2.5, m: 0, '& li': { mb: 0.5 } }}>
            <Typography component="li" variant="body2">Read the chip's 7-byte UID with any NFC writer app.</Typography>
            <Typography component="li" variant="body2">
              The operator runs <Box component="code" sx={{ fontFamily: 'monospace' }}>pnpm chip-keys &lt;UID&gt; --prod</Box> on their own machine and writes the two keys to
              the chip.
            </Typography>
            <Typography component="li" variant="body2">Write the TagiFi tap URL and turn on SUN (encrypted UID and counter, plus a CMAC), as the guide at the top of scripts/chip-keys.ts explains.</Typography>
            <Typography component="li" variant="body2">Tap it here: a ready chip shows "NTAG 424 DNA (cryptographic)". A factory chip shows "not a genuine chip".</Typography>
          </Box>
          <Typography variant="body2" color="text.secondary">
            No chips yet? Try everything with <Link href={hrefTo('sim')}>virtual chips</Link> (same cryptography, marked "virtual" everywhere).
          </Typography>
        </Stack>
      </AccordionDetails>
    </Accordion>
  )
}
