import { Chip, Paper, Stack, Typography } from '@mui/material'
import type { ReactNode } from 'react'
import VerifiedIcon from '@mui/icons-material/Verified'
import GppBadIcon from '@mui/icons-material/GppBad'
import HelpIcon from '@mui/icons-material/Help'
import { RADIUS } from '../providers/theme'

/** The big verdict banner. `dense` is the smaller variant for the item page. */
export function Banner({ kind, title, sub, dense }: { kind: 'genuine' | 'stolen' | 'unknown'; title: string; sub: ReactNode; dense?: boolean }) {
  const size = dense ? 36 : 56
  const c = {
    genuine: { bg: 'success.main', icon: <VerifiedIcon sx={{ fontSize: size }} /> },
    stolen: { bg: 'error.main', icon: <GppBadIcon sx={{ fontSize: size }} /> },
    unknown: { bg: 'warning.main', icon: <HelpIcon sx={{ fontSize: size }} /> },
  }[kind]
  return (
    <Paper elevation={0} sx={{ bgcolor: c.bg, color: '#fff', p: dense ? { xs: 1.5, sm: 2 } : { xs: 2, sm: 3 }, borderRadius: `${RADIUS.card}px`, border: 0 }}>
      <Stack direction="row" spacing={dense ? 1.5 : 2} sx={{ alignItems: 'center' }}>
        {c.icon}
        <div>
          <Typography
            variant={dense ? 'h6' : 'h4'}
            component={dense ? 'p' : 'h1'}
            sx={{ fontWeight: 800, letterSpacing: 1, fontSize: dense ? { xs: 18, sm: 20 } : { xs: 26, sm: 34 }, lineHeight: 1.2 }}
          >
            {title}
          </Typography>
          <Typography variant={dense ? 'body2' : 'body1'}>{sub}</Typography>
        </div>
      </Stack>
    </Paper>
  )
}

export function ChipSecurity({ secure, virtual }: { secure: boolean; virtual: boolean }) {
  if (virtual) return <Chip size="small" color="info" label="Virtual chip (demo)" />
  if (!secure) return <Chip size="small" color="warning" label="Low security sticker (clonable)" />
  return <Chip size="small" color="success" variant="outlined" label="NTAG 424 DNA (cryptographic)" />
}
