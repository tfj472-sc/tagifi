import { useState } from 'react'
import { Alert, Stack } from '@mui/material'
import DownloadIcon from '@mui/icons-material/Download'
import IosShareIcon from '@mui/icons-material/IosShare'
import WhatsAppIcon from '@mui/icons-material/WhatsApp'
import { NEW_TAB } from '../buy/links'
import { PillButton } from '../design'
import { whatsappShareUrl } from '../../lib/short/media'

/** Whether the system share sheet takes this file (iOS Safari, Android Chrome; most desktop browsers do not). */
const canShareFile = (file: File): boolean => {
  try {
    return typeof navigator !== 'undefined' && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true
  } catch {
    return false
  }
}

/**
 * Save or share the finished short. Share hands the video file to the system share sheet (WhatsApp, TikTok,
 * Instagram...); navigator.share is called straight from the tap, with the File made beforehand, because iOS allows it
 * only inside the user's gesture. Where files cannot be shared, a WhatsApp link with the caption line and the item's
 * URL takes its place.
 */
export function ShortShare({ file, url, text, itemUrl }: { file: File; url: string; text: string; itemUrl: string }) {
  const [shareable] = useState(() => canShareFile(file))
  const [error, setError] = useState<string | null>(null)

  const share = () => {
    setError(null)
    navigator.share({ files: [file], text, url: itemUrl }).catch((e: unknown) => {
      // closing the share sheet is not an error
      if (e instanceof DOMException && e.name === 'AbortError') return
      setError('The video could not be shared from here. Download it, then post it from your gallery.')
    })
  }

  return (
    <Stack spacing={1.25}>
      {shareable && (
        <PillButton emphasis="key" fullWidth startIcon={<IosShareIcon />} onClick={share}>
          Share video
        </PillButton>
      )}
      <PillButton emphasis={shareable ? 'normal' : 'key'} fullWidth startIcon={<DownloadIcon />} href={url} download={file.name}>
        Download video
      </PillButton>
      {!shareable && (
        <PillButton fullWidth startIcon={<WhatsAppIcon />} href={whatsappShareUrl(text, itemUrl)} {...NEW_TAB}>
          Share link on WhatsApp
        </PillButton>
      )}
      {error && (
        <Alert severity="warning" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
    </Stack>
  )
}
