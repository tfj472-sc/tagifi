import { useCallback, useEffect, useState } from 'react'

/** Chrome's install event (Android and desktop). Not in the DOM typings. */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const standalone = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true)

// Captured at module load so an event fired before React mounts is not lost.
let pending: BeforeInstallPromptEvent | null = null
const listeners = new Set<() => void>()
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // keep the event for our own button instead of the browser's mini-infobar
    pending = e as BeforeInstallPromptEvent
    listeners.forEach((l) => l())
  })
  window.addEventListener('appinstalled', () => {
    pending = null
    listeners.forEach((l) => l())
  })
}

/**
 * Offer "Install app" where the browser allows it (Chrome on Android fires beforeinstallprompt once the manifest
 * qualifies). `canInstall` is false when already running as the installed app or when the browser has no prompt
 * (iPhone: Share > Add to Home Screen instead).
 */
export function useInstallPrompt() {
  const [evt, setEvt] = useState<BeforeInstallPromptEvent | null>(pending)
  const [installed, setInstalled] = useState(standalone)

  useEffect(() => {
    const sync = () => {
      setEvt(pending)
      if (!pending) setInstalled(standalone())
    }
    listeners.add(sync)
    sync()
    return () => {
      listeners.delete(sync)
    }
  }, [])

  const install = useCallback(async () => {
    if (!evt) return
    await evt.prompt()
    const { outcome } = await evt.userChoice
    pending = null // a prompt can be shown only once per event
    setEvt(null)
    if (outcome === 'accepted') setInstalled(true)
  }, [evt])

  return { canInstall: !!evt && !installed, installed, install }
}
