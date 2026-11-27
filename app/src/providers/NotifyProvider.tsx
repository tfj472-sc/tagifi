import { createContext, useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Alert, Snackbar } from '@mui/material'
import type { AlertColor } from '@mui/material'

export interface Notify {
  (message: ReactNode, severity?: AlertColor): void
}

// eslint-disable-next-line react-refresh/only-export-components
export const NotifyContext = createContext<Notify>(() => {})

export function NotifyProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ message: ReactNode; severity: AlertColor; open: boolean }>({
    message: '',
    severity: 'info',
    open: false,
  })
  const notify = useCallback<Notify>((message, severity = 'info') => setState({ message, severity, open: true }), [])
  const value = useMemo(() => notify, [notify])
  return (
    <NotifyContext.Provider value={value}>
      {children}
      <Snackbar
        open={state.open}
        autoHideDuration={8000}
        onClose={(_, reason) => reason !== 'clickaway' && setState((s) => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity={state.severity} variant="filled" onClose={() => setState((s) => ({ ...s, open: false }))} sx={{ width: '100%' }}>
          {state.message}
        </Alert>
      </Snackbar>
    </NotifyContext.Provider>
  )
}
