import { createTheme } from '@mui/material/styles'

export const makeTheme = (mode: 'light' | 'dark') =>
  createTheme({
    palette: {
      mode,
      primary: { main: mode === 'dark' ? '#b07cff' : '#7b3fe4' },
      secondary: { main: mode === 'dark' ? '#14f195' : '#0a9e63' },
      background: mode === 'dark' ? { default: '#0e0b16', paper: '#181326' } : { default: '#f6f4fb', paper: '#ffffff' },
    },
    shape: { borderRadius: 14 },
    typography: { button: { textTransform: 'none', fontWeight: 600 } },
    components: { MuiCard: { defaultProps: { variant: 'outlined' } } },
  })
