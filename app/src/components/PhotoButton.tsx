import { useRef, useState } from 'react'
import { Button, CircularProgress, ListItemIcon, ListItemText, Menu, MenuItem, useMediaQuery } from '@mui/material'
import type { ButtonProps } from '@mui/material'
import AddAPhotoIcon from '@mui/icons-material/AddAPhoto'
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera'
import PhotoLibraryIcon from '@mui/icons-material/PhotoLibrary'
import { useWallet } from '@solana/wallet-adapter-react'
import { useNotify } from '../hooks/useNotify'
import { friendlyError } from '../lib/errors'
import { preparePhoto, uploadPhoto } from '../lib/photo'
import { setPhotoBusy, setPhotoVersion, usePhotoKnown } from '../lib/photoState'

const PHASE = { prepare: 'Resizing photo…', sign: 'Approve in your wallet…', upload: 'Uploading…' } as const
type Phase = keyof typeof PHASE

/**
 * "Add photo" / "Change photo" for the item's owner or issuer: resize and re-encode in the browser, sign with the
 * wallet (signMessage), upload, then show the new photo everywhere at once (the returned sha256 busts the cache).
 * On phones it offers the camera (rear) or the photo library.
 */
export function PhotoButton({ item, name, size = 'medium', variant = 'outlined' }: { item: string; name?: string; size?: ButtonProps['size']; variant?: ButtonProps['variant'] }) {
  const { publicKey, signMessage } = useWallet()
  const notify = useNotify()
  const has = usePhotoKnown(item)
  const [phase, setPhase] = useState<Phase | null>(null)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const camRef = useRef<HTMLInputElement>(null)
  const phone = useMediaQuery('(pointer: coarse)')

  const step = (p: Phase | null) => {
    setPhase(p)
    setPhotoBusy(item, p ? PHASE[p] : null)
  }

  const onFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0]
    input.value = '' // choosing the same file again must fire change again
    if (!file) return
    try {
      if (!publicKey) throw new Error('Connect a wallet first.')
      if (!signMessage) throw new Error('This wallet cannot sign messages, so it cannot add photos. Try Phantom or Solflare.')
      step('prepare')
      const p = await preparePhoto(file)
      step('sign')
      const signer = {
        publicKey,
        signMessage: async (m: Uint8Array) => {
          const sig = await signMessage(m)
          step('upload')
          return sig
        },
      }
      const { sha256 } = await uploadPhoto(item, p, signer)
      setPhotoVersion(item, sha256)
      notify(`Photo saved${name ? ` for ${name}` : ''}.`, 'success')
    } catch (e) {
      console.error(e)
      notify(`Photo not saved: ${friendlyError(e)}`, 'error')
    } finally {
      step(null)
    }
  }

  const label = phase ? PHASE[phase] : has ? 'Change photo' : 'Add photo'
  return (
    <>
      <Button
        size={size}
        variant={variant}
        disabled={!!phase || !publicKey}
        startIcon={phase ? <CircularProgress size={16} color="inherit" /> : <AddAPhotoIcon />}
        onClick={(e) => (phone ? setAnchor(e.currentTarget) : fileRef.current?.click())}
        aria-haspopup={phone ? 'menu' : undefined}
      >
        {label}
      </Button>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void onFile(e.currentTarget)} />
      <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void onFile(e.currentTarget)} />
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        <MenuItem onClick={() => { setAnchor(null); camRef.current?.click() }}>
          <ListItemIcon><PhotoCameraIcon fontSize="small" /></ListItemIcon>
          <ListItemText>Take a photo</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => { setAnchor(null); fileRef.current?.click() }}>
          <ListItemIcon><PhotoLibraryIcon fontSize="small" /></ListItemIcon>
          <ListItemText>Choose from library</ListItemText>
        </MenuItem>
      </Menu>
    </>
  )
}
