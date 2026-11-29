import { useRef, useState } from 'react'
import { Box, CircularProgress, Stack, Typography } from '@mui/material'
import WhatsAppIcon from '@mui/icons-material/WhatsApp'
import { openAuth } from '../../auth/session'
import { hrefTo } from '../../hooks/useRoute'
import type { ContactResponse } from '../../lib/api'
import { ApiError, friendlyError } from '../../lib/errors'
import { PillButton } from '../design'
import { NEW_TAB } from './links'

const WA_GREEN = '#25D366'

type Outcome =
  | { kind: 'open'; url: string; name?: string }
  | { kind: 'off' }
  | { kind: 'login' }
  | { kind: 'profile' }
  | { kind: 'error'; text: string }

interface Props {
  /** Asks the API for the wa.me link (apiSellerContact / apiOrderContact / apiCourierContact). Called on click only. */
  load: () => Promise<ContactResponse>
  /** "Message the seller on WhatsApp". */
  label: string
  /** Who, for the notes: "seller", "buyer". */
  who: string
  /** Where #/account sends the user back after creating a profile (a route query, e.g. "item?a=..."). */
  next?: string
  fullWidth?: boolean
}

/**
 * Click-to-chat on WhatsApp. The link is asked for on click (the API rate-limits it), then opened in a new tab; the
 * button turns into a plain link to it, also for a browser that blocked the new tab. The phone number stays inside
 * the wa.me link: it is never shown here, nor logged. A person who has not turned WhatsApp messages on gets a neutral
 * note.
 */
export function WhatsAppButton({ load, label, who, next, fullWidth }: Props) {
  const [busy, setBusy] = useState(false)
  const [out, setOut] = useState<Outcome | null>(null)
  const running = useRef(false)

  const click = async () => {
    if (running.current) return
    running.current = true
    setBusy(true)
    try {
      const r = await load()
      if (r.available && r.url && /^https:\/\/wa\.me\//.test(r.url)) {
        setOut({ kind: 'open', url: r.url, name: r.name })
        window.open(r.url, '_blank', 'noopener,noreferrer')
      } else setOut({ kind: 'off' })
    } catch (e) {
      const code = e instanceof ApiError ? e.code : ''
      if (code === 'AUTH_REQUIRED') setOut({ kind: 'login' })
      else if (code === 'NO_ACCOUNT') setOut({ kind: 'profile' })
      else setOut({ kind: 'error', text: friendlyError(e) })
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const icon = <WhatsAppIcon sx={{ color: WA_GREEN }} />
  if (out?.kind === 'open')
    return (
      <Stack spacing={0.5} sx={{ alignItems: fullWidth ? 'stretch' : 'flex-start' }}>
        <PillButton startIcon={icon} href={out.url} {...NEW_TAB} fullWidth={fullWidth}>
          {out.name ? `Open the chat with ${out.name}` : 'Open the WhatsApp chat'}
        </PillButton>
        <Typography variant="caption" color="text.secondary">
          WhatsApp opens in a new tab with a message ready to send.
        </Typography>
      </Stack>
    )

  return (
    <Stack spacing={0.75} sx={{ alignItems: fullWidth ? 'stretch' : 'flex-start' }}>
      <PillButton
        startIcon={busy ? <CircularProgress size={16} color="inherit" /> : icon}
        disabled={busy || out?.kind === 'off'}
        onClick={() => void click()}
        fullWidth={fullWidth}
      >
        {label}
      </PillButton>
      {out && (
        <Box role="status" sx={{ typography: 'body2', color: 'text.secondary' }}>
          {out.kind === 'off' && `The ${who} hasn't turned on WhatsApp messages.`}
          {out.kind === 'login' && (
            <>
              Log in to message the {who}.{' '}
              <PillButton emphasis="quiet" size="small" onClick={() => openAuth('login')} sx={{ verticalAlign: 'baseline', minWidth: 0, px: 1 }}>
                Log in
              </PillButton>
            </>
          )}
          {out.kind === 'profile' && (
            <>
              Create your TagiFi profile first: the {who} sees your name.{' '}
              <PillButton
                emphasis="quiet"
                size="small"
                href={hrefTo('account', next ? `next=${encodeURIComponent(next)}` : undefined)}
                sx={{ verticalAlign: 'baseline', minWidth: 0, px: 1 }}
              >
                Create profile
              </PillButton>
            </>
          )}
          {out.kind === 'error' && out.text}
        </Box>
      )}
    </Stack>
  )
}
