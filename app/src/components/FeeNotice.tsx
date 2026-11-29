import { Alert, CircularProgress, Snackbar } from '@mui/material'
import { useFeeNoteState } from '../hooks/useFeeGuard'

/**
 * The app-wide progress notice while a wallet gets SOL for a transaction (hooks/useFeeGuard.ts): any page's action can
 * need it (registering an issuer or a chip, listing, a transfer...). Hidden while a view shows the note itself (the
 * buy flow). At the top, so it never covers the result toasts at the bottom.
 */
export function FeeNotice() {
  const { note, inline } = useFeeNoteState()
  return (
    <Snackbar open={!!note && inline === 0} anchorOrigin={{ vertical: 'top', horizontal: 'center' }} transitionDuration={{ exit: 0 }}>
      <Alert severity="info" variant="filled" role="status" icon={<CircularProgress size={18} color="inherit" aria-hidden />} sx={{ width: '100%' }}>
        {note}
      </Alert>
    </Snackbar>
  )
}
