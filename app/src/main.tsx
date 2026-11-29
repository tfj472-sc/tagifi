import './polyfills'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AppProviders } from './providers/AppProviders'
import App from './App'

// A chip's NDEF URL is https://<app>/t?picc=..&cmac=.. ; the app is hash-routed, so fold it into #/t?...
if (window.location.pathname === '/t' && window.location.search) {
  window.history.replaceState(null, '', `/#/t${window.location.search}`)
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProviders>
      <App />
    </AppProviders>
  </StrictMode>,
)
